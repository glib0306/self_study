/**
 * Course library: import, verification and decryption of .pau packages
 * (SRS 5.4, 6.4).
 *
 * Import verifies, in the order the format requires (shared/pau.ts):
 *   1. header.sig against the publisher key in the header, whose fingerprint
 *      must match; the publisher must be trusted (imported key file, or the
 *      student confirms the fingerprint once),
 *   2. the SHA-256 of every entry listed in the header (and no other entries),
 * and copies the package into the course folder. The content is decrypted
 * only after the license check (licenses.ts) releases the content key; the
 * GCM tag authenticates every entry while decrypting. Decrypted content stays
 * in memory and is never written to disk.
 */
import { createHash, createPublicKey } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { CourseCounts } from '../../shared/browser';
import { Asset } from '../../shared/domain';
import { CATALOG_FORMAT_VERSION, MAX_CATALOG_BYTES, readCatalogFile } from '../../shared/catalog';
import { aadFor, PAU_ENTRIES, PAU_FORMAT, PAU_FORMAT_VERSION, PauCourseDocument, PauHeader } from '../../shared/pau';
import { newId, nowIso, parseJson, safeFileName, UserError } from '../util/common';
import { activity, audit, Ctx } from './context';
import { ContainerReader, decryptStream, sha256Hex, verify } from './pauCrypto';
import { recordLicenseDeactivated } from './syncOutbox';
import { Writable } from 'stream';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_COURSE_JSON = 256 * 1024 * 1024;

export interface PackageRow {
  id: string;
  courseId: string;
  courseTitle: string;
  version: number;
  keyId: string;
  publisherFp: string;
  filePath: string;
  fileName: string;
  size: number;
  sha256: string;
  headerJson: string;
  /** SHA-256 of the signed header bytes (null for packages imported before course lists). */
  headerSha256: string | null;
  metaJson: string | null;
  importedAt: string;
}

/** A course listed by an imported course list (.pcs). */
export interface CatalogCourseRow {
  packageId: string;
  courseId: string;
  title: string;
  code: string;
  version: number;
  versionLabel: string;
  fileName: string;
  size: number;
  headerSha256: string;
  publisherFp: string;
  issuerFp: string;
  issuerName: string;
  price: number | null;
  currency: string;
  folder: string;
  importedAt: string;
}

const CATALOG_SELECT =
  'SELECT package_id AS packageId, course_id AS courseId, title, code, version, version_label AS versionLabel, file_name AS fileName, size, header_sha256 AS headerSha256, publisher_fp AS publisherFp, issuer_fp AS issuerFp, issuer_name AS issuerName, price, currency, folder, imported_at AS importedAt FROM catalog_courses';

export interface CourseMeta {
  code: string;
  description: string;
  author: string;
  versionLabel: string;
  language: string;
  counts: CourseCounts;
  /** Section ids per chapter (for chapter completion without decrypting the course). */
  chapterSections: string[][];
}

const PACKAGE_SELECT =
  'SELECT id, course_id AS courseId, course_title AS courseTitle, version, key_id AS keyId, publisher_fp AS publisherFp, file_path AS filePath, file_name AS fileName, size, sha256, header_json AS headerJson, header_sha256 AS headerSha256, meta_json AS metaJson, imported_at AS importedAt FROM packages';

export interface VerifiedPackage {
  header: PauHeader;
  fingerprint: string;
  publicKey: string;
  fileSha256: string;
  headerSha256: string;
  size: number;
}

function fileSha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    fs.createReadStream(file)
      .on('data', (c) => hash.update(c))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

function collector(limit: number): { stream: Writable; result: () => Buffer } {
  const parts: Buffer[] = [];
  let size = 0;
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > limit) return cb(new UserError('Package content is too large.'));
      parts.push(chunk);
      cb();
    }
  });
  return { stream, result: () => Buffer.concat(parts) };
}

/** Checks the header signature and every entry hash. Does not need the content key. */
export async function verifyPackageFile(file: string): Promise<VerifiedPackage> {
  if (!fs.existsSync(file)) throw new UserError('File not found: ' + file);
  const size = fs.statSync(file).size;
  const reader = await ContainerReader.open(file);
  try {
    if (!reader.has(PAU_ENTRIES.header) || !reader.has(PAU_ENTRIES.signature)) throw new UserError('This is not a .pau course package (header missing).');
    const headerBytes = await reader.read(PAU_ENTRIES.header, 8 * 1024 * 1024);
    const sig = await reader.read(PAU_ENTRIES.signature, 1024);
    const header = parseJson<PauHeader | null>(headerBytes.toString('utf8'), null);
    if (!header || header.format !== PAU_FORMAT) throw new UserError('This is not a .pau course package.');
    if (header.formatVersion !== PAU_FORMAT_VERSION) throw new UserError('Unsupported package format version ' + header.formatVersion + '. Please update Learning Explorer.');
    if (!header.course || !ID_PATTERN.test(String(header.course.id)) || !ID_PATTERN.test(String(header.packageId)) || typeof header.course.version !== 'number')
      throw new UserError('The package header is invalid.');
    if (!header.encryption || !ID_PATTERN.test(String(header.encryption.keyId))) throw new UserError('The package header is invalid.');
    const der = Buffer.from(String(header.publisher && header.publisher.publicKey), 'base64');
    let fingerprint = '';
    try {
      createPublicKey({ key: der, format: 'der', type: 'spki' });
      fingerprint = sha256Hex(der);
    } catch (e) {
      throw new UserError('The package publisher key is invalid.');
    }
    if (fingerprint !== String(header.publisher.keyFingerprint).toLowerCase()) throw new UserError('The package publisher fingerprint does not match its key.');
    if (!verify(headerBytes, sig, der)) throw new UserError('Integrity check failed: the package signature is invalid (the file was modified or damaged).');
    if (!Array.isArray(header.entries) || !header.entries.some((e) => e.path === PAU_ENTRIES.course)) throw new UserError('The package has no course content.');
    const listed = new Set<string>([PAU_ENTRIES.header, PAU_ENTRIES.signature]);
    for (const e of header.entries) {
      const okPath = e.path === PAU_ENTRIES.course || (e.path.indexOf(PAU_ENTRIES.assetPrefix) === 0 && ID_PATTERN.test(e.path.slice(PAU_ENTRIES.assetPrefix.length).replace(/\.bin$/, '')));
      if (!okPath) throw new UserError('The package contains an invalid entry: ' + e.path);
      if (!reader.has(e.path)) throw new UserError('Integrity check failed: entry missing: ' + e.path);
      const actual = await reader.sha256(e.path);
      if (actual !== String(e.sha256).toLowerCase()) throw new UserError('Integrity check failed: ' + e.path + ' was modified.');
      listed.add(e.path);
    }
    const extra = reader.names().filter((n) => !listed.has(n) && n.slice(-1) !== '/');
    if (extra.length > 0) throw new UserError('Integrity check failed: unexpected entry ' + extra[0]);
    return { header, fingerprint, publicKey: der.toString('base64'), fileSha256: await fileSha256(file), headerSha256: sha256Hex(headerBytes), size };
  } finally {
    reader.close();
  }
}

/** Reads only the signed header, for listing packages in watched folders. */
export async function readHeader(file: string): Promise<{ header: PauHeader; signatureValid: boolean }> {
  const reader = await ContainerReader.open(file);
  try {
    if (!reader.has(PAU_ENTRIES.header) || !reader.has(PAU_ENTRIES.signature)) throw new UserError('Not a .pau course package.');
    const bytes = await reader.read(PAU_ENTRIES.header, 8 * 1024 * 1024);
    const header = parseJson<PauHeader | null>(bytes.toString('utf8'), null);
    if (!header || header.format !== PAU_FORMAT || !header.course) throw new UserError('Not a .pau course package.');
    const der = Buffer.from(String(header.publisher && header.publisher.publicKey), 'base64');
    return { header, signatureValid: verify(bytes, await reader.read(PAU_ENTRIES.signature, 1024), der) };
  } finally {
    reader.close();
  }
}

export function versionLabel(version: number): string {
  return Math.floor(version / 1e6) + '.' + (Math.floor(version / 1e3) % 1e3) + '.' + (version % 1e3);
}

interface LoadedCourse {
  packageId: string;
  doc: PauCourseDocument;
  key: Buffer;
}

interface CachedAsset {
  data: Buffer;
  mimeType: string;
}

/** Content key provider (the license service). */
export interface KeyProvider {
  contentKey(courseId: string): Buffer;
}

const SAFE_MIME = /^(image\/(png|jpeg|gif|webp|bmp|svg\+xml)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+)$/;

export class LibraryService {
  private loaded = new Map<string, LoadedCourse>();
  /** assetId -> course for the asset protocol. */
  private assetIndex = new Map<string, { courseId: string; asset: Asset }>();
  private assetCache = new Map<string, CachedAsset>();
  private assetCacheBytes = 0;
  private keys: KeyProvider | null = null;

  constructor(private ctx: Ctx, private coursesDir: () => string) {}

  setKeyProvider(keys: KeyProvider): void {
    this.keys = keys;
  }

  private lockReason: () => string | null = () => null;

  /** Device lock (services/integrity.ts): while it returns a message, no course opens. */
  setLockCheck(check: () => string | null): void {
    this.lockReason = check;
  }

  /* ---------------- publishers ---------------- */

  isTrusted(fingerprint: string): boolean {
    return !!this.ctx.db.scalar('SELECT 1 FROM publishers WHERE fingerprint = :f', { f: fingerprint });
  }

  trustedKey(fingerprint: string): Buffer | null {
    const v = this.ctx.db.scalar('SELECT public_key FROM publishers WHERE fingerprint = :f', { f: fingerprint });
    return v ? Buffer.from(String(v), 'base64') : null;
  }

  trustedKeys(): Array<{ fingerprint: string; der: Buffer }> {
    return this.ctx.db.all<{ fingerprint: string; key: string }>('SELECT fingerprint, public_key AS key FROM publishers').map((r) => ({ fingerprint: r.fingerprint, der: Buffer.from(r.key, 'base64') }));
  }

  publishers(): Array<{ fingerprint: string; name: string; source: string; trustedAt: string }> {
    return this.ctx.db.all('SELECT fingerprint, name, source, trusted_at AS trustedAt FROM publishers ORDER BY trusted_at');
  }

  /** Trusts the publisher key of an imported package after the student confirmed its fingerprint. */
  trustPackagePublisher(courseId: string): void {
    const pkg = this.packageFor(courseId);
    const header = JSON.parse(pkg.headerJson) as PauHeader;
    this.addPublisher(Buffer.from(header.publisher.publicKey, 'base64'), header.generator || 'Course publisher', 'confirmed');
  }

  addPublisher(der: Buffer, name: string, source: 'file' | 'confirmed'): string {
    try {
      createPublicKey({ key: der, format: 'der', type: 'spki' });
    } catch (e) {
      throw new UserError('This is not a valid public key.');
    }
    const fp = sha256Hex(der);
    this.ctx.db.run('INSERT OR REPLACE INTO publishers (fingerprint, public_key, name, source, trusted_at) VALUES (:f, :k, :n, :s, :now)', {
      f: fp,
      k: der.toString('base64'),
      n: name.slice(0, 100),
      s: source,
      now: nowIso()
    });
    audit(this.ctx, 'trust', 'publisher', fp.slice(0, 16), source);
    return fp;
  }

  /** Imports a publisher public key file (.pem exported by the Problem Editor). */
  importPublisherPem(file: string): string {
    if (fs.statSync(file).size > 64 * 1024) throw new UserError('The key file is too large.');
    const text = fs.readFileSync(file, 'utf8');
    let der: Buffer;
    try {
      der = createPublicKey(text).export({ format: 'der', type: 'spki' }) as Buffer;
    } catch (e) {
      throw new UserError('The file does not contain a public key in PEM format.');
    }
    return this.addPublisher(der, path.basename(file, path.extname(file)), 'file');
  }

  removePublisher(fingerprint: string): void {
    this.ctx.db.run('DELETE FROM publishers WHERE fingerprint = :f', { f: fingerprint });
    this.lockAll();
    audit(this.ctx, 'untrust', 'publisher', fingerprint.slice(0, 16));
  }

  /**
   * The generator whose course list names exactly this package (same package id
   * and header), if that generator is trusted; its licenses then open the package.
   */
  catalogIssuer(pkg: PackageRow): string | null {
    if (!pkg.headerSha256) return null;
    const fp = this.ctx.db.scalar(
      'SELECT c.issuer_fp FROM catalog_courses c JOIN publishers p ON p.fingerprint = c.issuer_fp WHERE c.package_id = :id AND c.header_sha256 = :h',
      { id: pkg.id, h: pkg.headerSha256 }
    );
    return fp ? String(fp) : null;
  }

  /** A package opens when its publisher is trusted or a trusted course list names it. */
  packageTrusted(pkg: PackageRow): boolean {
    return this.isTrusted(pkg.publisherFp) || !!this.catalogIssuer(pkg);
  }

  /** True when the license signer `fingerprint` listed this installed package in a course list. */
  catalogIssuedBy(packageId: string, fingerprint: string): boolean {
    const pkg = this.ctx.db.get<PackageRow>(PACKAGE_SELECT + ' WHERE id = :id', { id: packageId });
    return !!pkg && this.catalogIssuer(pkg) === fingerprint;
  }

  /* ---------------- course lists (.pcs) ---------------- */

  /**
   * Imports a course list exported by the QR License Number Generator: checks
   * its signature, trusts the generator key and remembers the listed courses
   * (replacing the earlier list of the same generator).
   */
  importCatalog(file: string): { issuerName: string; issuerFingerprint: string; courses: number } {
    if (path.extname(file).toLowerCase() !== '.pcs') throw new UserError('Please choose a .pcs course list.');
    if (fs.statSync(file).size > MAX_CATALOG_BYTES) throw new UserError('The course list is too large.');
    const f = readCatalogFile(parseJson<unknown>(fs.readFileSync(file, 'utf8'), null));
    if (!f) throw new UserError('This is not a course list (.pcs) of the QR License Number Generator.');
    const b = f.body;
    if (b.formatVersion !== CATALOG_FORMAT_VERSION) throw new UserError('Unsupported course list version ' + b.formatVersion + '. Please update Learning Explorer.');
    const key = Buffer.from(String(b.issuerKey || ''), 'base64');
    if (sha256Hex(key) !== String(b.issuerFingerprint || '').toLowerCase()) throw new UserError('The course list is damaged (generator key mismatch).');
    let ok = false;
    try {
      ok = verify(f.bytes, Buffer.from(f.signature, 'base64'), key);
    } catch (e) {
      ok = false;
    }
    if (!ok) throw new UserError('The course list signature is invalid (the file was modified or damaged).');
    const courses = Array.isArray(b.courses) ? b.courses : [];
    for (const c of courses) {
      if (!c || !ID_PATTERN.test(String(c.packageId)) || !ID_PATTERN.test(String(c.courseId)) || !/^[0-9a-f]{64}$/.test(String(c.headerSha256)) || typeof c.version !== 'number')
        throw new UserError('The course list contains an invalid course entry.');
    }
    const issuerName = String(b.issuerName || 'QR License Number Generator').slice(0, 100);
    const fp = this.addPublisher(key, issuerName + ' (course list)', 'file');
    const folder = path.dirname(path.resolve(file));
    this.ctx.db.tx(() => {
      this.ctx.db.run('DELETE FROM catalog_courses WHERE issuer_fp = :f', { f: fp });
      for (const c of courses) {
        this.ctx.db.run(
          'INSERT OR REPLACE INTO catalog_courses (package_id, course_id, title, code, version, version_label, file_name, size, header_sha256, publisher_fp, issuer_fp, issuer_name, price, currency, folder, imported_at) ' +
            'VALUES (:id, :c, :t, :code, :v, :vl, :fn, :size, :h, :pfp, :ifp, :iname, :price, :cur, :folder, :now)',
          {
            id: c.packageId,
            c: c.courseId,
            t: String(c.title || '').slice(0, 200),
            code: String(c.code || '').slice(0, 50),
            v: c.version,
            vl: String(c.versionLabel || '').slice(0, 30),
            fn: path.basename(String(c.fileName || '')),
            size: Number(c.size) || 0,
            h: c.headerSha256,
            pfp: String(c.publisherFingerprint || '').toLowerCase(),
            ifp: fp,
            iname: issuerName,
            price: typeof c.price === 'number' && isFinite(c.price) ? c.price : null,
            cur: String(c.currency || '').slice(0, 8),
            folder,
            now: nowIso()
          }
        );
      }
    });
    this.lockAll();
    audit(this.ctx, 'import', 'catalog', fp.slice(0, 16), issuerName + ' (' + courses.length + ' courses)');
    activity(this.ctx, 'import', 'Imported course list', issuerName + ': ' + courses.length + ' course(s)');
    return { issuerName, issuerFingerprint: fp, courses: courses.length };
  }

  /** Courses of the imported course lists, with what is installed on this device. */
  catalog(): Array<CatalogCourseRow & { installed: 'this' | 'other' | null }> {
    return this.ctx.db.all<CatalogCourseRow>(CATALOG_SELECT + ' ORDER BY title, version').map((c) => {
      const p = this.findPackage(c.courseId);
      return Object.assign(c, { installed: !p ? null : p.id === c.packageId ? ('this' as const) : ('other' as const) });
    });
  }

  /** Finds the .pau of a listed course next to its course list (by file name, then by header). */
  private async findCatalogFile(c: CatalogCourseRow, extraFolders: string[]): Promise<string | null> {
    const folders = [c.folder].concat(extraFolders).filter((d, i, a) => !!d && a.indexOf(d) === i && fs.existsSync(d));
    const matches = async (f: string) => {
      try {
        return (await verifyPackageFile(f)).headerSha256 === c.headerSha256;
      } catch (e) {
        return false;
      }
    };
    for (const d of folders) {
      const named = path.join(d, c.fileName);
      if (c.fileName && fs.existsSync(named) && (await matches(named))) return named;
    }
    for (const d of folders) {
      const files = fs.readdirSync(d).filter((n) => n.toLowerCase().endsWith('.pau'));
      for (const n of files) if (n !== c.fileName && (await matches(path.join(d, n)))) return path.join(d, n);
    }
    return null;
  }

  /** Installs the chosen courses of the course lists from the .pau files beside them. */
  async installFromCatalog(packageIds: string[], extraFolders: string[] = []): Promise<Array<{ packageId: string; title: string; ok: boolean; message: string }>> {
    const out: Array<{ packageId: string; title: string; ok: boolean; message: string }> = [];
    for (const id of packageIds) {
      const c = this.ctx.db.get<CatalogCourseRow>(CATALOG_SELECT + ' WHERE package_id = :id', { id: String(id) });
      if (!c) {
        out.push({ packageId: String(id), title: '', ok: false, message: 'Not in a course list.' });
        continue;
      }
      try {
        const installed = this.findPackage(c.courseId);
        if (installed && installed.id === c.packageId) {
          out.push({ packageId: c.packageId, title: c.title, ok: true, message: 'Already installed' });
          continue;
        }
        const file = await this.findCatalogFile(c, extraFolders);
        if (!file) {
          out.push({ packageId: c.packageId, title: c.title, ok: false, message: c.fileName + ' was not found next to the course list. Put the .pau files in the same folder as the .pcs file.' });
          continue;
        }
        await this.importFile(file);
        out.push({ packageId: c.packageId, title: c.title, ok: true, message: 'Installed' });
      } catch (e) {
        out.push({ packageId: c.packageId, title: c.title, ok: false, message: (e as Error).message });
      }
    }
    return out;
  }

  /* ---------------- packages ---------------- */

  packages(): PackageRow[] {
    return this.ctx.db.all<PackageRow>(PACKAGE_SELECT + ' ORDER BY imported_at DESC');
  }

  findPackage(courseId: string): PackageRow | undefined {
    return this.ctx.db.get<PackageRow>(PACKAGE_SELECT + ' WHERE course_id = :c', { c: courseId });
  }

  packageFor(courseId: string): PackageRow {
    const p = this.findPackage(courseId);
    if (!p) throw new UserError('The course is not installed. Import its .pau package first.');
    return p;
  }

  header(courseId: string): PauHeader {
    return JSON.parse(this.packageFor(courseId).headerJson) as PauHeader;
  }

  meta(row: PackageRow): CourseMeta | null {
    return parseJson<CourseMeta | null>(row.metaJson, null);
  }

  /**
   * Verifies and installs a package file. An older version of the same course
   * is replaced (its license does not open the new version: every package has
   * its own content key).
   */
  async importFile(file: string): Promise<{ courseId: string; title: string; packageId: string; replaced: boolean; untrustedPublisher: { fingerprint: string } | null }> {
    if (path.extname(file).toLowerCase() !== '.pau') throw new UserError('Please choose a .pau course package.');
    const v = await verifyPackageFile(file);
    const h = v.header;
    const existing = this.findPackage(h.course.id);
    if (existing && existing.id === h.packageId) throw new UserError('"' + h.course.title + '" (this exact package) is already installed.');
    if (existing && existing.version > h.course.version)
      throw new UserError('A newer version (' + versionLabel(existing.version) + ') of "' + h.course.title + '" is already installed.');
    const dir = this.coursesDir();
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, safeFileName(h.course.title, 'course') + ' v' + versionLabel(h.course.version) + ' ' + h.packageId.slice(0, 8) + '.pau');
    if (path.resolve(file) !== path.resolve(target)) {
      const tmp = target + '.part';
      fs.copyFileSync(file, tmp);
      if ((await fileSha256(tmp)) !== v.fileSha256) {
        fs.unlinkSync(tmp);
        throw new UserError('Copying the package failed (the copy differs). Check the disk and try again.');
      }
      fs.renameSync(tmp, target);
    }
    this.ctx.db.tx(() => {
      if (existing) this.ctx.db.run('DELETE FROM packages WHERE id = :id', { id: existing.id });
      this.ctx.db.run(
        'INSERT INTO packages (id, course_id, course_title, version, key_id, publisher_fp, file_path, file_name, size, sha256, header_json, header_sha256, imported_at) VALUES (:id, :c, :t, :v, :k, :fp, :path, :name, :size, :sha, :h, :hs, :now)',
        {
          id: h.packageId,
          c: h.course.id,
          t: h.course.title.slice(0, 200),
          v: h.course.version,
          k: h.encryption.keyId,
          fp: v.fingerprint,
          path: target,
          name: path.basename(target),
          size: v.size,
          sha: v.fileSha256,
          h: JSON.stringify(h),
          hs: v.headerSha256,
          now: nowIso()
        }
      );
    });
    if (existing && path.resolve(existing.filePath) !== path.resolve(target)) {
      try {
        fs.unlinkSync(existing.filePath);
      } catch (e) {
        /* keep going: an old file left behind is harmless */
      }
    }
    this.unload(h.course.id);
    audit(this.ctx, 'import', 'package', h.packageId, h.course.title + ' v' + versionLabel(h.course.version));
    activity(this.ctx, 'import', 'Imported course', h.course.title + ' v' + versionLabel(h.course.version));
    return {
      courseId: h.course.id,
      title: h.course.title,
      packageId: h.packageId,
      replaced: !!existing,
      untrustedPublisher: this.packageTrusted(this.packageFor(h.course.id)) ? null : { fingerprint: v.fingerprint }
    };
  }

  /** Re-checks an installed package file (integrity and signature). */
  async verifyInstalled(courseId: string): Promise<void> {
    const pkg = this.packageFor(courseId);
    const v = await verifyPackageFile(pkg.filePath);
    if (v.header.packageId !== pkg.id || v.fileSha256 !== pkg.sha256) throw new UserError('The installed package file was replaced or modified. Import the course again.');
  }

  remove(courseId: string): void {
    const pkg = this.packageFor(courseId);
    this.unload(courseId);
    this.ctx.db.tx(() => {
      // The licenses leave this device with the package; the generator learns it through the sync file.
      this.ctx.db.all<{ id: string }>('SELECT id FROM licenses WHERE course_id = :c', { c: courseId }).forEach((l) => recordLicenseDeactivated(this.ctx, l.id, courseId));
      this.ctx.db.run('DELETE FROM packages WHERE id = :id', { id: pkg.id });
      this.ctx.db.run('DELETE FROM licenses WHERE course_id = :c', { c: courseId });
    });
    try {
      fs.unlinkSync(pkg.filePath);
    } catch (e) {
      /* already gone */
    }
    audit(this.ctx, 'remove', 'package', pkg.id, pkg.courseTitle);
  }

  /* ---------------- decryption ---------------- */

  /**
   * Returns the decrypted course document. Requires a trusted publisher and a
   * valid license (the key provider verifies it on every first load).
   */
  async load(courseId: string): Promise<PauCourseDocument> {
    const cached = this.loaded.get(courseId);
    const pkg = this.packageFor(courseId);
    if (cached && cached.packageId === pkg.id) return cached.doc;
    const locked = this.lockReason();
    if (locked) throw new UserError(locked);
    if (!this.packageTrusted(pkg)) throw new UserError('The publisher of this course is not trusted yet. Import the course list (.pcs) or confirm the publisher on the My Courses page.');
    if (!this.keys) throw new UserError('License service unavailable.');
    const key = this.keys.contentKey(courseId);
    const doc = await this.decryptCourse(pkg, key);
    this.loaded.set(courseId, { packageId: pkg.id, doc, key });
    doc.assets.forEach((a) => {
      if (ID_PATTERN.test(a.id)) this.assetIndex.set(a.id, { courseId, asset: a });
    });
    this.storeMeta(pkg, doc);
    return doc;
  }

  async decryptCourse(pkg: PackageRow, key: Buffer): Promise<PauCourseDocument> {
    const header = JSON.parse(pkg.headerJson) as PauHeader;
    const entry = header.entries.find((e) => e.path === PAU_ENTRIES.course);
    if (!entry) throw new UserError('The package has no course content.');
    const reader = await ContainerReader.open(pkg.filePath);
    try {
      const out = collector(MAX_COURSE_JSON);
      await decryptStream(await reader.stream(entry.path), key, aadFor(header.course.id, header.course.version, entry.path), entry.compression === 'deflate', out.stream);
      const doc = parseJson<PauCourseDocument | null>(out.result().toString('utf8'), null);
      if (!doc || !doc.course || doc.course.id !== header.course.id || !Array.isArray(doc.chapters)) throw new UserError('The course content is invalid.');
      doc.chapters.sort((a, b) => a.position - b.position).forEach((c) => c.sections.sort((a, b) => a.position - b.position));
      doc.assessments = Array.isArray(doc.assessments) ? doc.assessments.filter((a) => Array.isArray(a.questionIds) && a.questionIds.length > 0) : [];
      doc.assets = Array.isArray(doc.assets) ? doc.assets : [];
      doc.categories = Array.isArray(doc.categories) ? doc.categories : [];
      return doc;
    } finally {
      reader.close();
    }
  }

  private storeMeta(pkg: PackageRow, doc: PauCourseDocument): void {
    const counts: CourseCounts = {
      chapters: doc.chapters.length,
      sections: doc.chapters.reduce((s, c) => s + c.sections.length, 0),
      questions: doc.chapters.reduce((s, c) => s + c.sections.reduce((t, x) => t + x.questions.length, 0), 0),
      assessments: doc.assessments.length,
      assets: doc.assets.length
    };
    const meta: CourseMeta = {
      code: doc.course.code || '',
      description: (doc.course.description || '').slice(0, 2000),
      author: doc.course.author || '',
      versionLabel: doc.course.versionLabel || versionLabel(pkg.version),
      language: doc.course.language || '',
      counts,
      chapterSections: doc.chapters.map((c) => c.sections.map((x) => x.id))
    };
    const json = JSON.stringify(meta);
    if (json !== pkg.metaJson) this.ctx.db.run('UPDATE packages SET meta_json = :m WHERE id = :id', { m: json, id: pkg.id });
  }

  isLoaded(courseId: string): boolean {
    return this.loaded.has(courseId);
  }

  unload(courseId: string): void {
    this.loaded.delete(courseId);
    Array.from(this.assetIndex.entries()).forEach(([id, v]) => {
      if (v.courseId === courseId) {
        this.assetIndex.delete(id);
        const c = this.assetCache.get(id);
        if (c) {
          this.assetCacheBytes -= c.data.length;
          this.assetCache.delete(id);
        }
      }
    });
  }

  /** Forgets every decrypted course and key (sign-out, publisher removal). */
  lockAll(): void {
    this.loaded.forEach((c) => c.key.fill(0));
    this.loaded.clear();
    this.assetIndex.clear();
    this.assetCache.clear();
    this.assetCacheBytes = 0;
  }

  cacheBytes(): number {
    return this.assetCacheBytes;
  }

  clearCache(): void {
    this.assetCache.clear();
    this.assetCacheBytes = 0;
  }

  /** Decrypts one asset for the pe-asset:// protocol (kept in a bounded memory cache). */
  async asset(assetId: string): Promise<CachedAsset | null> {
    const hit = this.assetCache.get(assetId);
    if (hit) {
      this.assetCache.delete(assetId);
      this.assetCache.set(assetId, hit);
      return hit;
    }
    const ref = this.assetIndex.get(assetId);
    if (!ref) return null;
    const course = this.loaded.get(ref.courseId);
    const pkg = this.findPackage(ref.courseId);
    if (!course || !pkg) return null;
    const header = JSON.parse(pkg.headerJson) as PauHeader;
    const entry = header.entries.find((e) => e.kind === 'asset' && e.assetId === assetId);
    if (!entry) return null;
    const reader = await ContainerReader.open(pkg.filePath);
    try {
      const out = collector(1024 * 1024 * 1024);
      await decryptStream(await reader.stream(entry.path), course.key, aadFor(header.course.id, header.course.version, entry.path), entry.compression === 'deflate', out.stream);
      const mime = SAFE_MIME.test(ref.asset.mimeType) ? ref.asset.mimeType : 'application/octet-stream';
      const item = { data: out.result(), mimeType: mime };
      if (item.data.length < 64 * 1024 * 1024) {
        this.assetCache.set(assetId, item);
        this.assetCacheBytes += item.data.length;
        const LIMIT = 192 * 1024 * 1024;
        const keys = Array.from(this.assetCache.keys());
        for (let i = 0; this.assetCacheBytes > LIMIT && i < keys.length; i += 1) {
          const old = this.assetCache.get(keys[i]);
          if (old) this.assetCacheBytes -= old.data.length;
          this.assetCache.delete(keys[i]);
        }
      }
      return item;
    } finally {
      reader.close();
    }
  }

  assetInfo(assetId: string): Asset | null {
    const ref = this.assetIndex.get(assetId);
    return ref ? ref.asset : null;
  }

  /** Saves a decrypted attachment (ZIP, code file) where the student chooses. */
  async saveAsset(assetId: string): Promise<string | null> {
    const info = this.assetInfo(assetId);
    if (!info) throw new UserError('Open the course first.');
    const target = await this.ctx.dialogs.saveFile({ title: 'Save attachment', defaultPath: safeFileName(info.fileName, 'attachment'), filters: [{ name: 'All files', extensions: ['*'] }] });
    if (!target) return null;
    const data = await this.asset(assetId);
    if (!data) throw new UserError('The attachment could not be read.');
    fs.writeFileSync(target, data.data);
    audit(this.ctx, 'export', 'attachment', assetId, info.fileName);
    return target;
  }

  newRequestId(): string {
    return newId();
  }
}
