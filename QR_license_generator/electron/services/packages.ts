/**
 * Course packages (.pau) for license generation (SRS 8.3, 8.4).
 *
 * Importing a package verifies it like a Learning Browser (publisher
 * signature over the header, SHA-256 of every entry, no extra entries) and
 * checks that it was published by the publisher this generator is certified
 * for. Its key escrow file (.paukey, written next to the .pau by the Problem
 * Editor in "license server" mode) is verified too (publisher signature,
 * matching package and header hash, addressed to this generator's RSA key);
 * the content key is unwrapped, proven by decrypting the course content, and
 * stored DPAPI-protected. Without the key a package can be listed but no
 * license can be generated for it.
 */
import { createHash, createPublicKey } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Writable } from 'stream';
import { CoursePackage, PackageStatus } from '../../shared/generator';
import { aadFor, PAU_ENTRIES, PAU_FORMAT, PAU_FORMAT_VERSION, PAU_KEY_EXTENSION, PauCourseDocument, PauHeader, PauKeyEscrow } from '../../shared/pau';
import { nowIso, parseJson, requireId, requireOneOf, optionalText, safeFileName, UserError } from '../util/common';
import { CATALOG_EXTENSION, CATALOG_FORMAT, CATALOG_FORMAT_VERSION, CatalogBody, CatalogFile, makeCatalogFile } from '../../shared/catalog';
import { PRODUCT_ESCROW_FINGERPRINT } from './productKey';
import { activity, audit, Ctx, requirePermission } from './context';
import { KeyService } from './keys';
import { ContainerReader, decryptStream, sha256Hex, sign, verify } from './pauCrypto';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function versionLabel(version: number): string {
  return Math.floor(version / 1e6) + '.' + (Math.floor(version / 1e3) % 1e3) + '.' + (version % 1e3);
}

interface PackageRow {
  id: string;
  courseId: string;
  title: string;
  code: string;
  version: number;
  versionLabel: string;
  fileName: string;
  storedPath: string | null;
  size: number;
  headerJson: string;
  keyId: string;
  protectedCek: string | null;
  publisherFp: string;
  status: PackageStatus;
  notes: string;
  price: number | null;
  importedAt: string;
  deletedAt: string | null;
}

const SELECT =
  'SELECT id, course_id AS courseId, title, code, version, version_label AS versionLabel, file_name AS fileName, stored_path AS storedPath, size, header_json AS headerJson, key_id AS keyId, protected_cek AS protectedCek, publisher_fp AS publisherFp, status, notes, price, imported_at AS importedAt, deleted_at AS deletedAt FROM packages';

export interface VerifiedPackage {
  header: PauHeader;
  headerBytes: Buffer;
  fingerprint: string;
  size: number;
}

/** Checks the header signature and every entry hash (the same checks as a Learning Browser). */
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
    if (header.formatVersion !== PAU_FORMAT_VERSION) throw new UserError('Unsupported package format version ' + header.formatVersion + '.');
    if (!header.course || !ID_PATTERN.test(String(header.course.id)) || !ID_PATTERN.test(String(header.packageId)) || typeof header.course.version !== 'number')
      throw new UserError('The package header is invalid.');
    if (!header.encryption || !ID_PATTERN.test(String(header.encryption.keyId))) throw new UserError('The package header is invalid.');
    const der = Buffer.from(String(header.publisher && header.publisher.publicKey), 'base64');
    try {
      createPublicKey({ key: der, format: 'der', type: 'spki' });
    } catch (e) {
      throw new UserError('The package publisher key is invalid.');
    }
    const fingerprint = sha256Hex(der);
    if (fingerprint !== String(header.publisher.keyFingerprint).toLowerCase()) throw new UserError('The package publisher fingerprint does not match its key.');
    if (!verify(headerBytes, sig, der)) throw new UserError('Integrity check failed: the package signature is invalid (the file was modified or damaged).');
    if (!Array.isArray(header.entries) || !header.entries.some((e) => e.path === PAU_ENTRIES.course)) throw new UserError('The package has no course content.');
    const listed = new Set<string>([PAU_ENTRIES.header, PAU_ENTRIES.signature]);
    for (const e of header.entries) {
      if (!reader.has(e.path)) throw new UserError('Integrity check failed: entry missing: ' + e.path);
      if ((await reader.sha256(e.path)) !== String(e.sha256).toLowerCase()) throw new UserError('Integrity check failed: ' + e.path + ' was modified.');
      listed.add(e.path);
    }
    const extra = reader.names().filter((n) => !listed.has(n) && n.slice(-1) !== '/');
    if (extra.length > 0) throw new UserError('Integrity check failed: unexpected entry ' + extra[0]);
    return { header, headerBytes, fingerprint, size };
  } finally {
    reader.close();
  }
}

/** Decrypts the course document with a content key (proves the key is right). */
async function decryptCourse(file: string, header: PauHeader, cek: Buffer): Promise<PauCourseDocument> {
  const entry = header.entries.find((e) => e.path === PAU_ENTRIES.course);
  if (!entry) throw new UserError('The package has no course content.');
  const reader = await ContainerReader.open(file);
  try {
    const parts: Buffer[] = [];
    let total = 0;
    const out = new Writable({
      write(chunk: Buffer, _e, cb) {
        total += chunk.length;
        if (total > 256 * 1024 * 1024) return cb(new UserError('Package content is too large.'));
        parts.push(chunk);
        cb();
      }
    });
    await decryptStream(await reader.stream(entry.path), cek, aadFor(header.course.id, header.course.version, entry.path), entry.compression === 'deflate', out);
    const doc = parseJson<PauCourseDocument | null>(Buffer.concat(parts).toString('utf8'), null);
    if (!doc || !doc.course || doc.course.id !== header.course.id) throw new UserError('The course content does not match the package.');
    return doc;
  } finally {
    reader.close();
  }
}

export class PackageService {
  constructor(private ctx: Ctx, private keys: KeyService, private settings: () => { packageDir: string; copyPackages: boolean }) {}

  private rows(): PackageRow[] {
    return this.ctx.db.all<PackageRow>(SELECT + ' WHERE deleted_at IS NULL ORDER BY imported_at DESC');
  }

  row(id: string): PackageRow {
    const r = this.ctx.db.get<PackageRow>(SELECT + ' WHERE id = :id', { id: requireId(id, 'package') });
    if (!r) throw new UserError('Course package not found.');
    return r;
  }

  private toView(r: PackageRow, counts: Record<string, number>): CoursePackage {
    return {
      id: r.id,
      courseId: r.courseId,
      title: r.title,
      code: r.code,
      version: r.version,
      versionLabel: r.versionLabel,
      fileName: r.fileName,
      size: r.size,
      keyId: r.keyId,
      publisherFingerprint: r.publisherFp,
      status: r.status,
      importedAt: r.importedAt,
      notes: r.notes,
      price: r.price === null || r.price === undefined ? null : Number(r.price),
      hasKey: !!r.protectedCek,
      licenses: counts[r.id] || 0
    };
  }

  list(): CoursePackage[] {
    const counts: Record<string, number> = {};
    this.ctx.db.all<{ p: string; n: number }>('SELECT package_id AS p, COUNT(*) AS n FROM licenses GROUP BY package_id').forEach((r) => (counts[r.p] = r.n));
    return this.rows().map((r) => this.toView(r, counts));
  }

  get(id: string): CoursePackage {
    return this.list().filter((p) => p.id === id)[0] || this.toView(this.row(id), {});
  }

  /** Imports one or more packages (file dialog, or given paths in tests). */
  async importDialog(files?: string[]): Promise<Array<{ file: string; ok: boolean; message: string; package?: CoursePackage }>> {
    requirePermission(this.ctx, 'courses');
    if (!files) files = await this.ctx.dialogs.openFiles({ title: 'Import course package', filters: [{ name: 'Course package', extensions: ['pau'] }], multiple: true });
    const out: Array<{ file: string; ok: boolean; message: string; package?: CoursePackage }> = [];
    for (const f of files) {
      try {
        const p = await this.importFile(f);
        out.push({ file: path.basename(f), ok: true, message: p.hasKey ? 'Imported' : 'Imported, but the package has no content key: rebuild it with the current Problem Editor', package: p });
      } catch (e) {
        out.push({ file: path.basename(f), ok: false, message: (e as Error).message });
      }
    }
    return out;
  }

  async importFile(file: string, keyFile?: string): Promise<CoursePackage> {
    if (path.extname(file).toLowerCase() !== '.pau') throw new UserError('Please choose a .pau course package.');
    const v = await verifyPackageFile(file);
    const h = v.header;
    // A deleted package (kept only for its licenses) may be imported again.
    const existing = this.ctx.db.get<{ deletedAt: string | null }>('SELECT deleted_at AS deletedAt FROM packages WHERE id = :id', { id: h.packageId });
    if (existing && !existing.deletedAt) throw new UserError('This package is already imported.');
    // The content key travels in the signed header (Problem Editor 0.2+); older packages had a .paukey file.
    const escrowFile = keyFile || file.replace(/\.pau$/i, PAU_KEY_EXTENSION);
    let cek: Buffer | null = null;
    let doc: PauCourseDocument | null = null;
    // Product key, this organisation's key, or another organisation key imported in Settings > License.
    if (h.escrow) cek = this.keys.unwrapHeader(h.escrow);
    else if (fs.existsSync(escrowFile)) cek = this.readEscrow(escrowFile, v, Buffer.from(h.publisher.publicKey, 'base64'));
    if (cek) doc = await decryptCourse(file, h, cek);
    const s = this.settings();
    let stored: string | null = null;
    if (s.copyPackages) {
      fs.mkdirSync(s.packageDir, { recursive: true });
      stored = path.join(s.packageDir, h.packageId + '-' + path.basename(file));
      fs.copyFileSync(file, stored);
    }
    const label = doc && doc.course.versionLabel ? doc.course.versionLabel : versionLabel(h.course.version);
    if (existing) this.ctx.db.run('DELETE FROM packages WHERE id = :id AND NOT EXISTS (SELECT 1 FROM licenses WHERE package_id = :id)', { id: h.packageId });
    const restore = existing && !!this.ctx.db.scalar('SELECT 1 FROM packages WHERE id = :id', { id: h.packageId });
    this.ctx.db.run(
      restore
        ? 'UPDATE packages SET course_id = :c, title = :t, code = :code, version = :v, version_label = :vl, file_name = :fn, stored_path = :sp, size = :size, header_json = :h, key_id = :k, ' +
            "protected_cek = :cek, publisher_fp = :fp, status = 'active', imported_at = :now, deleted_at = NULL WHERE id = :id"
        : 'INSERT INTO packages (id, course_id, title, code, version, version_label, file_name, stored_path, size, header_json, key_id, protected_cek, publisher_fp, status, imported_at) ' +
          "VALUES (:id, :c, :t, :code, :v, :vl, :fn, :sp, :size, :h, :k, :cek, :fp, 'active', :now)",
      {
        id: h.packageId,
        c: h.course.id,
        t: h.course.title,
        code: doc ? doc.course.code || '' : '',
        v: h.course.version,
        vl: label,
        fn: path.basename(file),
        sp: stored,
        size: v.size,
        h: v.headerBytes.toString('utf8'),
        k: h.encryption.keyId,
        cek: cek ? this.ctx.secrets.protect(cek) : null,
        fp: v.fingerprint,
        now: nowIso()
      }
    );
    if (cek) cek.fill(0);
    audit(this.ctx, 'import', 'package', h.packageId, h.course.title + ' v' + label + (cek ? '' : ' (no key)'));
    activity(this.ctx, 'Import Package', h.course.title, '', 'v' + label);
    return this.get(h.packageId);
  }

  /** Adds the key escrow file to an already imported package. */
  async importKey(packageId: string, keyFile?: string): Promise<CoursePackage> {
    requirePermission(this.ctx, 'courses');
    const r = this.row(packageId);
    if (!keyFile) {
      const files = await this.ctx.dialogs.openFiles({ title: 'Import key file for ' + r.title, filters: [{ name: 'Key escrow file', extensions: ['paukey'] }], multiple: false });
      if (!files.length) return this.get(packageId);
      keyFile = files[0];
    }
    const header = JSON.parse(r.headerJson) as PauHeader;
    const v: VerifiedPackage = { header, headerBytes: Buffer.from(r.headerJson, 'utf8'), fingerprint: r.publisherFp, size: r.size };
    const cek = this.readEscrow(keyFile, v, Buffer.from(header.publisher.publicKey, 'base64'));
    if (r.storedPath && fs.existsSync(r.storedPath)) await decryptCourse(r.storedPath, header, cek);
    this.ctx.db.run('UPDATE packages SET protected_cek = :k WHERE id = :id', { k: this.ctx.secrets.protect(cek), id: packageId });
    cek.fill(0);
    audit(this.ctx, 'import_key', 'package', packageId, r.title);
    return this.get(packageId);
  }

  /** Verifies a .paukey file against its package and unwraps the content key. */
  private readEscrow(file: string, v: VerifiedPackage, publisherDer: Buffer): Buffer {
    if (fs.statSync(file).size > 64 * 1024) throw new UserError('The key file is invalid.');
    const e = parseJson<PauKeyEscrow | null>(fs.readFileSync(file, 'utf8'), null);
    if (!e || e.format !== 'paukey' || e.formatVersion !== 1) throw new UserError('The key file (.paukey) is invalid.');
    const body = Object.assign({}, e) as unknown as Record<string, unknown>;
    delete body.signature;
    if (!verify(Buffer.from(JSON.stringify(body), 'utf8'), Buffer.from(String(e.signature), 'base64'), publisherDer)) throw new UserError('The key file signature is invalid.');
    const h = v.header;
    if (e.packageId !== h.packageId || e.courseId !== h.course.id || e.keyId !== h.encryption.keyId || e.courseVersion !== h.course.version)
      throw new UserError('The key file belongs to another package.');
    if (e.headerSha256 !== createHash('sha256').update(v.headerBytes).digest('hex')) throw new UserError('The key file does not match this package file.');
    if (e.wrap.recipientFingerprint !== this.keys.escrowFingerprint()) throw new UserError('The key file was made for another license generator; link this generator again and rebuild the package.');
    return this.keys.unwrapEscrow(e.wrappedKey);
  }

  /**
   * Exports the course catalog (.pcs) of the active packages that can be
   * licensed, signed by this generator. Learning Explorer imports it, shows the
   * courses and imports the .pau files (from the folder of the .pcs) the student chooses.
   */
  /**
   * packageIds limits the list (and so what Learning Explorers accept licenses
   * from this generator for) to the chosen courses; null lists all of them.
   */
  async exportCatalog(currency: string, target?: string, packageIds: string[] | null = null): Promise<{ file: string; courses: number } | null> {
    requirePermission(this.ctx, 'courses');
    const rows = this.ctx.db
      .all<PackageRow>(SELECT + ' WHERE deleted_at IS NULL ORDER BY title')
      .filter((r) => r.status === 'active' && !!r.protectedCek && (!packageIds || packageIds.indexOf(r.id) >= 0));
    if (!rows.length) throw new UserError(packageIds ? 'None of the selected courses can be listed (they need a content key).' : 'No course package can be listed yet: import .pau packages first.');
    const issuer = this.keys.issuer();
    if (!target) {
      target =
        (await this.ctx.dialogs.saveFile({ title: 'Export course list', defaultPath: safeFileName(issuer.name, 'courses') + CATALOG_EXTENSION, filters: [{ name: 'Course list', extensions: ['pcs'] }] })) || undefined;
      if (!target) return null;
    }
    const body: CatalogBody = {
      format: CATALOG_FORMAT,
      formatVersion: CATALOG_FORMAT_VERSION,
      issuerName: issuer.name,
      issuerKey: issuer.der.toString('base64'),
      issuerFingerprint: issuer.fingerprint,
      createdAt: nowIso(),
      courses: rows.map((r) => {
        const view = this.toView(r, {});
        return {
          packageId: r.id,
          courseId: r.courseId,
          title: r.title,
          code: r.code,
          version: r.version,
          versionLabel: r.versionLabel,
          fileName: r.fileName,
          size: r.size,
          headerSha256: createHash('sha256').update(Buffer.from(r.headerJson, 'utf8')).digest('hex'),
          publisherFingerprint: r.publisherFp,
          price: view.price,
          currency
        };
      })
    };
    const file: CatalogFile = makeCatalogFile(body, (bytes) => sign(bytes, issuer.key));
    fs.writeFileSync(target, JSON.stringify(file, null, 2), 'utf8');
    audit(this.ctx, 'export', 'catalog', null, path.basename(target) + ' (' + rows.length + ' courses)');
    activity(this.ctx, 'Export Course List', '', '', rows.length + ' course(s)');
    return { file: target, courses: rows.length };
  }

  /** The content key of an active package, for issuing licenses. */
  contentKey(packageId: string): { cek: Buffer; header: PauHeader; row: PackageRow } {
    const r = this.row(packageId);
    if (r.status !== 'active') throw new UserError('The course package "' + r.title + '" is inactive.');
    if (!r.protectedCek) throw new UserError('"' + r.title + '" has no content key: rebuild the package with the current Problem Editor and import it again.');
    return { cek: this.ctx.secrets.unprotect(r.protectedCek), header: JSON.parse(r.headerJson) as PauHeader, row: r };
  }

  update(id: string, patch: Record<string, unknown>): CoursePackage {
    requirePermission(this.ctx, 'courses');
    const r = this.row(id);
    const status = patch.status !== undefined ? requireOneOf<PackageStatus>(patch.status, ['active', 'inactive'], 'status') : r.status;
    const notes = patch.notes !== undefined ? optionalText(patch.notes, 'Notes', 1000) : r.notes;
    const code = patch.code !== undefined ? optionalText(patch.code, 'Course code', 40) : r.code;
    let price = r.price;
    if (patch.price !== undefined) {
      price = patch.price === null || patch.price === '' ? null : Number(patch.price);
      if (price !== null && (!isFinite(price) || price < 0 || price > 1e9)) throw new UserError('The price is invalid.');
    }
    this.ctx.db.run('UPDATE packages SET status = :s, notes = :n, code = :c, price = :pr WHERE id = :id', { s: status, n: notes, c: code, pr: price, id });
    if (status !== r.status) {
      audit(this.ctx, status === 'active' ? 'activate' : 'deactivate', 'package', id, r.title);
      activity(this.ctx, status === 'active' ? 'Activate Package' : 'Deactivate Package', r.title, '');
    }
    return this.get(id);
  }

  remove(id: string): void {
    requirePermission(this.ctx, 'courses');
    const r = this.row(id);
    if (r.deletedAt) throw new UserError('Course package not found.');
    const n = Number(this.ctx.db.scalar('SELECT COUNT(*) FROM licenses WHERE package_id = :id', { id }));
    // Licenses already sold keep their record (Manage Licenses, Reports); the package is only hidden,
    // and its content key is erased, so no new license can be made for it.
    if (n > 0)
      this.ctx.db.run("UPDATE packages SET deleted_at = :now, status = 'inactive', protected_cek = NULL, stored_path = NULL WHERE id = :id", { now: nowIso(), id });
    else this.ctx.db.run('DELETE FROM packages WHERE id = :id', { id });
    if (r.storedPath && fs.existsSync(r.storedPath)) {
      try {
        fs.unlinkSync(r.storedPath);
      } catch (e) {
        /* the copy stays */
      }
    }
    audit(this.ctx, 'delete', 'package', id, r.title + (n > 0 ? ' (' + n + ' license(s) kept)' : ''));
    activity(this.ctx, 'Delete Package', r.title, '', 'v' + r.versionLabel);
  }

  /** Re-verifies the stored copy of a package. */
  async verify(id: string): Promise<string> {
    const r = this.row(id);
    if (!r.storedPath || !fs.existsSync(r.storedPath)) return 'No stored copy (only the header and key were imported).';
    const v = await verifyPackageFile(r.storedPath);
    if (v.header.packageId !== r.id) throw new UserError('The stored package file was replaced.');
    if (r.protectedCek) await decryptCourse(r.storedPath, v.header, this.ctx.secrets.unprotect(r.protectedCek));
    return 'Package integrity verified: the signature and all content hashes are valid' + (r.protectedCek ? ', and the content key opens the course.' : '.');
  }

  storageBytes(): number {
    return Number(this.ctx.db.scalar('SELECT COALESCE(SUM(size), 0) FROM packages WHERE stored_path IS NOT NULL') || 0);
  }
}
