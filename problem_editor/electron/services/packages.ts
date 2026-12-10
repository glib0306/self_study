/**
 * .pau package building, verification, version history and import (SRS 5),
 * plus unencrypted course project files (.slspcourse) for moving courses
 * between authors.
 */
import { constants as cryptoConstants, createPublicKey, publicEncrypt } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import * as zlib from 'zlib';
import { createHash } from 'crypto';
import { PRODUCT_ESCROW_FINGERPRINT, PRODUCT_ESCROW_PUBLIC_KEY } from './productKey';

export interface OrganizationKeyInfo {
  name: string;
  fingerprint: string;
  importedAt: string;
}
import {
  Assessment,
  AssessmentCategory,
  Asset,
  AuthorizationMode,
  Material,
  PackageCounts,
  PackageRecord,
  Question
} from '../../shared/domain';
import {
  aadFor,
  PAU_CIPHER,
  PAU_ENTRIES,
  PAU_EXTENSION,
  PAU_FORMAT,
  PAU_FORMAT_VERSION,
  PAU_KEY_EXTENSION,
  PAU_KEY_WRAP_ALGORITHM,
  PAU_SIGNATURE_ALGORITHM,
  PauCourseDocument,
  PauEntryInfo,
  PauHeader,
  PauKeyEscrow
} from '../../shared/pau';
import { IssuerCertificate, IssuerCertificateFile, IssuerLinkRequest, LICENSE_FORMAT_VERSION_DEVICE_KEY, licenseNeedsNumber } from '../../shared/license';
import { validateQuestion } from '../../shared/validation';
import { newId, nowIso, parseJson, requireBool, requireId, requireIds, requireObject, requireOneOf, requireText, safeFileName, UserError } from '../util/common';
import { AssessmentService } from './assessments';
import { audit, Ctx, currentUsername } from './context';
import { CourseService } from './courses';
import { fingerprintOf, KeyStore } from './keyStore';
import { MaterialService } from './materials';
import { MediaService } from './media';
import {
  bufferStream,
  ContainerEntry,
  ContainerReader,
  decryptBuffer,
  decryptStream,
  encryptStreamToFile,
  newContentKey,
  nullSink,
  sha256Hex,
  sign,
  verify,
  writeContainer,
  expandLicenseToken,
  issueIssuerCertificate,
  parseAnyLicenseToken,
  unwrapLicenseKey
} from './pauCrypto';

/** License files accepted when importing a package from another installation. */
const LICENSE_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'bmp', 'gif'];
const LICENSE_TEXT_EXTENSIONS = ['txt', 'slsp', 'lic'];
/** SLSP2 (QR License Generator, five parts) first, SLSP3 = the compact QR form of either, so its longer token is not cut to an SLSP1-like prefix. */
const LICENSE_TOKEN_PATTERN = /SLSP2(?:\.[A-Za-z0-9_-]+){4}|SLSP1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|SLSP3\.[0-9]+/;
import { QuestionService } from './questions';
import { collectAssetIds } from './sanitize';

export interface BuildOptions {
  courseId: string;
  versionLabel: string;
  authMode: AuthorizationMode;
  includeMaterials: boolean;
  includeCodeAndZip: boolean;
  includeQuestions: boolean;
  /** Sections to include; null = all. */
  sectionIds: string[] | null;
  compress: boolean;
  publish: boolean;
}

export interface BuildProgress {
  step: 1 | 2 | 3 | 4;
  label: string;
  percent: number;
  done: boolean;
}

export interface VerifyCheck {
  label: string;
  ok: boolean;
  detail: string;
}

export interface VerifyReport {
  ok: boolean;
  fileName: string;
  sizeBytes: number;
  courseTitle: string;
  versionLabel: string;
  createdAt: string;
  checks: VerifyCheck[];
}

export interface BuildEstimate {
  counts: PackageCounts;
  estimatedBytes: number;
  invalidQuestions: Array<{ id: string; title: string; errors: string[] }>;
}

type PackageRow = Omit<PackageRecord, 'counts' | 'verified' | 'fileName' | 'courseTitle'> & { counts: string; verified: number; courseTitle: string };

const PACKAGE_COLUMNS =
  'p.id, p.course_id AS courseId, c.title AS courseTitle, p.version_label AS versionLabel, p.file_path AS filePath, p.size, p.sha256, p.key_id AS keyId, ' +
  'p.auth_mode AS authMode, p.status, p.counts, p.verified, p.built_at AS builtAt, p.built_by AS builtBy';

function toRecord(r: PackageRow): PackageRecord {
  return Object.assign({}, r, {
    counts: parseJson<PackageCounts>(r.counts, { chapters: 0, sections: 0, materials: 0, questions: 0, assessments: 0, assets: 0 }),
    verified: r.verified === 1,
    fileName: path.basename(r.filePath)
  });
}

const DEFLATE = { none: null, normal: 6, maximum: 9 } as const;

/** Numeric form of a semantic version, bound into every entry's AAD. */
export function numericVersion(label: string): number {
  const parts = label.split('.').map((x) => parseInt(x, 10) || 0);
  return parts[0] * 1000000 + parts[1] * 1000 + parts[2];
}

function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    fs.createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pe-pau-'));
}

function removeDir(dir: string): void {
  try {
    const anyFs = fs as unknown as { rmSync?: (p: string, o: object) => void };
    if (anyFs.rmSync) anyFs.rmSync(dir, { recursive: true, force: true });
    else fs.rmdirSync(dir, { recursive: true });
  } catch (e) {
    /* best effort */
  }
}

/** Replaces every occurrence of mapped ids inside a JSON-serialisable value. */
function remapIds<T>(value: T, map: Map<string, string>): T {
  const json = JSON.stringify(value).replace(/"([A-Za-z0-9_-]{8,64})"/g, (whole, idText: string) => (map.has(idText) ? '"' + map.get(idText) + '"' : whole));
  return JSON.parse(json) as T;
}

export class PackageService {
  constructor(
    private ctx: Ctx,
    private courses: CourseService,
    private materials: MaterialService,
    private questions: QuestionService,
    private assessments: AssessmentService,
    private media: MediaService,
    private keys: KeyStore,
    private settings: () => { verifyAfterBuild: boolean; compression: 'none' | 'normal' | 'maximum' },
    private decodeQrImage: (file: string) => string | null = () => null
  ) {}

  /* ---------------- snapshot ---------------- */

  snapshot(options: Pick<BuildOptions, 'courseId' | 'includeMaterials' | 'includeCodeAndZip' | 'includeQuestions' | 'sectionIds'>): PauCourseDocument {
    const course = this.courses.get(options.courseId);
    const wanted = options.sectionIds ? new Set(options.sectionIds) : null;
    const allQuestions: Question[] = [];
    const chapters = this.courses
      .listChapters(course.id)
      .map((ch) => ({
        id: ch.id,
        title: ch.title,
        position: ch.position,
        sections: this.ctx.db
          .all<{ id: string }>('SELECT id FROM sections WHERE chapter_id = :id ORDER BY position', { id: ch.id })
          .filter((s) => !wanted || wanted.has(s.id))
          .map((s) => {
            const section = this.courses.getSection(s.id);
            const materials: Material[] = this.materials
              .listBySection(s.id)
              .filter((m) => (m.kind === 'media' ? options.includeMaterials : options.includeCodeAndZip));
            const questions = options.includeQuestions ? this.questions.list({ sectionId: s.id }) : [];
            questions.forEach((q) => allQuestions.push(q));
            return {
              id: section.id,
              title: section.title,
              position: section.position,
              doc: options.includeMaterials ? section.doc : { type: 'doc' as const, content: [{ type: 'paragraph' }] },
              tags: section.tags,
              materials,
              questions
            };
          })
      }))
      .filter((ch) => ch.sections.length > 0 || !wanted);

    const includedIds = new Set(allQuestions.map((q) => q.id));
    const assessments: Assessment[] = options.includeQuestions
      ? this.assessments.list(course.id).map((a) => Object.assign({}, a, { questionIds: a.questionIds.filter((id) => includedIds.has(id)) }))
      : [];
    const categoryIds = new Set<string>();
    allQuestions.forEach((q) => q.categoryId && categoryIds.add(q.categoryId));
    assessments.forEach((a) => a.categoryWeights.forEach((w) => categoryIds.add(w.categoryId)));
    const categories: AssessmentCategory[] = this.questions.listCategories().filter((c) => categoryIds.has(c.id));

    const doc: PauCourseDocument = {
      formatVersion: PAU_FORMAT_VERSION,
      course: {
        id: course.id,
        code: course.code,
        title: course.title,
        description: course.description,
        author: course.author,
        objectives: course.objectives,
        language: course.language,
        coverAssetId: course.coverAssetId,
        versionLabel: course.versionLabel,
        publishedAt: course.publishedAt
      },
      categories,
      chapters,
      assessments,
      assets: []
    };
    const assetIds = collectAssetIds(doc, new Set<string>());
    doc.assets = Array.from(assetIds)
      .map((id) => this.media.find(id))
      .filter((a): a is Asset => !!a);
    return doc;
  }

  private countsOf(doc: PauCourseDocument): PackageCounts {
    let sections = 0;
    let materials = 0;
    let questions = 0;
    doc.chapters.forEach((ch) =>
      ch.sections.forEach((s) => {
        sections += 1;
        materials += s.materials.length;
        questions += s.questions.length;
      })
    );
    return { chapters: doc.chapters.length, sections, materials, questions, assessments: doc.assessments.length, assets: doc.assets.length };
  }

  private parseOptions(raw: unknown): BuildOptions {
    const o = requireObject(raw, 'build options');
    const version = requireText(o.versionLabel, 'Package version', 5, 14).replace(/^v/i, '');
    if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)) throw new UserError('Package version must look like 1.0.0.');
    return {
      courseId: requireId(o.courseId, 'course'),
      versionLabel: version,
      authMode: requireOneOf<AuthorizationMode>(o.authMode, ['qr_offline', 'license_server'], 'authorization mode'),
      includeMaterials: requireBool(o.includeMaterials, 'include materials'),
      includeCodeAndZip: requireBool(o.includeCodeAndZip, 'include code'),
      includeQuestions: requireBool(o.includeQuestions, 'include questions'),
      sectionIds: o.sectionIds == null ? null : requireIds(o.sectionIds, 'sections'),
      compress: requireBool(o.compress, 'compress'),
      publish: requireBool(o.publish, 'publish')
    };
  }

  estimate(raw: unknown): BuildEstimate {
    const options = this.parseOptions(Object.assign({ versionLabel: '1.0.0', authMode: 'qr_offline', compress: true, publish: false }, raw as object));
    const doc = this.snapshot(options);
    const invalidQuestions: BuildEstimate['invalidQuestions'] = [];
    doc.chapters.forEach((ch) =>
      ch.sections.forEach((s) =>
        s.questions.forEach((q) => {
          const errors = validateQuestion(q);
          if (errors.length > 0) invalidQuestions.push({ id: q.id, title: q.title, errors });
        })
      )
    );
    const assetBytes = doc.assets.reduce((sum, a) => sum + a.size, 0);
    return { counts: this.countsOf(doc), estimatedBytes: assetBytes + Buffer.byteLength(JSON.stringify(doc)) + 4096, invalidQuestions };
  }

  /* ---------------- build ---------------- */

  async build(raw: unknown): Promise<PackageRecord> {
    const options = this.parseOptions(raw);
    const course = this.courses.get(options.courseId);
    const progress = (p: BuildProgress) => this.ctx.emit('build:progress', p);
    const existing = this.ctx.db.get<{ id: string; status: string; licenses: number }>(
      'SELECT p.id, p.status, (SELECT COUNT(*) FROM licenses l WHERE l.package_id = p.id) AS licenses FROM packages p WHERE p.course_id = :c AND p.version_label = :v',
      { c: course.id, v: options.versionLabel }
    );
    if (existing && (existing.status === 'published' || existing.licenses > 0))
      throw new UserError('Version ' + options.versionLabel + ' was already published or licensed. Increase the package version.');

    // 1. Collect data
    progress({ step: 1, label: 'Collecting course data', percent: 5, done: false });
    const doc = this.snapshot(options);
    doc.course.versionLabel = options.versionLabel;
    if (options.publish) doc.course.publishedAt = nowIso();
    const invalid: string[] = [];
    doc.chapters.forEach((ch) =>
      ch.sections.forEach((s) =>
        s.questions.forEach((q) => {
          const errors = validateQuestion(q);
          if (errors.length > 0) invalid.push('"' + q.title + '": ' + errors[0]);
        })
      )
    );
    if (invalid.length > 0) throw new UserError('Fix ' + invalid.length + ' invalid question(s) before building. First: ' + invalid[0]);
    for (const asset of doc.assets) {
      if (!(await this.media.verifyIntegrity(asset))) throw new UserError('Media file "' + asset.fileName + '" is missing or was modified outside the editor.');
    }
    const publisher = this.keys.publisher();

    // 2. Encrypt
    progress({ step: 2, label: 'Encrypting content (AES-256-GCM)', percent: 20, done: false });
    const packageId = newId();
    const keyId = newId();
    const cek = newContentKey();
    const level = options.compress ? DEFLATE[this.settings().compression] : null;
    const tmp = makeTempDir();
    const outDir = this.ctx.paths.packages;
    fs.mkdirSync(outDir, { recursive: true });
    const version = numericVersion(options.versionLabel);
    const fileName = safeFileName(course.title).replace(/\s+/g, '_') + '_v' + options.versionLabel + PAU_EXTENSION;
    const target = path.join(outDir, fileName);
    try {
      const entries: PauEntryInfo[] = [];
      const files: Array<{ path: string; file: string }> = [];
      const courseFile = path.join(tmp, 'course.bin');
      const courseInfo = await encryptStreamToFile(
        bufferStream(Buffer.from(JSON.stringify(doc), 'utf8')),
        cek,
        aadFor(course.id, version, PAU_ENTRIES.course),
        level === null ? 6 : level,
        courseFile
      );
      entries.push({ path: PAU_ENTRIES.course, kind: 'course', assetId: null, plainSize: courseInfo.plainSize, compression: 'deflate', sha256: courseInfo.sha256 });
      files.push({ path: PAU_ENTRIES.course, file: courseFile });
      for (let i = 0; i < doc.assets.length; i += 1) {
        const asset = doc.assets[i];
        const entryPath = PAU_ENTRIES.assetPrefix + asset.id + '.bin';
        const out = path.join(tmp, asset.id + '.bin');
        const compressible = level !== null && /^(text\/|application\/(json|xml|pdf)|image\/(svg\+xml|bmp)|audio\/wav)/.test(asset.mimeType);
        const info = await encryptStreamToFile(fs.createReadStream(this.media.filePath(asset.id)), cek, aadFor(course.id, version, entryPath), compressible ? level : null, out);
        entries.push({ path: entryPath, kind: 'asset', assetId: asset.id, plainSize: info.plainSize, compression: compressible ? 'deflate' : 'none', sha256: info.sha256 });
        files.push({ path: entryPath, file: out });
        progress({ step: 2, label: 'Encrypting ' + asset.fileName, percent: 20 + Math.round((50 * (i + 1)) / doc.assets.length), done: false });
      }

      // 3. Package
      progress({ step: 3, label: 'Writing .pau package', percent: 75, done: false });
      const header: PauHeader = {
        format: PAU_FORMAT,
        formatVersion: PAU_FORMAT_VERSION,
        packageId,
        createdAt: nowIso(),
        generator: 'Problem Editor ' + this.ctx.appVersion,
        course: { id: course.id, title: course.title, version },
        encryption: { algorithm: PAU_CIPHER, keyId },
        publisher: { algorithm: PAU_SIGNATURE_ALGORITHM, keyFingerprint: publisher.fingerprint, publicKey: publisher.publicKeyDer.toString('base64') },
        escrow: this.escrowFor(cek),
        entries
      };
      const headerBytes = Buffer.from(JSON.stringify(header, null, 2), 'utf8');
      const signature = sign(headerBytes, publisher.privateKey);
      const tmpTarget = target + '.partial';
      const containerEntries: ContainerEntry[] = [
        { path: PAU_ENTRIES.header, data: headerBytes },
        { path: PAU_ENTRIES.signature, data: signature }
      ];
      files.forEach((f) => containerEntries.push({ path: f.path, file: f.file }));
      const size = await writeContainer(tmpTarget, containerEntries);
      fs.renameSync(tmpTarget, target);

      // 4. Verify
      let verified = false;
      if (this.settings().verifyAfterBuild) {
        progress({ step: 4, label: 'Verifying package integrity', percent: 85, done: false });
        const report = await this.verifyFile(target, cek);
        if (!report.ok) {
          fs.unlinkSync(target);
          const failed = report.checks.filter((c) => !c.ok)[0];
          throw new UserError('Verification failed: ' + (failed ? failed.label + ' - ' + failed.detail : 'unknown error'));
        }
        verified = true;
      }


      const counts = this.countsOf(doc);
      const fileSha = await sha256OfFile(target);
      this.ctx.db.tx(() => {
        if (existing) this.ctx.db.run('DELETE FROM packages WHERE id = :id', { id: existing.id });
        this.ctx.db.run(
          'INSERT INTO packages (id, course_id, version_label, file_path, size, sha256, key_id, auth_mode, status, counts, verified, built_at, built_by) ' +
            'VALUES (:id, :c, :v, :f, :s, :h, :k, :a, :st, :counts, :ver, :at, :by)',
          {
            id: packageId,
            c: course.id,
            v: options.versionLabel,
            f: target,
            s: size,
            h: fileSha,
            k: keyId,
            a: options.authMode,
            st: options.publish ? 'published' : 'draft',
            counts: JSON.stringify(counts),
            ver: verified,
            at: nowIso(),
            by: currentUsername(this.ctx)
          }
        );
        this.ctx.db.run('INSERT INTO course_keys (key_id, package_id, course_id, protected_key, created_at) VALUES (:k, :p, :c, :pk, :at)', {
          k: keyId,
          p: packageId,
          c: course.id,
          pk: this.keys.protectKey(cek),
          at: nowIso()
        });
        this.courses.update(course.id, options.publish ? { status: 'published', versionLabel: options.versionLabel } : { versionLabel: options.versionLabel });
        if (options.publish) this.ctx.db.run('UPDATE courses SET published_at = :at WHERE id = :id', { at: nowIso(), id: course.id });
      });
      audit(this.ctx, options.publish ? 'publish' : 'build', 'package', packageId, fileName);
      progress({ step: 4, label: 'Package ready', percent: 100, done: true });
      return this.get(packageId);
    } finally {
      removeDir(tmp);
    }
  }

  /* ---------------- organisation escrow key (optional) ---------------- */
  // Without it, packages carry their content key for the built-in product key
  // and any QR License Number Generator can import them. With it, the content
  // key is wrapped only for the organisation key exported by the licensing
  // office's generator (.slsporg), so extracting the product key from one
  // generator no longer opens these packages.

  organizationKey(): OrganizationKeyInfo | null {
    const raw = this.ctx.db.scalar("SELECT value FROM settings WHERE key = 'organizationEscrowKey'");
    const k = raw ? parseJson<OrganizationKeyInfo & { publicKey: string } | null>(String(raw), null) : null;
    return k ? { name: k.name, fingerprint: k.fingerprint, importedAt: k.importedAt } : null;
  }

  private organizationKeyDer(): Buffer | null {
    const raw = this.ctx.db.scalar("SELECT value FROM settings WHERE key = 'organizationEscrowKey'");
    const k = raw ? parseJson<{ publicKey: string; fingerprint: string } | null>(String(raw), null) : null;
    if (!k) return null;
    const der = Buffer.from(k.publicKey, 'base64');
    if (fingerprintOf(der) !== k.fingerprint) throw new UserError('The stored organisation key is damaged: import it again in Settings > Organisation key.');
    return der;
  }

  /** Reads an organisation key file (.slsporg) exported by the QR License Number Generator. */
  importOrganizationKey(file: string): OrganizationKeyInfo {
    if (fs.statSync(file).size > 64 * 1024) throw new UserError('This is not an organisation key file (.slsporg).');
    const f = parseJson<{ format?: string; formatVersion?: number; name?: string; publicKey?: string; fingerprint?: string } | null>(fs.readFileSync(file, 'utf8'), null);
    if (!f || f.format !== 'slsp-organization-key' || f.formatVersion !== 1 || typeof f.publicKey !== 'string') throw new UserError('This is not an organisation key file (.slsporg).');
    const der = Buffer.from(f.publicKey, 'base64');
    let key;
    try {
      key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    } catch (e) {
      throw new UserError('The organisation key file is damaged.');
    }
    if (key.asymmetricKeyType !== 'rsa' || ((key as unknown as { asymmetricKeyDetails?: { modulusLength?: number } }).asymmetricKeyDetails || { modulusLength: 3072 }).modulusLength! < 2048)
      throw new UserError('The organisation key must be an RSA key of at least 2048 bits.');
    const fingerprint = fingerprintOf(der);
    if (f.fingerprint && f.fingerprint !== fingerprint) throw new UserError('The organisation key file is damaged.');
    if (fingerprint === PRODUCT_ESCROW_FINGERPRINT) throw new UserError('This is the built-in product key, not an organisation key.');
    const info: OrganizationKeyInfo = { name: String(f.name || 'Organisation').slice(0, 80), fingerprint, importedAt: nowIso() };
    this.ctx.db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('organizationEscrowKey', :v)", { v: JSON.stringify(Object.assign({ publicKey: der.toString('base64') }, info)) });
    audit(this.ctx, 'import', 'organization_key', null, info.name + ' ' + fingerprint.slice(0, 16));
    return info;
  }

  removeOrganizationKey(): void {
    this.ctx.db.run("DELETE FROM settings WHERE key = 'organizationEscrowKey'");
    audit(this.ctx, 'delete', 'organization_key', null, 'packages use the product key again');
  }

  /** Recipient of the content key in new packages: the organisation key when set, else the product key. */
  private escrowFor(cek: Buffer): NonNullable<PauHeader['escrow']> {
    const org = this.organizationKeyDer();
    const key = org ? createPublicKey({ key: org, format: 'der', type: 'spki' }) : createPublicKey(PRODUCT_ESCROW_PUBLIC_KEY);
    return {
      algorithm: PAU_KEY_WRAP_ALGORITHM,
      recipientFingerprint: org ? fingerprintOf(org) : PRODUCT_ESCROW_FINGERPRINT,
      wrappedKey: publicEncrypt({ key, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, cek).toString('base64')
    };
  }

  /* ---------------- license server key escrow ---------------- */

  private licenseServerKeyFile(): string {
    return path.join(this.ctx.userDataDir, 'keys', 'license-server.pem');
  }

  licenseServerKeyDer(): Buffer | null {
    const file = this.licenseServerKeyFile();
    if (!fs.existsSync(file)) return null;
    return createPublicKey(fs.readFileSync(file, 'utf8')).export({ type: 'spki', format: 'der' }) as Buffer;
  }

  licenseServerFingerprint(): string | null {
    const der = this.licenseServerKeyDer();
    return der ? fingerprintOf(der) : null;
  }

  /** Stores the RSA public key used for .paukey key escrow. */
  private setLicenseServerKey(pem: string): string {
    let key;
    try {
      key = createPublicKey(pem);
    } catch (e) {
      throw new UserError('The link request does not contain a valid generator key. Save a new link request in the generator.');
    }
    if (key.asymmetricKeyType !== 'rsa') throw new UserError("The link request does not contain the generator's RSA key. Save a new link request in the generator.");
    const der = key.export({ type: 'spki', format: 'der' }) as Buffer;
    if (der.length < 290) throw new UserError('The generator key in the link request is too small (RSA 2048 bits or more).');
    fs.mkdirSync(path.dirname(this.licenseServerKeyFile()), { recursive: true });
    fs.writeFileSync(this.licenseServerKeyFile(), key.export({ type: 'spki', format: 'pem' }) as string, 'utf8');
    audit(this.ctx, 'import', 'license_server_key', null, fingerprintOf(der));
    return fingerprintOf(der);
  }

  /**
   * Links a QR License Number Generator (SRS 8): reads its link request,
   * installs its RSA key for .paukey escrow and signs an issuer certificate
   * for its ECDSA key with the publisher key (shared/license.ts). The
   * publisher private key itself never leaves this computer.
   */
  async linkGenerator(options: Record<string, unknown>): Promise<{ file: string; certificateId: string; name: string; validUntil: string | null } | null> {
    const years = Number(options && options.validityYears);
    if (!(years >= 0 && years <= 20)) throw new UserError('Choose a validity of 0-20 years (0 = no end date).');
    const files = await this.ctx.dialogs.openFiles({ title: 'License generator link request', filters: [{ name: 'Link request', extensions: ['slspreq', 'json'] }], multiple: false });
    if (files.length === 0) return null;
    if (fs.statSync(files[0]).size > 64 * 1024) throw new UserError('The file is not a license generator link request.');
    let req: IssuerLinkRequest;
    try {
      req = JSON.parse(fs.readFileSync(files[0], 'utf8')) as IssuerLinkRequest;
    } catch (e) {
      throw new UserError('The file is not a license generator link request.');
    }
    if (!req || req.format !== 'slsp-issuer-request' || req.formatVersion !== 1 || typeof req.issuerKey !== 'string' || typeof req.escrowKey !== 'string')
      throw new UserError('The file is not a license generator link request.');
    const issuerDer = Buffer.from(req.issuerKey, 'base64');
    let issuer;
    try {
      issuer = createPublicKey({ key: issuerDer, format: 'der', type: 'spki' });
    } catch (e) {
      throw new UserError('The link request contains an invalid issuer key.');
    }
    if (issuer.asymmetricKeyType !== 'ec' || issuerDer.length !== 91) throw new UserError('The issuer key must be an ECDSA P-256 public key.');
    const escrowFingerprint = this.setLicenseServerKey(req.escrowKey);
    const publisher = this.keys.publisher();
    const name = String(req.name || 'QR License Generator').slice(0, 80);
    const now = new Date();
    const validUntil = years > 0 ? new Date(now.getTime() + years * 365.25 * 86400000).toISOString() : null;
    const cert: IssuerCertificate = { v: 1, id: newId(), iss: publisher.fingerprint, key: req.issuerKey, name, nb: now.toISOString(), na: validUntil, c: null };
    const file: IssuerCertificateFile = {
      format: 'slsp-issuer-certificate',
      formatVersion: 1,
      certificate: issueIssuerCertificate(cert, publisher.privateKey),
      publisherKey: publisher.publicKeyDer.toString('base64'),
      publisherFingerprint: publisher.fingerprint,
      escrowFingerprint
    };
    const target = await this.ctx.dialogs.saveFile({
      title: 'Save license generator certificate',
      defaultPath: 'license-generator.slspcert',
      filters: [{ name: 'Generator certificate', extensions: ['slspcert'] }]
    });
    if (!target) return null;
    fs.writeFileSync(target, JSON.stringify(file, null, 2), 'utf8');
    audit(this.ctx, 'link_generator', 'issuer_certificate', cert.id, name + ' (issuer ' + fingerprintOf(issuerDer).slice(0, 16) + ')');
    return { file: target, certificateId: cert.id, name, validUntil };
  }

  /**
   * Writes the .paukey of an already built package for the linked generator, so a
   * package built in the "QR code (offline)" mode (or before the generator was
   * linked) can be used there without a rebuild. The file goes next to the .pau.
   */
  async writeKeyFile(id: unknown): Promise<string> {
    const record = this.get(id);
    const escrowKey = this.licenseServerKeyDer();
    if (!escrowKey) throw new UserError("Link the QR License Number Generator first: Settings > Licensing & QR > Link generator... with the generator's link request (.slspreq).");
    if (!fs.existsSync(record.filePath)) throw new UserError('The package file is missing: ' + record.filePath);
    const reader = await ContainerReader.open(record.filePath);
    let target: string;
    try {
      const headerBytes = await reader.read(PAU_ENTRIES.header, 16 * 1024 * 1024);
      const header = JSON.parse(headerBytes.toString('utf8')) as PauHeader;
      if (header.packageId !== record.id) throw new UserError('The package file does not belong to this package record.');
      const cek = this.keyFor(header.encryption.keyId);
      if (!cek) throw new UserError('The content key of this package is not on this computer. Build the package again in the "License server" mode.');
      target = record.filePath.replace(/\.pau$/i, '') + PAU_KEY_EXTENSION;
      try {
        this.writeEscrow(target, escrowKey, header, headerBytes, cek);
      } finally {
        cek.fill(0);
      }
    } finally {
      reader.close();
    }
    this.ctx.db.run("UPDATE packages SET auth_mode = 'license_server' WHERE id = :id", { id: record.id });
    audit(this.ctx, 'export', 'package_key', record.id, path.basename(target) + ' for generator ' + fingerprintOf(escrowKey).slice(0, 16));
    return target;
  }

  private writeEscrow(file: string, serverKeyDer: Buffer, header: PauHeader, headerBytes: Buffer, cek: Buffer): void {
    const publisher = this.keys.publisher();
    const serverKey = createPublicKey({ key: serverKeyDer, format: 'der', type: 'spki' });
    const wrapped = publicEncrypt({ key: serverKey, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, cek);
    const body: Omit<PauKeyEscrow, 'signature'> = {
      format: 'paukey',
      formatVersion: 1,
      packageId: header.packageId,
      courseId: header.course.id,
      courseVersion: header.course.version,
      keyId: header.encryption.keyId,
      createdAt: nowIso(),
      wrap: { algorithm: PAU_KEY_WRAP_ALGORITHM, recipientFingerprint: fingerprintOf(serverKeyDer) },
      wrappedKey: wrapped.toString('base64'),
      headerSha256: sha256Hex(headerBytes),
      publisherFingerprint: publisher.fingerprint
    };
    const signature = sign(Buffer.from(JSON.stringify(body), 'utf8'), publisher.privateKey).toString('base64');
    fs.writeFileSync(file, JSON.stringify(Object.assign({}, body, { signature }), null, 2), 'utf8');
  }

  /* ---------------- verification ---------------- */

  private keyFor(keyId: string): Buffer | null {
    const row = this.ctx.db.get<{ protectedKey: string }>('SELECT protected_key AS protectedKey FROM course_keys WHERE key_id = :k', { k: keyId });
    return row ? this.keys.unprotectKey(row.protectedKey) : null;
  }

  /** Full integrity check of a .pau file; decrypts everything when the key is known. */
  async verifyFile(file: string, knownKey?: Buffer): Promise<VerifyReport> {
    const checks: VerifyCheck[] = [];
    const add = (label: string, ok: boolean, detail = '') => checks.push({ label, ok, detail });
    const report: VerifyReport = { ok: false, fileName: path.basename(file), sizeBytes: fs.statSync(file).size, courseTitle: '', versionLabel: '', createdAt: '', checks };
    let reader: ContainerReader | null = null;
    try {
      reader = await ContainerReader.open(file);
      add('Package container', true, reader.names().length + ' entries');
      const headerBytes = await reader.read(PAU_ENTRIES.header, 16 * 1024 * 1024);
      const header = JSON.parse(headerBytes.toString('utf8')) as PauHeader;
      if (header.format !== PAU_FORMAT || header.formatVersion !== PAU_FORMAT_VERSION) {
        add('Package format', false, 'Unsupported format ' + header.format + ' v' + header.formatVersion);
        return report;
      }
      add('Package format', true, '.pau v' + header.formatVersion);
      report.courseTitle = header.course.title;
      report.createdAt = header.createdAt;
      const signature = await reader.read(PAU_ENTRIES.signature, 4096);
      const publisherDer = Buffer.from(header.publisher.publicKey, 'base64');
      add('Publisher signature', verify(headerBytes, signature, publisherDer), header.publisher.algorithm);
      const ownFingerprint = this.keys.publisherFingerprint();
      add(
        'Trusted publisher',
        fingerprintOf(publisherDer) === header.publisher.keyFingerprint && header.publisher.keyFingerprint === ownFingerprint,
        header.publisher.keyFingerprint === ownFingerprint ? 'Signed by this installation' : 'Signed by another publisher key'
      );
      const listed = new Set(header.entries.map((e) => e.path).concat([PAU_ENTRIES.header, PAU_ENTRIES.signature]));
      const unexpected = reader.names().filter((n) => !listed.has(n));
      add('No unlisted entries', unexpected.length === 0, unexpected.length ? unexpected.slice(0, 3).join(', ') : 'OK');
      let hashOk = true;
      for (const entry of header.entries) {
        if (!reader.has(entry.path) || (await reader.sha256(entry.path)) !== entry.sha256) {
          hashOk = false;
          add('Entry integrity', false, 'Hash mismatch or missing: ' + entry.path);
          break;
        }
      }
      if (hashOk) add('Entry integrity (SHA-256)', true, header.entries.length + ' encrypted entries');
      const cek = knownKey || this.keyFor(header.encryption.keyId);
      if (!cek) {
        add('Decryption', true, 'Skipped: the content key is not held by this installation (license required).');
      } else {
        const courseEntry = header.entries.filter((e) => e.kind === 'course')[0];
        const raw = await reader.read(courseEntry.path);
        const inflated = zlib.inflateRawSync(decryptBuffer(raw, cek, aadFor(header.course.id, header.course.version, courseEntry.path)));
        const doc = JSON.parse(inflated.toString('utf8')) as PauCourseDocument;
        report.versionLabel = doc.course.versionLabel;
        add('Course content decrypts', doc.course.id === header.course.id, doc.chapters.length + ' chapters');
        for (const entry of header.entries.filter((e) => e.kind === 'asset')) {
          await decryptStream(await reader.stream(entry.path), cek, aadFor(header.course.id, header.course.version, entry.path), entry.compression === 'deflate', nullSink());
        }
        add('Media decrypts (GCM tags)', true, header.entries.length - 1 + ' files');
      }
    } catch (e) {
      add('Package readable', false, e instanceof Error ? e.message : String(e));
    } finally {
      if (reader) reader.close();
    }
    report.ok = checks.every((c) => c.ok);
    return report;
  }

  async verifyDialog(): Promise<VerifyReport | null> {
    const files = await this.ctx.dialogs.openFiles({ title: 'Verify package', filters: [{ name: 'Course package', extensions: ['pau'] }], multiple: false });
    if (files.length === 0) return null;
    return this.verifyFile(files[0]);
  }

  async verifyRecord(id: unknown): Promise<VerifyReport> {
    const record = this.get(id);
    if (!fs.existsSync(record.filePath)) throw new UserError('The package file no longer exists: ' + record.filePath);
    const report = await this.verifyFile(record.filePath);
    this.ctx.db.run('UPDATE packages SET verified = :v WHERE id = :id', { v: report.ok, id: record.id });
    return report;
  }

  /* ---------------- history ---------------- */

  list(courseId?: unknown): PackageRecord[] {
    const where = courseId ? ' WHERE p.course_id = :c' : '';
    return this.ctx.db
      .all<PackageRow>('SELECT ' + PACKAGE_COLUMNS + ' FROM packages p JOIN courses c ON c.id = p.course_id' + where + ' ORDER BY p.built_at DESC', courseId ? { c: requireId(courseId) } : undefined)
      .map(toRecord);
  }

  get(id: unknown): PackageRecord {
    const row = this.ctx.db.get<PackageRow>('SELECT ' + PACKAGE_COLUMNS + ' FROM packages p JOIN courses c ON c.id = p.course_id WHERE p.id = :id', { id: requireId(id) });
    if (!row) throw new UserError('Package not found.');
    return toRecord(row);
  }

  setStatus(id: unknown, status: unknown): PackageRecord {
    const record = this.get(id);
    this.ctx.db.run('UPDATE packages SET status = :s WHERE id = :id', { s: requireOneOf(status, ['draft', 'published'], 'status'), id: record.id });
    audit(this.ctx, 'status', 'package', record.id, String(status));
    return this.get(record.id);
  }

  remove(id: unknown, deleteFile: unknown): void {
    const record = this.get(id);
    const licenses = Number(this.ctx.db.scalar('SELECT COUNT(*) FROM licenses WHERE package_id = :id', { id: record.id }) || 0);
    if (licenses > 0) throw new UserError('This package has ' + licenses + ' license(s). Delete or keep them before removing the package.');
    this.ctx.db.tx(() => {
      this.ctx.db.run('DELETE FROM packages WHERE id = :id', { id: record.id });
      this.ctx.db.run('DELETE FROM course_keys WHERE package_id = :id', { id: record.id });
    });
    if (deleteFile === true && fs.existsSync(record.filePath)) fs.unlinkSync(record.filePath);
    audit(this.ctx, 'delete', 'package', record.id, record.fileName);
  }

  /** Copies a built package (and its escrow file) to a folder or network share. */
  async distribute(id: unknown): Promise<string | null> {
    const record = this.get(id);
    const dir = await this.ctx.dialogs.openDirectory({ title: 'Distribute to folder (local or LAN share)' });
    if (!dir) return null;
    const target = path.join(dir, record.fileName);
    fs.copyFileSync(record.filePath, target);
    if ((await sha256OfFile(target)) !== record.sha256) throw new UserError('Copy verification failed for ' + target);
    const escrow = record.filePath.replace(/\.pau$/, PAU_KEY_EXTENSION);
    if (fs.existsSync(escrow)) fs.copyFileSync(escrow, path.join(dir, path.basename(escrow)));
    audit(this.ctx, 'distribute', 'package', record.id, target);
    return target;
  }

  async saveCopy(id: unknown): Promise<string | null> {
    const record = this.get(id);
    const target = await this.ctx.dialogs.saveFile({ title: 'Export .pau', defaultPath: record.fileName, filters: [{ name: 'Course package', extensions: ['pau'] }] });
    if (!target) return null;
    fs.copyFileSync(record.filePath, target);
    return target;
  }

  /* ---------------- import ---------------- */

  /**
   * Opens a .pau, or a .slspcourse project, as a new course copy. A .pau built
   * by another installation is opened with one of its licenses (see importPau).
   */
  async importDialog(): Promise<{ courseId: string; title: string } | null> {
    const files = await this.ctx.dialogs.openFiles({
      title: 'Import course',
      filters: [{ name: 'Course package or project', extensions: ['pau', 'slspcourse'] }],
      multiple: false
    });
    if (files.length === 0) return null;
    return /\.slspcourse$/i.test(files[0]) ? this.importProject(files[0]) : this.importPau(files[0]);
  }

  private async importPau(file: string): Promise<{ courseId: string; title: string } | null> {
    let report = await this.verifyFile(file);
    let cek: Buffer | null = null;
    if (!report.ok) {
      const failed = report.checks.filter((c) => !c.ok);
      const signatureOk = report.checks.some((c) => c.label === 'Publisher signature' && c.ok);
      // Signed correctly, but by another installation's publisher key: its content key comes from a license.
      if (!(signatureOk && failed.length === 1 && failed[0].label === 'Trusted publisher'))
        throw new UserError('The package failed verification: ' + (failed.length ? failed[0].label + ' - ' + failed[0].detail : ''));
      cek = await this.foreignContentKey(file);
      if (!cek) return null;
      // Full check again, now decrypting every entry with the key from the license.
      report = await this.verifyFile(file, cek);
      const broken = report.checks.filter((c) => !c.ok && c.label !== 'Trusted publisher')[0];
      if (broken) throw new UserError('The package failed verification: ' + broken.label + ' - ' + broken.detail);
    }
    const reader = await ContainerReader.open(file);
    const tmp = makeTempDir();
    try {
      const header = JSON.parse((await reader.read(PAU_ENTRIES.header)).toString('utf8')) as PauHeader;
      if (!cek) cek = this.keyFor(header.encryption.keyId);
      if (!cek) throw new UserError('This package was not built by this installation, so its content key is not available here.');
      const key = cek;
      const courseEntry = header.entries.filter((e) => e.kind === 'course')[0];
      const plain = zlib.inflateRawSync(decryptBuffer(await reader.read(courseEntry.path), key, aadFor(header.course.id, header.course.version, courseEntry.path)));
      const doc = JSON.parse(plain.toString('utf8')) as PauCourseDocument;
      const result = await this.importSnapshot(doc, async (asset) => {
        const entry = header.entries.filter((e) => e.assetId === asset.id)[0];
        if (!entry) return null;
        const out = path.join(tmp, asset.id);
        await decryptStream(await reader.stream(entry.path), key, aadFor(header.course.id, header.course.version, entry.path), entry.compression === 'deflate', fs.createWriteStream(out));
        return out;
      });
      if (header.publisher.keyFingerprint !== this.keys.publisherFingerprint())
        audit(this.ctx, 'import_foreign', 'course', result.courseId, path.basename(file) + ' (publisher ' + header.publisher.keyFingerprint.slice(0, 16) + ')');
      else this.registerOwnPackage(file, header, doc, result.courseId);
      return result;
    } finally {
      reader.close();
      removeDir(tmp);
    }
  }

  /**
   * A package this editor built, imported back (for example after its course was
   * deleted): it is listed again under the imported course, so that licenses can
   * be issued for this very file, the one students already installed. Licenses
   * of a newly built package would not open it: a license names one package.
   * The file is copied into the packages folder; it is marked published, so the
   * same version cannot be rebuilt over it.
   */
  private registerOwnPackage(file: string, header: PauHeader, doc: PauCourseDocument, courseId: string): void {
    if (this.ctx.db.scalar('SELECT 1 FROM packages WHERE id = :id', { id: header.packageId })) return;
    // The content key stays in course_keys (with the package's own course ID, which licenses carry).
    if (!this.ctx.db.scalar('SELECT 1 FROM course_keys WHERE key_id = :k', { k: header.encryption.keyId })) return;
    const outDir = this.ctx.paths.packages;
    fs.mkdirSync(outDir, { recursive: true });
    let target = path.join(outDir, path.basename(file));
    if (path.resolve(target).toLowerCase() !== path.resolve(file).toLowerCase()) {
      if (fs.existsSync(target)) target = path.join(outDir, path.basename(file, PAU_EXTENSION) + '_' + header.packageId.slice(0, 8) + PAU_EXTENSION);
      fs.copyFileSync(file, target);
    }
    const stat = fs.statSync(target);
    const sha = createHash('sha256').update(fs.readFileSync(target)).digest('hex');
    this.ctx.db.tx(() => {
      this.ctx.db.run(
        'INSERT INTO packages (id, course_id, version_label, file_path, size, sha256, key_id, auth_mode, status, counts, verified, built_at, built_by) ' +
          "VALUES (:id, :c, :v, :f, :s, :h, :k, 'qr_offline', 'published', :counts, 1, :at, :by)",
        {
          id: header.packageId,
          c: courseId,
          v: doc.course.versionLabel || '1.0.0',
          f: target,
          s: stat.size,
          h: sha,
          k: header.encryption.keyId,
          counts: JSON.stringify(this.countsOf(doc)),
          at: header.createdAt || nowIso(),
          by: currentUsername(this.ctx)
        }
      );
      this.ctx.db.run('UPDATE course_keys SET package_id = :p WHERE key_id = :k', { p: header.packageId, k: header.encryption.keyId });
      this.courses.update(courseId, { status: 'published', versionLabel: doc.course.versionLabel || '1.0.0' });
    });
    audit(this.ctx, 'import_package', 'package', header.packageId, path.basename(file));
  }

  /**
   * The content key of a package signed by another installation, taken from one
   * of its licenses (QR image or license text). The license must be signed by
   * the package's own publisher (directly, or by a QR License Generator that
   * publisher certified) and be for this very course and content key. Only
   * any-device licenses carry a key that can be opened here: a device-bound
   * license is encrypted for one Learning Explorer installation.
   * Returns null when the author cancels the file dialog.
   */
  private async foreignContentKey(file: string): Promise<Buffer | null> {
    const reader = await ContainerReader.open(file);
    let header: PauHeader;
    try {
      header = JSON.parse((await reader.read(PAU_ENTRIES.header, 16 * 1024 * 1024)).toString('utf8')) as PauHeader;
    } finally {
      reader.close();
    }
    const files = await this.ctx.dialogs.openFiles({
      title: 'This course was built by another Problem Editor: open one of its licenses',
      filters: [
        { name: 'License QR image or license file', extensions: LICENSE_IMAGE_EXTENSIONS.concat(LICENSE_TEXT_EXTENSIONS) },
        { name: 'License QR image', extensions: LICENSE_IMAGE_EXTENSIONS },
        { name: 'License file', extensions: LICENSE_TEXT_EXTENSIONS }
      ],
      multiple: false
    });
    if (files.length === 0) return null;
    const token = this.readLicenseToken(files[0]);
    const publisherDer = Buffer.from(header.publisher.publicKey, 'base64');
    if (fingerprintOf(publisherDer) !== header.publisher.keyFingerprint) throw new UserError('The package publisher key is damaged.');
    const parsed = parseAnyLicenseToken(token, [{ fingerprint: header.publisher.keyFingerprint, der: publisherDer }]);
    const payload = parsed.payload;
    if (payload.c !== header.course.id || payload.k !== header.encryption.keyId)
      throw new UserError('This license belongs to another course or another version of it. Choose a license issued for "' + header.course.title + '".');
    if (payload.v === LICENSE_FORMAT_VERSION_DEVICE_KEY)
      throw new UserError('This license is bound to one Learning Explorer device, so its key can only be opened there. Use a license issued for any device.');
    if (licenseNeedsNumber(payload))
      throw new UserError('This older license needs its license number and cannot be used here. Use a QR-only license issued for any device.');
    try {
      return unwrapLicenseKey(payload);
    } catch (e) {
      throw new UserError('The content key in this license could not be opened.');
    }
  }

  /** The license token in a QR image or a license text file. */
  private readLicenseToken(file: string): string {
    const ext = path.extname(file).slice(1).toLowerCase();
    if (LICENSE_TEXT_EXTENSIONS.indexOf(ext) >= 0) {
      if (fs.statSync(file).size > 1024 * 1024) throw new UserError('The file is too large.');
      const m = LICENSE_TOKEN_PATTERN.exec(fs.readFileSync(file, 'utf8'));
      if (!m) throw new UserError('The file does not contain a course license.');
      return expandLicenseToken(m[0]);
    }
    const text = this.decodeQrImage(file);
    if (!text) throw new UserError('No QR code was found in this image. Use a sharper image of the license.');
    const m = LICENSE_TOKEN_PATTERN.exec(text);
    if (!m) throw new UserError('This QR code is not a course license.');
    // A compact SLSP3 QR is returned in its classic signed form.
    return expandLicenseToken(m[0]);
  }

  async exportProject(courseId: unknown): Promise<string | null> {
    const course = this.courses.get(courseId);
    const target = await this.ctx.dialogs.saveFile({
      title: 'Export course project',
      defaultPath: safeFileName(course.title).replace(/\s+/g, '_') + '.slspcourse',
      filters: [{ name: 'Course project', extensions: ['slspcourse'] }]
    });
    if (!target) return null;
    const doc = this.snapshot({ courseId: course.id, includeMaterials: true, includeCodeAndZip: true, includeQuestions: true, sectionIds: null });
    const entries: ContainerEntry[] = [{ path: 'project.json', data: Buffer.from(JSON.stringify(doc), 'utf8') }];
    doc.assets.forEach((a) => entries.push({ path: 'assets/' + a.id, file: this.media.filePath(a.id) }));
    await writeContainer(target, entries);
    audit(this.ctx, 'export_project', 'course', course.id, target);
    return target;
  }

  private async importProject(file: string): Promise<{ courseId: string; title: string }> {
    const reader = await ContainerReader.open(file);
    const tmp = makeTempDir();
    try {
      if (!reader.has('project.json')) throw new UserError('This is not a course project file.');
      const doc = JSON.parse((await reader.read('project.json', 256 * 1024 * 1024)).toString('utf8')) as PauCourseDocument;
      if (!doc || !doc.course || !Array.isArray(doc.chapters)) throw new UserError('The course project file is damaged.');
      return await this.importSnapshot(doc, async (asset) => {
        const name = 'assets/' + asset.id;
        if (!reader.has(name)) return null;
        const out = path.join(tmp, asset.id);
        const s: Readable = await reader.stream(name);
        await new Promise<void>((resolve, reject) => s.pipe(fs.createWriteStream(out)).on('finish', resolve).on('error', reject));
        return out;
      });
    } finally {
      reader.close();
      removeDir(tmp);
    }
  }

  /** Creates a new course from a snapshot, re-identifying every record. */
  private async importSnapshot(doc: PauCourseDocument, assetFile: (asset: Asset) => Promise<string | null>): Promise<{ courseId: string; title: string }> {
    const map = new Map<string, string>();
    // Assets: reuse identical files already in the library, import the others.
    for (const asset of doc.assets || []) {
      const same = this.ctx.db.get<{ id: string }>('SELECT id FROM assets WHERE sha256 = :h LIMIT 1', { h: asset.sha256 });
      if (same) {
        map.set(asset.id, same.id);
        continue;
      }
      const source = await assetFile(asset);
      if (!source) continue;
      const imported = await this.media.importPath(source, null, undefined, asset.fileName);
      if (imported.sha256 !== asset.sha256) throw new UserError('Media file "' + asset.fileName + '" failed its integrity check.');
      map.set(asset.id, imported.id);
    }
    // Categories: match by id, then by name, else create.
    const existing = this.questions.listCategories();
    (doc.categories || []).forEach((c) => {
      const match = existing.filter((e) => e.id === c.id || e.name.toLowerCase() === c.name.toLowerCase())[0];
      map.set(c.id, match ? match.id : this.questions.createCategory(c.name, c.description).id);
    });
    const fresh = (oldId: string) => {
      const id = newId();
      map.set(oldId, id);
      return id;
    };
    const courseId = fresh(doc.course.id);
    doc.chapters.forEach((ch) => {
      fresh(ch.id);
      ch.sections.forEach((s) => {
        fresh(s.id);
        s.materials.forEach((m) => fresh(m.id));
        s.questions.forEach((q) => fresh(q.id));
      });
    });
    (doc.assessments || []).forEach((a) => fresh(a.id));
    const d = remapIds(doc, map);
    const now = nowIso();
    const db = this.ctx.db;
    db.tx(() => {
      db.run(
        'INSERT INTO courses (id, code, title, description, author, objectives, language, cover_asset_id, status, version_label, created_at, updated_at) ' +
          "VALUES (:id, :code, :title, :description, :author, :objectives, :language, :cover, 'draft', :version, :now, :now)",
        {
          id: courseId,
          code: d.course.code || '',
          title: (d.course.title + ' (imported)').slice(0, 200),
          description: d.course.description || '',
          author: d.course.author || '',
          objectives: JSON.stringify(d.course.objectives || []),
          language: d.course.language || 'en',
          cover: d.course.coverAssetId && this.media.find(d.course.coverAssetId) ? d.course.coverAssetId : null,
          version: d.course.versionLabel || '1.0.0',
          now
        }
      );
      d.chapters.forEach((ch, ci) => {
        db.run('INSERT INTO chapters (id, course_id, title, position, created_at, updated_at) VALUES (:id, :c, :t, :p, :now, :now)', { id: ch.id, c: courseId, t: ch.title, p: ci, now });
        ch.sections.forEach((s, si) => {
          db.run('INSERT INTO sections (id, chapter_id, title, position, doc, tags, created_at, updated_at) VALUES (:id, :c, :t, :p, :doc, :tags, :now, :now)', {
            id: s.id,
            c: ch.id,
            t: s.title,
            p: si,
            doc: JSON.stringify(s.doc),
            tags: JSON.stringify(s.tags || []),
            now
          });
          s.materials.forEach((m, mi) =>
            db.run('INSERT INTO materials (id, section_id, kind, title, position, body, created_at, updated_at) VALUES (:id, :s, :k, :t, :p, :b, :now, :now)', {
              id: m.id,
              s: s.id,
              k: m.kind,
              t: m.title,
              p: mi,
              b: JSON.stringify(m.body),
              now
            })
          );
        });
      });
      // Questions after all sections exist (related sections may point forward).
      d.chapters.forEach((ch) =>
        ch.sections.forEach((s) =>
          s.questions.forEach((q, qi) => {
            db.run(
              'INSERT INTO questions (id, section_id, type, title, description, content, weight, category_id, difficulty, scoring_mode, tags, spec, position, created_at, updated_at) ' +
                'VALUES (:id, :s, :type, :title, :description, :content, :weight, :cat, :difficulty, :mode, :tags, :spec, :p, :now, :now)',
              {
                id: q.id,
                s: s.id,
                type: q.type,
                title: q.title,
                description: q.description || '',
                content: JSON.stringify(q.content),
                weight: q.weight,
                cat: q.categoryId && db.scalar('SELECT 1 FROM assessment_categories WHERE id = :id', { id: q.categoryId }) ? q.categoryId : null,
                difficulty: q.difficulty || 'medium',
                mode: q.scoringMode,
                tags: JSON.stringify(q.tags || []),
                spec: JSON.stringify(q.spec),
                p: qi,
                now
              }
            );
            (q.relatedSectionIds || [s.id]).forEach((sid) => {
              if (db.scalar('SELECT 1 FROM sections WHERE id = :id', { id: sid }))
                db.run('INSERT OR IGNORE INTO question_sections (question_id, section_id) VALUES (:q, :s)', { q: q.id, s: sid });
            });
          })
        )
      );
      (d.assessments || []).forEach((a) =>
        db.run(
          'INSERT INTO assessments (id, course_id, title, type, duration_minutes, total_score, passing_score, status, scoring_method, category_weights, question_ids, shuffle, created_at, updated_at) ' +
            'VALUES (:id, :c, :t, :type, :dur, :total, :pass, :status, :method, :weights, :qids, :shuffle, :now, :now)',
          {
            id: a.id,
            c: courseId,
            t: a.title,
            type: a.type,
            dur: a.durationMinutes,
            total: a.totalScore,
            pass: a.passingScore,
            status: 'draft',
            method: a.scoringMethod,
            weights: JSON.stringify(a.categoryWeights || []),
            qids: JSON.stringify(a.questionIds || []),
            shuffle: a.shuffleQuestions === true,
            now
          }
        )
      );
    });
    audit(this.ctx, 'import', 'course', courseId, d.course.title);
    return { courseId, title: d.course.title };
  }
}
