/**
 * License generation and management (SRS 8.2-8.4).
 *
 * A license record has a license number (the reference for records, search,
 * exports and support) and, once it is issued for a device (or for any
 * device), an SLSP2 QR text signed by this generator's certified issuer key
 * (shared/license.ts). Scanning the QR code alone activates the license; the
 * student never types the license number.
 *
 * - Licenses for any device are payload version 2 (QR-only).
 * - Device-bound licenses are payload version 3: the content key is encrypted
 *   to the device encryption key of one Learning Explorer installation. That
 *   key reaches the generator only inside a signed purchase request
 *   (SLSP-REQ2). A bare device ID is never enough, because anyone can claim
 *   any device ID. The generator remembers each device's keys on first use
 *   and refuses different keys for the same device ID until an administrator
 *   resets them (Students & Devices), for example after a reinstall.
 *
 * Every issued token is checked here as a Learning Browser checks it
 * (certificate chain, signature, payload version; the content key unwraps for
 * version 2, and version 3 names the registered device key) before it is
 * stored.
 */
import { randomInt } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as QRCode from 'qrcode';
import {
  GenerateOptions,
  GenerateResult,
  LicenseDetail,
  LicenseFilter,
  LicenseKind,
  LicensePage,
  LicenseRecord,
  LicenseStats,
  LicenseStatus,
  LicenseUsage,
  PurchaseRequestInfo
} from '../../shared/generator';
import { LICENSE_FORMAT_VERSION_DEVICE_KEY, LICENSE_FORMAT_VERSION_QR_ONLY, licenseNeedsNumber, normalizeLicenseNumber } from '../../shared/license';
import { fromBase64url, localDate, localDateTime, newId, nowIso, optionalText, parseExpiry, parseJson, requireId, requireIds, requireOneOf, UserError } from '../util/common';
import { activity, audit, can, Ctx, currentUsername, requirePermission } from './context';
import { KeyService } from './keys';
import { PackageService } from './packages';
import { deviceKeyFingerprint, issueDelegatedLicenseToken, licenseQrSegments, parseAnyLicenseToken, readPurchaseRequest, unwrapLicenseKey } from './pauCrypto';
import { CRACKED_DEVICE_ID, crackedDeviceMessage, normalizeDeviceId, StudentService, toCsv } from './students';

export { PURCHASE_REQUEST_PREFIX } from '../../shared/license';

/** Characters of generated license numbers: no 0/O/1/I, so they can be read out and typed (search, support) without mistakes. */
export const NUMBER_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

interface LicenseRow {
  id: string;
  number: string;
  packageId: string;
  courseId: string;
  courseTitle: string;
  versionLabel: string;
  kind: LicenseKind;
  machineBound: number;
  bindId: string | null;
  studentId: string | null;
  studentNo: string | null;
  studentName: string | null;
  status: 'issued' | 'activated' | 'deactivated' | 'revoked';
  validUntil: string | null;
  issuedAt: string;
  activatedAt: string | null;
  token: string | null;
  batchId: string | null;
  buyerName: string;
  price: number | null;
  currency: string;
  notes: string;
  revokeReason: string;
}

type IssueKit = ReturnType<PackageService['contentKey']> & { signer: ReturnType<KeyService['signer']>; publisher: ReturnType<KeyService['publisher']> };

const SELECT =
  'SELECT l.id, l.number, l.package_id AS packageId, p.course_id AS courseId, p.title AS courseTitle, p.version_label AS versionLabel, l.kind, l.machine_bound AS machineBound, ' +
  'l.bind_id AS bindId, l.student_id AS studentId, s.student_no AS studentNo, s.name AS studentName, l.status, l.valid_until AS validUntil, l.issued_at AS issuedAt, ' +
  'l.activated_at AS activatedAt, l.token, l.batch_id AS batchId, l.buyer_name AS buyerName, l.price, l.currency, l.notes, l.revoke_reason AS revokeReason ' +
  'FROM licenses l JOIN packages p ON p.id = l.package_id LEFT JOIN students s ON s.id = l.student_id';

/** Effective status: a past validity date counts as expired. */
export function effectiveStatus(status: LicenseRow['status'], validUntil: string | null, now = Date.now()): LicenseStatus {
  if ((status === 'issued' || status === 'activated') && validUntil && new Date(validUntil).getTime() < now) return 'expired';
  return status;
}

/** Checks a number format such as "SLSP-XXXX-XXXX": X = random character, at least 8 of them. */
export function validateFormat(format: unknown): string {
  const f = String(format || '').trim().toUpperCase();
  if (!/^[A-Z0-9X-]{8,40}$/.test(f)) throw new UserError('The number format may contain letters, digits and dashes (8-40 characters); X marks a random character.');
  const randoms = (f.match(/X/g) || []).length;
  if (randoms < 8) throw new UserError('The number format needs at least 8 random characters (X) so license numbers cannot be guessed.');
  return f;
}

/** Replaces the leading segment of a format with a prefix ("SLSP-XXXX-XXXX" + "CP" -> "CP-XXXX-XXXX"). */
export function applyPrefix(format: string, prefix: string): string {
  const p = String(prefix || '').trim().toUpperCase();
  if (!p) return format;
  if (!/^[A-Z0-9]{1,10}$/.test(p)) throw new UserError('The license prefix may contain 1-10 letters and digits.');
  const parts = format.split('-');
  return parts.length > 1 && parts[0].indexOf('X') < 0 ? [p].concat(parts.slice(1)).join('-') : p + '-' + format;
}

/**
 * True when a stored QR text is an older version 1 license whose activation
 * still needs the license number (display only; the token is not verified).
 */
export function tokenNeedsNumber(token: string | null): boolean {
  if (!token) return false;
  const parts = token.split('.');
  const payload = parseJson<{ v: number } | null>(parts.length > 1 ? fromBase64url(parts[1]).toString('utf8') : '', null);
  return !!payload && typeof payload.v === 'number' && licenseNeedsNumber(payload);
}

/** Payload version of a stored QR text (0 when unreadable; the token is not verified). */
function tokenVersion(token: string): number {
  const parts = token.split('.');
  const payload = parseJson<{ v: number } | null>(parts.length > 1 ? fromBase64url(parts[1]).toString('utf8') : '', null);
  return payload && typeof payload.v === 'number' ? payload.v : 0;
}

/** A plain device ID as Learning Explorer shows it (HW- and 12 hex digits). */
const PLAIN_DEVICE_ID = /^HW-[0-9A-F]{12}$/i;

/** What the administrator entered for one device: a plain device ID, or a signed purchase request. */
export interface DeviceTarget {
  deviceId: string;
  /** The verified purchase request; null for a plain device ID. */
  request: DecodedRequest | null;
}

/** Reads a plain device ID (HW-...) or a signed purchase request (SLSP-REQ2) meant for a package. */
export function readDeviceTarget(text: string, packageId: string, courseId?: string): DeviceTarget {
  const t = String(text || '').trim();
  if (CRACKED_DEVICE_ID.test(t)) throw new UserError(crackedDeviceMessage(t));
  if (PLAIN_DEVICE_ID.test(t)) return { deviceId: normalizeDeviceId(t), request: null };
  const req = decodeRequest(t);
  if (req.packageId !== packageId) {
    if (courseId && req.courseId === courseId) throw new UserError('The request is for another version of this course. Use a license for that package version.');
    throw new UserError('The request (device ' + req.deviceId + ') is for another course package ("' + req.title + '").');
  }
  return { deviceId: req.deviceId, request: req };
}

export function randomNumber(format: string): string {
  let out = '';
  for (const ch of format) out += ch === 'X' ? NUMBER_ALPHABET[randomInt(NUMBER_ALPHABET.length)] : ch;
  return out;
}

export interface DecodedRequest {
  deviceId: string;
  courseId: string;
  packageId: string;
  title: string;
  at: string;
  rebind: string | null;
  code: string;
  /** Device encryption and signing keys (raw P-256 points) from the signed request. */
  encKey: Buffer;
  signKey: Buffer;
}

/**
 * Reads and verifies a purchase / rebind request from a Learning Explorer:
 * the signed SLSP-REQ2 code (shown as QR or saved in the request file).
 * Older unsigned requests (SLSP-REQ1) and bare device IDs are refused with a
 * message that says what to ask the student for.
 */
export function decodeRequest(text: string): DecodedRequest {
  const v = readPurchaseRequest(String(text || ''));
  return {
    deviceId: normalizeDeviceId(v.body.m),
    courseId: v.body.c,
    packageId: v.body.p,
    title: v.body.t,
    at: String(v.body.at || '').slice(0, 40),
    rebind: v.body.r || null,
    code: v.code,
    encKey: v.encKey,
    signKey: v.signKey
  };
}

export class LicenseService {
  constructor(private ctx: Ctx, private keys: KeyService, private packages: PackageService, private students: StudentService) {}

  private row(id: string): LicenseRow {
    const r = this.ctx.db.get<LicenseRow>(SELECT + ' WHERE l.id = :id', { id: requireId(id, 'license') });
    if (!r) throw new UserError('License not found.');
    return r;
  }

  private toRecord(r: LicenseRow): LicenseRecord {
    return {
      id: r.id,
      number: r.number,
      packageId: r.packageId,
      courseId: r.courseId,
      courseTitle: r.courseTitle,
      versionLabel: r.versionLabel,
      kind: r.kind,
      machineBound: !!r.machineBound,
      bindId: r.bindId,
      studentId: r.studentId,
      studentNo: r.studentNo,
      studentName: r.studentName,
      status: effectiveStatus(r.status, r.validUntil),
      validUntil: r.validUntil,
      issuedAt: r.issuedAt,
      activatedAt: r.activatedAt,
      hasToken: !!r.token,
      batchId: r.batchId,
      buyerName: r.buyerName,
      price: r.price,
      currency: r.currency,
      notes: r.notes,
      revokeReason: r.revokeReason
    };
  }

  /* ---------------- tokens ---------------- */

  /** Issues (or re-issues) the SLSP2 QR text of a license and verifies it like a Learning Browser. */
  /** Content key, signer and publisher of a package, loaded once for a whole batch. */
  private kit(packageId: string): IssueKit {
    const ck = this.packages.contentKey(packageId);
    try {
      return Object.assign(ck, { signer: this.keys.signer(ck.header.course.id), publisher: this.keys.publisher() });
    } catch (e) {
      ck.cek.fill(0);
      throw e;
    }
  }

  private issueToken(r: Pick<LicenseRow, 'id' | 'number' | 'packageId' | 'machineBound' | 'validUntil'>, bindId: string | null, shared: IssueKit | undefined, withDeviceKey: boolean): string {
    // Bound from a signed purchase request: encrypted to the device's registered key (version 3).
    // Bound from a plain device ID: version 2, checked against the device ID.
    let deviceKey: Buffer | null = null;
    if (r.machineBound) {
      if (!bindId) throw new UserError('Bind license ' + r.number + ' to a device first (enter the device ID of that device).');
      const keys = withDeviceKey ? this.students.deviceKeys(bindId) : null;
      deviceKey = keys && keys.encKey ? keys.encKey : null;
    }
    const kit = shared || this.kit(r.packageId);
    const { cek, header, signer } = kit;
    try {
      const token = issueDelegatedLicenseToken(
        {
          licenseId: r.id,
          licenseNumber: r.number,
          courseId: header.course.id,
          packageId: header.packageId,
          keyId: header.encryption.keyId,
          machineBound: !!r.machineBound,
          bindId,
          validUntil: r.validUntil,
          issuedAt: nowIso(),
          qrOnly: true,
          deviceKey
        },
        cek,
        signer.key,
        signer.certificate
      );
      // Self-check with the browsers' rules before anything is stored. The
      // generator cannot unwrap a version 3 key (only the device can); it
      // checks that the token names the registered device key instead.
      const parsed = parseAnyLicenseToken(token, [kit.publisher]);
      const p = parsed.payload;
      if (parsed.fingerprint !== kit.publisher.fingerprint || p.p !== header.packageId || p.lid !== r.id || p.b !== bindId) throw new UserError('The issued license failed its self-check.');
      if (deviceKey) {
        if (p.v !== LICENSE_FORMAT_VERSION_DEVICE_KEY || p.d !== deviceKeyFingerprint(deviceKey) || !p.x) throw new UserError('The issued license failed its self-check.');
      } else if (p.v !== LICENSE_FORMAT_VERSION_QR_ONLY || !unwrapLicenseKey(p).equals(cek)) throw new UserError('The issued license failed its self-check.');
      return token;
    } finally {
      if (!shared) cek.fill(0);
    }
  }

  /* ---------------- generation ---------------- */

  private parseOptions(raw: unknown): GenerateOptions & { decoded: DeviceTarget[] } {
    const o = (raw || {}) as Record<string, unknown>;
    const quantity = Number(o.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) throw new UserError('The quantity must be 1-10000.');
    let validUntil: string | null = null;
    if (o.validUntil) {
      // A date means "valid through the end of that day" (local time).
      const end = parseExpiry(o.validUntil);
      if (end.getTime() < Date.now()) throw new UserError('The expiration date is in the past.');
      validUntil = end.toISOString();
    }
    const packageId = requireId(o.packageId, 'course package');
    const texts = Array.isArray(o.requests) ? o.requests.map((d) => String(d).trim()).filter((d) => d) : [];
    const bindToDevice = o.bindToDevice !== false;
    if (!bindToDevice && texts.length) throw new UserError('Device IDs can only be used with device binding.');
    if (texts.length > quantity) throw new UserError('There are more device IDs than licenses.');
    const requests = texts.map((t, i) => {
      try {
        return readDeviceTarget(t, packageId);
      } catch (e) {
        throw new UserError('Line ' + (i + 1) + ': ' + (e as Error).message);
      }
    });
    const devices = requests.map((r) => r.deviceId);
    if (new Set(devices).size !== devices.length) throw new UserError('The same device ID is listed twice.');
    const price = o.price === null || o.price === undefined || o.price === '' ? null : Number(o.price);
    if (price !== null && (!isFinite(price) || price < 0 || price > 1e9)) throw new UserError('The price is invalid.');
    return {
      packageId,
      kind: requireOneOf<LicenseKind>(o.kind, ['standard', 'teacher', 'trial', 'institution'], 'license type'),
      quantity,
      validUntil,
      bindToDevice,
      requests: texts,
      decoded: requests,
      studentId: o.studentId ? requireId(o.studentId, 'student') : null,
      prefix: String(o.prefix || ''),
      format: validateFormat(applyPrefix(validateFormat(o.format || 'SLSP-XXXX-XXXX'), String(o.prefix || ''))),
      buyerName: optionalText(o.buyerName, 'Buyer', 120),
      price,
      currency: optionalText(o.currency, 'Currency', 8).toUpperCase(),
      notes: optionalText(o.notes, 'Notes', 1000)
    };
  }

  private uniqueNumber(format: string): string {
    for (let i = 0; i < 50; i += 1) {
      const n = randomNumber(format);
      if (!this.ctx.db.scalar('SELECT 1 FROM licenses WHERE number = :n', { n })) return n;
    }
    throw new UserError('Could not create a unique license number; use a longer number format.');
  }

  async generate(raw: unknown): Promise<GenerateResult> {
    requirePermission(this.ctx, 'licenses');
    const o = this.parseOptions(raw);
    const pkg = this.packages.row(o.packageId);
    if (o.studentId) this.students.get(o.studentId);
    // Active, key available, certified and valid; loaded once for the whole batch (not per license).
    const kit = this.kit(o.packageId);
    const batchId = newId();
    const now = nowIso();
    const ids: string[] = [];
    const numbers: string[] = [];
    let qr = 0;
    try {
      this.ctx.db.tx(() => {
        this.ctx.db.run('INSERT INTO batches (id, package_id, quantity, options_json, created_at, created_by) VALUES (:id, :p, :q, :o, :now, :u)', {
          id: batchId,
          p: o.packageId,
          q: o.quantity,
          o: JSON.stringify(Object.assign({}, o, { requests: o.requests.length, decoded: undefined })),
          now,
          u: currentUsername(this.ctx)
        });
        for (let i = 0; i < o.quantity; i += 1) {
          const id = newId();
          const number = this.uniqueNumber(o.format);
          const target = o.bindToDevice ? o.decoded[i] || null : null;
          const req = target ? target.request : null;
          const bindId = target ? target.deviceId : null;
          this.ctx.db.run(
            'INSERT INTO licenses (id, number, package_id, kind, machine_bound, student_id, status, valid_until, issued_at, batch_id, buyer_name, price, currency, notes, created_by, updated_at) ' +
              "VALUES (:id, :n, :p, :k, :mb, :s, 'issued', :v, :now, :b, :buyer, :price, :cur, :notes, :u, :now)",
            {
              id,
              n: number,
              p: o.packageId,
              k: o.kind,
              mb: o.bindToDevice ? 1 : 0,
              s: o.studentId,
              v: o.validUntil,
              now,
              b: batchId,
              buyer: o.buyerName,
              price: o.price,
              cur: o.currency,
              notes: o.notes,
              u: currentUsername(this.ctx)
            }
          );
          ids.push(id);
          numbers.push(number);
          // Floating licenses, and bound licenses whose device is known, get their QR code now.
          if (!o.bindToDevice || target) {
            if (target) {
              if (this.students.isBlocked(target.deviceId)) throw new UserError('Device ' + target.deviceId + ' is blocked.');
              this.students.touchDevice(target.deviceId, o.studentId);
            }
            if (req) this.students.registerDeviceKeys(req.deviceId, req.encKey, req.signKey);
            this.activateRow({ id, number, packageId: o.packageId, machineBound: o.bindToDevice ? 1 : 0, validUntil: o.validUntil }, bindId, kit, !!req);
            if (req) this.recordRequest(req, id);
            qr += 1;
          }
        }
      });
    } finally {
      kit.cek.fill(0);
    }
    audit(this.ctx, 'generate', 'license', batchId, o.quantity + ' x ' + pkg.title + ' v' + pkg.versionLabel);
    activity(this.ctx, 'Generate License', pkg.title, o.quantity === 1 ? numbers[0] : numbers[0] + ' (+' + (o.quantity - 1) + ')', o.quantity + ' license(s)');
    // The preview shows the first license's QR code (detail() alone has no image).
    const first = await this.detailWithQr(ids[0]);
    return {
      batchId,
      generated: ids.length,
      qrCodes: qr,
      licenseIds: ids,
      preview: { licenseId: first.id, number: first.number, qrDataUrl: first.qrDataUrl }
    };
  }

  /**
   * Issues the QR text and marks the license activated. withDeviceKey: true for
   * a signed purchase request, false for a plain device ID; left out on a
   * reissue, the license keeps the kind of QR code it had.
   */
  private activateRow(r: Pick<LicenseRow, 'id' | 'number' | 'packageId' | 'machineBound' | 'validUntil'> & { token?: string | null }, bindId: string | null, kit?: IssueKit, withDeviceKey?: boolean): void {
    const useKey = withDeviceKey !== undefined ? withDeviceKey : !r.token || tokenVersion(r.token) === LICENSE_FORMAT_VERSION_DEVICE_KEY;
    const token = this.issueToken(r, bindId, kit, useKey);
    const now = nowIso();
    this.ctx.db.run("UPDATE licenses SET bind_id = :b, token = :t, token_issued_at = :now, status = 'activated', activated_at = COALESCE(activated_at, :now), updated_at = :now WHERE id = :id", {
      b: bindId,
      t: token,
      now,
      id: r.id
    });
  }

  /* ---------------- binding and purchase requests ---------------- */

  /** Inspects a purchase request: which device and package, and whether the package is here. */
  inspectRequest(text: unknown, packageId?: unknown): PurchaseRequestInfo {
    const plain = String(text || '').trim();
    if (PLAIN_DEVICE_ID.test(plain)) {
      // A plain device ID names no course: the license is for the package chosen on the page.
      if (!packageId) throw new UserError('Choose the course package for this device ID.');
      const p = this.packages.row(requireId(packageId, 'course package'));
      const deviceId = normalizeDeviceId(plain);
      return {
        code: deviceId,
        deviceId,
        courseId: p.courseId,
        packageId: p.id,
        courseTitle: p.title,
        requestedAt: '',
        rebindLicenseId: null,
        packageKnown: true,
        packageTitle: p.title,
        versionLabel: p.versionLabel,
        otherVersion: false
      };
    }
    const r = decodeRequest(String(text || ''));
    const pkg = this.ctx.db.get<{ title: string; versionLabel: string; status: string }>('SELECT title, version_label AS versionLabel, status FROM packages WHERE id = :id', { id: r.packageId });
    const other = !pkg ? !!this.ctx.db.scalar('SELECT 1 FROM packages WHERE course_id = :c', { c: r.courseId }) : false;
    return {
      code: r.code,
      deviceId: r.deviceId,
      courseId: r.courseId,
      packageId: r.packageId,
      courseTitle: r.title,
      requestedAt: r.at,
      rebindLicenseId: r.rebind,
      packageKnown: !!pkg,
      packageTitle: pkg ? pkg.title : null,
      versionLabel: pkg ? pkg.versionLabel : null,
      otherVersion: other
    };
  }

  private recordRequest(req: DecodedRequest, licenseId: string): void {
    this.ctx.db.run('INSERT INTO requests (id, code, device_id, course_id, package_id, course_title, requested_at, imported_at, license_id) VALUES (:id, :c, :d, :co, :p, :t, :at, :now, :l)', {
      id: newId(),
      c: req.code,
      d: req.deviceId,
      co: req.courseId,
      p: req.packageId,
      t: req.title,
      at: req.at || nowIso(),
      now: nowIso(),
      l: licenseId
    });
  }

  /**
   * Binds a license to the device that made a signed purchase request and
   * issues its QR code, encrypted to that device's key. Re-binding issues a
   * new QR code for the new device.
   */
  bind(licenseId: string, request: unknown, options: { studentId?: string | null; rebind?: boolean } = {}): LicenseDetail {
    requirePermission(this.ctx, 'licenses');
    const r = this.row(licenseId);
    const status = effectiveStatus(r.status, r.validUntil);
    if (status === 'revoked' || status === 'deactivated' || status === 'expired') throw new UserError('A ' + status + ' license cannot be issued.');
    if (!r.machineBound) throw new UserError('This license is not device-bound; its QR code works on any device.');
    const target = readDeviceTarget(String(request || ''), r.packageId, r.courseId);
    const req = target.request;
    const deviceId = target.deviceId;
    if (r.bindId && r.bindId !== deviceId && !options.rebind) throw new UserError('This license is already bound to device ' + r.bindId + '.');
    if (this.students.isBlocked(deviceId)) throw new UserError('Device ' + deviceId + ' is blocked.');
    const studentId = options.studentId ? requireId(options.studentId, 'student') : r.studentId;
    this.ctx.db.tx(() => {
      this.students.touchDevice(deviceId, studentId);
      if (req) this.students.registerDeviceKeys(req.deviceId, req.encKey, req.signKey);
      if (studentId !== r.studentId) this.ctx.db.run('UPDATE licenses SET student_id = :s WHERE id = :id', { s: studentId, id: r.id });
      this.activateRow(r, deviceId, undefined, !!req);
      if (req) this.recordRequest(req, r.id);
    });
    const rebound = !!r.bindId && r.bindId !== deviceId;
    audit(this.ctx, rebound ? 'rebind' : 'bind', 'license', r.id, r.number + ' -> ' + deviceId);
    activity(this.ctx, rebound ? 'Rebind License' : 'Activate License', r.courseTitle, r.number, deviceId);
    return this.detail(r.id);
  }

  /**
   * Handles a purchase request: binds the oldest unbound license of the
   * requested package (or a new one when none is left) to the device.
   */
  async fulfilRequest(text: unknown, options: Record<string, unknown> = {}): Promise<LicenseDetail> {
    requirePermission(this.ctx, 'licenses');
    const req = this.inspectRequest(text, options.packageId);
    if (req.rebindLicenseId) {
      const existing = this.ctx.db.get<{ id: string }>('SELECT id FROM licenses WHERE id = :id', { id: req.rebindLicenseId });
      if (existing) return this.bind(existing.id, req.code, { rebind: true, studentId: (options.studentId as string) || null });
    }
    // The same request processed twice must not use up a second license.
    const has = this.ctx.db.get<{ number: string }>(
      "SELECT number FROM licenses WHERE package_id = :p AND bind_id = :d AND status = 'activated' AND (valid_until IS NULL OR valid_until > :now) LIMIT 1",
      { p: req.packageId, d: req.deviceId, now: nowIso() }
    );
    if (has) throw new UserError('Device ' + req.deviceId + ' already has an active license for this course (' + has.number + ').');
    const free = this.ctx.db.get<{ id: string }>(
      "SELECT id FROM licenses WHERE package_id = :p AND status = 'issued' AND machine_bound = 1 AND bind_id IS NULL AND (valid_until IS NULL OR valid_until > :now) ORDER BY issued_at, number LIMIT 1",
      { p: req.packageId, now: nowIso() }
    );
    let id = free ? free.id : null;
    if (!id) {
      const pkg = this.packages.row(req.packageId);
      const s = options.settings as { defaultFormat: string; defaultPrefix: string; defaultValidityDays: number } | undefined;
      const result = await this.generate({
        packageId: pkg.id,
        kind: 'standard',
        quantity: 1,
        validUntil: s && s.defaultValidityDays > 0 ? localDate(new Date(Date.now() + s.defaultValidityDays * 86400000)) : null,
        bindToDevice: true,
        requests: [],
        format: s ? s.defaultFormat : 'SLSP-XXXX-XXXX',
        prefix: s ? s.defaultPrefix : '',
        buyerName: options.buyerName || '',
        price: options.price === undefined ? null : options.price,
        currency: options.currency || '',
        notes: 'From purchase request'
      });
      id = result.licenseIds[0];
    }
    return this.bind(id, req.code, { studentId: (options.studentId as string) || null });
  }

  /* ---------------- status changes ---------------- */

  setStatus(ids: unknown, action: unknown, reason?: unknown): number {
    requirePermission(this.ctx, 'licenses');
    const list = requireIds(ids, 'licenses');
    const a = requireOneOf<'activate' | 'deactivate' | 'revoke'>(action, ['activate', 'deactivate', 'revoke'], 'action');
    const why = optionalText(reason, 'Reason', 300);
    let changed = 0;
    const kits: Record<string, IssueKit> = {};
    try {
      this.ctx.db.tx(() =>
        list.forEach((id) => {
          const r = this.row(id);
          if (r.status === 'revoked') {
            if (list.length === 1) throw new UserError('License ' + r.number + ' is revoked; revocation cannot be undone.');
            return;
          }
          const now = nowIso();
          if (a === 'activate') {
            if (r.machineBound && !r.bindId) {
              if (list.length === 1) throw new UserError('Bind license ' + r.number + ' to a device first (use the purchase request from that device).');
              return;
            }
            if (effectiveStatus(r.status, r.validUntil) === 'expired') {
              if (list.length === 1) throw new UserError('License ' + r.number + ' has expired. Set a later expiry date (Edit) to issue a new QR code.');
              return;
            }
            if (r.status === 'activated') return;
            if (!kits[r.packageId]) kits[r.packageId] = this.kit(r.packageId);
            this.activateRow(r, r.bindId, kits[r.packageId]);
          } else if (a === 'deactivate') {
            if (r.status === 'deactivated') return;
            this.ctx.db.run("UPDATE licenses SET status = 'deactivated', last_deactivated_at = :now, updated_at = :now WHERE id = :id", { now, id });
          } else {
            this.ctx.db.run("UPDATE licenses SET status = 'revoked', revoke_reason = :r, updated_at = :now WHERE id = :id", { r: why, now, id });
          }
          changed += 1;
          activity(this.ctx, a === 'activate' ? 'Activate License' : a === 'deactivate' ? 'Deactivate License' : 'Revoke License', r.courseTitle, r.number, why);
        })
      );
    } finally {
      Object.keys(kits).forEach((k) => kits[k].cek.fill(0));
    }
    audit(this.ctx, a, 'license', list.length === 1 ? list[0] : null, changed + ' license(s)' + (why ? ': ' + why : ''));
    return changed;
  }

  update(id: string, patch: Record<string, unknown>): LicenseDetail {
    requirePermission(this.ctx, 'licenses');
    const r = this.row(id);
    const studentId = patch.studentId !== undefined ? (patch.studentId ? requireId(patch.studentId, 'student') : null) : r.studentId;
    if (studentId) this.students.get(studentId);
    let validUntil = r.validUntil;
    if (patch.validUntil !== undefined) {
      if (patch.validUntil === null || patch.validUntil === '') validUntil = null;
      else validUntil = parseExpiry(patch.validUntil).toISOString();
    }
    const price = patch.price !== undefined ? (patch.price === null || patch.price === '' ? null : Number(patch.price)) : r.price;
    if (price !== null && (!isFinite(price) || price < 0)) throw new UserError('The price is invalid.');
    this.ctx.db.tx(() => {
      this.ctx.db.run('UPDATE licenses SET student_id = :s, valid_until = :v, buyer_name = :b, price = :p, currency = :c, notes = :n, updated_at = :now WHERE id = :id', {
        s: studentId,
        v: validUntil,
        b: patch.buyerName !== undefined ? optionalText(patch.buyerName, 'Buyer', 120) : r.buyerName,
        p: price,
        c: patch.currency !== undefined ? optionalText(patch.currency, 'Currency', 8).toUpperCase() : r.currency,
        n: patch.notes !== undefined ? optionalText(patch.notes, 'Notes', 1000) : r.notes,
        now: nowIso(),
        id
      });
      // The validity date is part of the signed QR text: issue a new one.
      if (validUntil !== r.validUntil && r.token && r.status === 'activated') this.activateRow(this.row(id), r.bindId);
    });
    audit(this.ctx, 'update', 'license', id, r.number);
    return this.detail(id);
  }

  remove(ids: unknown): number {
    requirePermission(this.ctx, 'licenses');
    const list = requireIds(ids, 'licenses');
    list.forEach((id) => {
      const r = this.row(id);
      if (r.token && r.status !== 'revoked' && !can(this.ctx, 'settings'))
        throw new UserError('License ' + r.number + ' was already issued to a device; only an administrator can delete it. Revoke it instead.');
    });
    this.ctx.db.tx(() => list.forEach((id) => this.ctx.db.run('DELETE FROM licenses WHERE id = :id', { id })));
    audit(this.ctx, 'delete', 'license', null, list.length + ' license(s)');
    return list.length;
  }

  /* ---------------- queries ---------------- */

  private where(f: LicenseFilter): { sql: string; params: Record<string, string> } {
    const parts: string[] = [];
    const params: Record<string, string> = {};
    const now = nowIso();
    if (f.search && f.search.trim()) {
      parts.push('(l.number LIKE :q OR p.title LIKE :q OR s.name LIKE :q OR s.student_no LIKE :q OR l.bind_id LIKE :q OR l.buyer_name LIKE :q)');
      params.q = '%' + f.search.trim().replace(/[%_]/g, '') + '%';
    }
    if (f.packageId) {
      parts.push('l.package_id = :p');
      params.p = f.packageId;
    }
    if (f.courseId) {
      parts.push('p.course_id = :c');
      params.c = f.courseId;
    }
    if (f.status && f.status !== 'all') {
      params.now = now;
      if (f.status === 'expired') parts.push("(l.status IN ('issued', 'activated') AND l.valid_until IS NOT NULL AND l.valid_until < :now)");
      else if (f.status === 'issued' || f.status === 'activated') {
        parts.push('(l.status = :st AND (l.valid_until IS NULL OR l.valid_until >= :now))');
        params.st = f.status;
      } else {
        parts.push('l.status = :st');
        params.st = f.status;
      }
    }
    const days: Record<string, number> = { today: 1, '7d': 7, '30d': 30, year: 365 };
    if (f.period && days[f.period]) {
      parts.push('l.issued_at >= :since');
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      params.since = (f.period === 'today' ? midnight : new Date(Date.now() - days[f.period] * 86400000)).toISOString();
    }
    return { sql: parts.length ? ' WHERE ' + parts.join(' AND ') : '', params };
  }

  list(filter: unknown): LicensePage {
    const f = (filter || {}) as LicenseFilter;
    const pageSize = Math.min(200, Math.max(5, Number(f.pageSize) || 10));
    const w = this.where(f);
    const total = Number(this.ctx.db.scalar('SELECT COUNT(*) FROM licenses l JOIN packages p ON p.id = l.package_id LEFT JOIN students s ON s.id = l.student_id' + w.sql, w.params));
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages, Math.max(1, Number(f.page) || 1));
    const rows = this.ctx.db.all<LicenseRow>(SELECT + w.sql + ' ORDER BY l.issued_at DESC, l.number LIMIT ' + pageSize + ' OFFSET ' + (page - 1) * pageSize, w.params);
    return { rows: rows.map((r) => this.toRecord(r)), total, page, pageSize };
  }

  allIds(filter: unknown): string[] {
    const w = this.where((filter || {}) as LicenseFilter);
    return this.ctx.db.all<{ id: string }>('SELECT l.id FROM licenses l JOIN packages p ON p.id = l.package_id LEFT JOIN students s ON s.id = l.student_id' + w.sql, w.params).map((r) => r.id);
  }

  detail(id: string): LicenseDetail {
    const r = this.row(id);
    return Object.assign(this.toRecord(r), { token: r.token, needsNumber: tokenNeedsNumber(r.token), qrDataUrl: null as string | null, usage: this.usage(r.id) });
  }

  /** Devices that reported activating this license in their sync files (informational only). */
  usage(id: string): LicenseUsage[] {
    return this.ctx.db
      .all<Omit<LicenseUsage, 'active'> & { active: number }>(
        'SELECT u.device_id AS deviceId, d.platform, d.sync_name AS deviceName, u.active, u.activated_at AS activatedAt, u.deactivated_at AS deactivatedAt, u.updated_at AS reportedAt ' +
          'FROM license_usage u LEFT JOIN devices d ON d.device_id = u.device_id WHERE u.license_id = :id ORDER BY u.active DESC, u.updated_at DESC',
        { id }
      )
      .map((u) => ({ ...u, active: !!u.active, platform: u.platform || '', deviceName: u.deviceName || '' }));
  }

  async detailWithQr(id: string): Promise<LicenseDetail> {
    const d = this.detail(id);
    if (d.token) d.qrDataUrl = await QRCode.toDataURL(licenseQrSegments(d.token) as any, { errorCorrectionLevel: 'L', margin: 4, scale: 8 });
    return d;
  }

  /** Saves a license QR code as a BMP or PNG image (8 px per module, 4-module white border). */
  /**
   * The Courses page flow: one license per selected course for the student's
   * machine ID, bound to that device, priced with the course price, and saved
   * as QR BMP images into a folder the administrator chooses.
   */
  async issueForDevice(raw: unknown, defaults: { validityDays: number; currency: string; prefix: string; format: string }): Promise<{ folder: string; files: Array<{ course: string; number: string; file: string }> } | null> {
    requirePermission(this.ctx, 'licenses');
    const o = (raw || {}) as Record<string, unknown>;
    const ids = Array.isArray(o.packageIds) ? o.packageIds.map((x) => requireId(x, 'course package')) : [];
    if (!ids.length) throw new UserError('Select one or more courses.');
    const device = String(o.deviceId || '').trim();
    if (!device) throw new UserError('Enter the machine ID shown in the student\'s Learning Explorer.');
    // Check every course before a file dialog opens.
    const pkgs = ids.map((id) => {
      const p = this.packages.get(id);
      if (p.status !== 'active') throw new UserError(p.title + ' is inactive.');
      if (!p.hasKey) throw new UserError(p.title + ': the package has no content key; rebuild it with the current Problem Editor and import it again.');
      return p;
    });
    readDeviceTarget(device, ids[0]);
    const folder = await this.ctx.dialogs.openDirectory({ title: 'Save the QR codes (BMP) to this folder' });
    if (!folder) return null;
    const validUntil = defaults.validityDays > 0 ? new Date(Date.now() + defaults.validityDays * 86400000).toISOString().slice(0, 10) : null;
    const files: Array<{ course: string; number: string; file: string }> = [];
    for (const p of pkgs) {
      const r = await this.generate({ packageId: p.id, kind: 'standard', quantity: 1, bindToDevice: true, requests: [device], validUntil, price: p.price, currency: defaults.currency, prefix: defaults.prefix, format: defaults.format });
      const d = this.detail(r.licenseIds[0]);
      const safe = (p.title + '_v' + p.versionLabel + '_' + (d.bindId || device)).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 120);
      const file = path.join(folder, safe + '.bmp');
      writeQrBmp(file, licenseQrSegments(d.token as string));
      audit(this.ctx, 'Save QR image', 'license', d.id, path.basename(file));
      files.push({ course: p.title, number: d.number, file });
    }
    return { folder, files };
  }

  async saveQrImage(id: string): Promise<string | null> {
    requirePermission(this.ctx, 'licenses');
    const d = this.detail(id);
    if (!d.token) throw new UserError('This license has no QR code yet (bind it to a device first).');
    const target = await this.ctx.dialogs.saveFile({
      title: 'Save QR code',
      defaultPath: d.number + '.bmp',
      filters: [{ name: 'BMP image', extensions: ['bmp'] }, { name: 'PNG image', extensions: ['png'] }]
    });
    if (!target) return null;
    const segments = licenseQrSegments(d.token) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (path.extname(target).toLowerCase() === '.png') fs.writeFileSync(target, await QRCode.toBuffer(segments, { errorCorrectionLevel: 'L', margin: 4, scale: 8 }));
    else fs.writeFileSync(target, qrBmp(QRCode.create(segments, { errorCorrectionLevel: 'L' }).modules, 4, 8));
    audit(this.ctx, 'Save QR image', 'license', id, path.basename(target));
    return target;
  }

  stats(packageId?: string | null): LicenseStats {
    const now = nowIso();
    const p = packageId ? ' AND package_id = :p' : '';
    const params: Record<string, string> = { now };
    if (packageId) params.p = packageId;
    const count = (cond: string) => Number(this.ctx.db.scalar('SELECT COUNT(*) FROM licenses WHERE ' + cond + p, params));
    const live = '(valid_until IS NULL OR valid_until >= :now)';
    const issued = count("status = 'issued' AND " + live);
    return {
      total: count('1 = 1'),
      activated: count("status = 'activated' AND " + live),
      issued,
      deactivated: count("status = 'deactivated'"),
      revoked: count("status = 'revoked'"),
      expired: count("status IN ('issued', 'activated') AND valid_until IS NOT NULL AND valid_until < :now"),
      remaining: issued,
      courses: Number(this.ctx.db.scalar("SELECT COUNT(DISTINCT course_id) FROM packages WHERE status = 'active' AND deleted_at IS NULL"))
    };
  }

  /** Checks a QR license text like a Learning Browser would, and finds its record (Verify License). */
  verifyToken(text: unknown): { valid: boolean; message: string; license: LicenseRecord | null; deviceId: string | null; courseId: string | null; validUntil: string | null } {
    try {
      const parsed = parseAnyLicenseToken(String(text || ''), [this.keys.publisher()]);
      const r = this.ctx.db.get<LicenseRow>(SELECT + ' WHERE l.id = :id', { id: parsed.payload.lid });
      const rec = r ? this.toRecord(r) : null;
      let message = parsed.issuer ? 'Valid signature (issued by "' + parsed.issuer.name + '").' : 'Valid signature (issued by the Problem Editor).';
      if (rec && rec.status !== 'activated') message += ' The license is ' + rec.status + ' in this generator.';
      if (!rec) message += ' This license is not in this generator’s records.';
      if (rec) activity(this.ctx, 'Verify License', rec.courseTitle, rec.number, rec.status);
      return { valid: !rec || rec.status === 'activated', message, license: rec, deviceId: parsed.payload.b, courseId: parsed.payload.c, validUntil: parsed.payload.e };
    } catch (e) {
      return { valid: false, message: (e as Error).message, license: null, deviceId: null, courseId: null, validUntil: null };
    }
  }

  /** Records for CSV export and printing. */
  records(ids: string[]): LicenseDetail[] {
    // One query per 500 licenses instead of one per license (exports of thousands of rows).
    const byId: Record<string, LicenseRow> = {};
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const params: Record<string, string> = {};
      chunk.forEach((id, k) => (params['i' + k] = id));
      this.ctx.db.all<LicenseRow>(SELECT + ' WHERE l.id IN (' + chunk.map((_, k) => ':i' + k).join(', ') + ')', params).forEach((r) => (byId[r.id] = r));
    }
    return ids.filter((id) => byId[id]).map((id) => Object.assign(this.toRecord(byId[id]), { token: byId[id].token, needsNumber: tokenNeedsNumber(byId[id].token), qrDataUrl: null as string | null, usage: [] as LicenseUsage[] }));
  }

  async exportCsv(ids: string[], defaultName: string): Promise<string | null> {
    requirePermission(this.ctx, 'licenses');
    const target = await this.ctx.dialogs.saveFile({ title: 'Export licenses (CSV)', defaultPath: defaultName, filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!target) return null;
    const rows = this.records(ids).map((d) => [
      d.number,
      d.courseTitle,
      d.versionLabel,
      d.kind,
      d.machineBound ? 'Bound' : 'Any device',
      d.bindId || '',
      d.studentNo || '',
      d.studentName || '',
      d.status,
      d.validUntil ? localDate(d.validUntil) : '',
      localDateTime(d.issuedAt),
      d.buyerName,
      d.price === null ? '' : d.price,
      d.currency,
      d.token || ''
    ]);
    fs.writeFileSync(
      target,
      toCsv(['License Number', 'Course', 'Version', 'Type', 'Binding', 'Device', 'Student ID', 'Student', 'Status', 'Expiry Date', 'Issued', 'Buyer', 'Price', 'Currency', 'QR License Text'], rows),
      'utf8'
    );
    audit(this.ctx, 'export', 'licenses', null, rows.length + ' rows');
    return target;
  }

  /** HTML sheet of license cards (QR code + license number as reference) for printing. */
  async printSheet(ids: string[], organization: string): Promise<{ html: string; count: number; skipped: number }> {
    requirePermission(this.ctx, 'licenses');
    const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
    const cards: string[] = [];
    let skipped = 0;
    for (const d of this.records(ids)) {
      if (!d.token || d.status !== 'activated') {
        skipped += 1;
        continue;
      }
      const qr = await QRCode.toDataURL(licenseQrSegments(d.token) as any, { errorCorrectionLevel: 'L', margin: 4, scale: 8 });
      cards.push(
        '<div class="card"><div class="org">' + esc(organization) + '</div><div class="course">' + esc(d.courseTitle) + ' <span>v' + esc(d.versionLabel) + '</span></div>' +
          '<img src="' + qr + '"><div class="label">' + (d.needsNumber ? 'License number' : 'License number (reference only)') + '</div><div class="number">' + esc(d.number) + '</div>' +
          '<div class="meta">' + (d.bindId ? 'Device: ' + esc(d.bindId) : 'Any device') + (d.validUntil ? ' · Valid until ' + localDate(d.validUntil) : '') + (d.studentName ? '<br>' + esc(d.studentName) : '') + '</div>' +
          '<div class="help">Learning Explorer › License (QR) › Activate License: ' + (d.needsNumber ? 'scan the QR code, then enter the license number.' : 'scan the QR code; no license number has to be typed.') + '</div></div>'
      );
    }
    const html =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>License cards</title><style>' +
      'body{font-family:Segoe UI,Arial,sans-serif;margin:12mm;color:#0f172a}.grid{display:flex;flex-wrap:wrap;gap:6mm}' +
      '.card{width:82mm;border:1px solid #94a3b8;border-radius:4mm;padding:4mm;text-align:center;page-break-inside:avoid}' +
      '.org{font-size:9pt;color:#475569}.course{font-weight:700;font-size:11pt;margin:1mm 0}.course span{font-weight:400;color:#64748b}' +
      'img{width:56mm;height:56mm}.label{font-size:8pt;color:#64748b;margin-top:1mm}.number{font:700 13pt Consolas,monospace;letter-spacing:.5pt}' +
      '.meta{font-size:8pt;color:#334155;margin-top:1mm}.help{font-size:7pt;color:#64748b;margin-top:2mm}</style></head><body><div class="grid">' +
      cards.join('') +
      '</div></body></html>';
    if (cards.length) audit(this.ctx, 'print', 'licenses', null, cards.length + ' card(s)');
    return { html, count: cards.length, skipped };
  }

  normalizeNumber(n: string): string {
    return normalizeLicenseNumber(n);
  }
}

/** A QR module matrix as a 24-bit BMP: black modules on white, with a white border. */
/** Writes a QR code (numeric/byte segments) as a crisp 24-bit BMP: 4 modules quiet zone, 8 px per module. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function writeQrBmp(file: string, segments: any): void {
  fs.writeFileSync(file, qrBmp(QRCode.create(segments, { errorCorrectionLevel: 'L' }).modules, 4, 8));
}

function qrBmp(modules: { size: number; get(row: number, col: number): number | boolean }, margin: number, scale: number): Buffer {
  const side = (modules.size + 2 * margin) * scale;
  const rowBytes = Math.ceil((side * 3) / 4) * 4;
  const out = Buffer.alloc(54 + rowBytes * side, 0xff);
  out.write('BM', 0, 'ascii');
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(0, 6);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(side, 18);
  out.writeInt32LE(side, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(0, 30);
  out.writeUInt32LE(rowBytes * side, 34);
  out.writeInt32LE(3780, 38);
  out.writeInt32LE(3780, 42);
  out.writeUInt32LE(0, 46);
  out.writeUInt32LE(0, 50);
  for (let y = 0; y < side; y++) {
    const row = Math.floor(y / scale) - margin;
    const base = 54 + (side - 1 - y) * rowBytes; // BMP rows are stored bottom-up
    for (let x = 0; x < side; x++) {
      const col = Math.floor(x / scale) - margin;
      if (row >= 0 && col >= 0 && row < modules.size && col < modules.size && modules.get(row, col)) out.fill(0, base + x * 3, base + x * 3 + 3);
    }
  }
  return out;
}
