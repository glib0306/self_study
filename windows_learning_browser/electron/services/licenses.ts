/**
 * Course license verification and the QR purchase workflow (SRS 6.5, 6.6, 8.3).
 *
 * Activation of an SLSP1 / SLSP2 QR license (format in shared/license.ts):
 *   1. identify the course: the token's course must be installed and the
 *      token's package id and key id must match the installed package,
 *   2. verify the token signature with a trusted publisher key,
 *   3. identify the device: a machine-bound license must name this device's
 *      identifier; a license without a binding that is marked machine-bound is
 *      rejected,
 *   4. check validity (expiry) and that the clock was not set back,
 *   5. decrypt the content key and prove it opens the course content.
 *      Payload version 2 (QR-only, the default) needs nothing else: scanning,
 *      opening or pasting the QR code activates the license. Older version 1
 *      licenses also need the license number given with them,
 *   6. store the token and the content key protected with Windows DPAPI.
 * A version 1 license number is never stored, only its last characters.
 *
 * Every time a course is opened the stored license is verified again
 * (signature, package, device, expiry, clock) before the key is released.
 *
 * Revocation: the administrator's QR License Generator sends signed license
 * status files (.slspstatus, services/sync.ts). A license whose latest status
 * is revoked or deactivated is blocked here, so its course content and
 * assessments cannot be opened, until a newer status activates it again.
 *
 * Purchase: the student shows or sends a purchase-request QR / file containing
 * the course, package, this device's privacy-conscious identifier and the
 * public halves of this installation's device keys, signed with the device
 * signing key (SLSP-REQ2, shared/license.ts). The administrator issues a
 * license QR code whose content key is encrypted to the device encryption key
 * (payload version 3), which the student scans, opens or pastes here. Only
 * this installation can open it.
 *
 * Device keys: two P-256 key pairs created on first use and stored
 * DPAPI-protected (setting deviceKeys). They also sign the sync files.
 */
import * as fs from 'fs';
import * as QRCode from 'qrcode';
import { LicenseInfo, LicenseState, PurchaseRequest } from '../../shared/browser';
import { LICENSE_FORMAT_VERSION_DEVICE_KEY, licenseNeedsNumber, LicensePayload, normalizeLicenseNumber } from '../../shared/license';
import { PauHeader } from '../../shared/pau';
import { statusBlocks } from '../../shared/syncfile';
import { nowIso, UserError } from '../util/common';
import { activity, audit, Ctx } from './context';
import { LibraryService } from './library';
import { buildPurchaseRequest, DeviceKeys, deviceKeyFingerprint, expandLicenseToken, generateDeviceKeys, licenseQrSegments, parseAnyLicenseToken, parseDeviceKeys, serializeDeviceKeys, unwrapLicenseKey } from './pauCrypto';
import { SettingsService } from './settings';
import { recordChange, recordLicenseDeactivated } from './syncOutbox';
import { IntegrityService } from './integrity';

export { PURCHASE_REQUEST_PREFIX } from '../../shared/license';
/** Tolerated backwards clock movement before licenses with an expiry are blocked. */
const CLOCK_TOLERANCE_MS = 6 * 60 * 60 * 1000;

interface LicenseRow {
  id: string;
  courseId: string;
  packageId: string;
  keyId: string;
  token: string;
  licenseType: 'm' | 'f';
  bindId: string | null;
  issuedAt: string;
  expiresAt: string | null;
  activatedAt: string;
  numberHint: string;
  protectedKey: string;
  revoked: number;
  lastVerifiedAt: string | null;
}

const SELECT =
  'SELECT id, course_id AS courseId, package_id AS packageId, key_id AS keyId, token, license_type AS licenseType, bind_id AS bindId, issued_at AS issuedAt, expires_at AS expiresAt, activated_at AS activatedAt, number_hint AS numberHint, protected_key AS protectedKey, revoked, last_verified_at AS lastVerifiedAt FROM licenses';

/** Status of a license as last reported by the administrator (license_server_status). */
export interface ServerStatusRow {
  licenseId: string;
  courseId: string;
  issuerFp: string;
  status: 'issued' | 'activated' | 'deactivated' | 'revoked';
  validUntil: string | null;
  reason: string;
  updatedAt: string;
  issuerName: string;
}

const SERVER_SELECT =
  'SELECT license_id AS licenseId, course_id AS courseId, issuer_fp AS issuerFp, status, valid_until AS validUntil, reason, updated_at AS updatedAt, issuer_name AS issuerName FROM license_server_status';

export const REVOKED_REASON = 'License revoked by the administrator.';
export const DEACTIVATED_REASON = 'License deactivated by the administrator.';

/** The state a blocking administrator status puts a license in, or null when it does not block. */
export function serverBlock(s: ServerStatusRow | undefined, courseId: string, fingerprint: string): { state: LicenseState; reason: string } | null {
  if (!s || !statusBlocks(s.status) || s.courseId !== courseId || s.issuerFp !== fingerprint) return null;
  return s.status === 'revoked' ? { state: 'revoked', reason: REVOKED_REASON } : { state: 'deactivated', reason: DEACTIVATED_REASON };
}

/** Decoder for QR images (Electron nativeImage + jsQR in the app; replaceable in tests). */
export type QrImageDecoder = (file: string) => string | null;

const TAMPERED_REASON = 'The stored license record does not match its signed token.';

export class LicenseService {
  private deviceKeyCache: DeviceKeys | null = null;

  private integrity: IntegrityService | null = null;

  constructor(private ctx: Ctx, private library: LibraryService, private settings: SettingsService, private decodeQrImage: QrImageDecoder) {}

  setIntegrity(integrity: IntegrityService): void {
    this.integrity = integrity;
  }

  private requireNotLocked(): void {
    if (this.integrity && this.integrity.cracked)
      throw new UserError('This device is locked because Learning Explorer was modified. Give the device ID ' + this.integrity.displayMachineId() + ' to your teacher to receive an unlock code.');
  }

  /** Titles of courses whose stored license no longer matches its signed token (the database was edited). */
  tamperedCourses(): string[] {
    return this.rows()
      .filter((r) => this.evaluate(r).reason === TAMPERED_REASON)
      .map((r) => (this.library.findPackage(r.courseId) || { courseTitle: r.courseId }).courseTitle);
  }

  /* ---------------- device keys ---------------- */

  /**
   * This installation's device keys, created on first use. If the stored keys
   * cannot be read (for example after restoring a backup under another Windows
   * account) new keys are created; licenses issued for the old keys must then
   * be requested again.
   */
  deviceKeys(): DeviceKeys {
    if (this.deviceKeyCache) return this.deviceKeyCache;
    if (!this.ctx.secrets.available()) throw new UserError('Secure storage is not available on this computer; the device keys cannot be stored safely.');
    const stored = this.settings.getInternal('deviceKeys');
    if (stored) {
      try {
        this.deviceKeyCache = parseDeviceKeys(this.ctx.secrets.unprotect(stored));
        return this.deviceKeyCache;
      } catch (e) {
        audit(this.ctx, 'device_keys_unreadable', 'device', null, (e as Error).message);
      }
    }
    const keys = generateDeviceKeys();
    this.settings.setInternal('deviceKeys', this.ctx.secrets.protect(serializeDeviceKeys(keys)));
    audit(this.ctx, stored ? 'device_keys_replaced' : 'device_keys_created', 'device', null, '');
    this.deviceKeyCache = keys;
    return keys;
  }

  /** The device keys only when they already exist (never creates them). */
  private existingDeviceKeys(): DeviceKeys | null {
    if (this.deviceKeyCache) return this.deviceKeyCache;
    if (!this.settings.getInternal('deviceKeys')) return null;
    try {
      return this.deviceKeys();
    } catch (e) {
      return null;
    }
  }

  /* ---------------- clock ---------------- */

  /** True when the system clock is earlier than a time this app has already seen. */
  clockRolledBack(): boolean {
    const mark = this.settings.getInternal('clockWatermark');
    const now = Date.now();
    if (mark && now + CLOCK_TOLERANCE_MS < Number(mark)) return true;
    if (!mark || now > Number(mark)) this.settings.setInternal('clockWatermark', String(now));
    return false;
  }

  /* ---------------- verification ---------------- */

  /**
   * Verifies a token (SLSP1 signed by a trusted publisher, or SLSP2 issued by a
   * QR License Number Generator certified by a trusted publisher).
   */
  private publisherKeyFor(token: string): { payload: LicensePayload; fingerprint: string } {
    const keys = this.library.trustedKeys();
    if (keys.length === 0) throw new UserError('No trusted course publisher yet. Import the course package and confirm its publisher first.');
    const r = parseAnyLicenseToken(token, keys);
    return { payload: r.payload, fingerprint: r.fingerprint };
  }

  /** Publisher fingerprint a stored license chains to (null when its token no longer verifies). */
  fingerprintOf(licenseId: string): { courseId: string; fingerprint: string } | null {
    const row = this.ctx.db.get<LicenseRow>(SELECT + ' WHERE id = :id', { id: licenseId });
    if (!row) return null;
    try {
      return { courseId: row.courseId, fingerprint: this.publisherKeyFor(row.token).fingerprint };
    } catch (e) {
      return null;
    }
  }

  serverStatus(licenseId: string): ServerStatusRow | undefined {
    return this.ctx.db.get<ServerStatusRow>(SERVER_SELECT + ' WHERE license_id = :id', { id: licenseId });
  }

  /** Checks a payload against the installed package and this device. Returns the reason it is not valid, or null. */
  private problem(payload: LicensePayload, header: PauHeader | null, fingerprint: string, publisherFp: string | null): { state: LicenseState; reason: string } | null {
    if (!header) return { state: 'invalid', reason: 'The course package is not installed.' };
    if (payload.c !== header.course.id) return { state: 'invalid', reason: 'The license is for a different course.' };
    // Licenses come from the package publisher or from a generator whose course list (.pcs) names this package.
    if (publisherFp && fingerprint !== publisherFp && !this.library.catalogIssuedBy(header.packageId, fingerprint)) return { state: 'invalid', reason: 'The license was issued by a different publisher than the course package.' };
    if (payload.p !== header.packageId || payload.k !== header.encryption.keyId)
      return { state: 'invalid', reason: 'The license is for another version of this course. Import the matching package or request a new license.' };
    if (payload.t !== 'm' && payload.t !== 'f') return { state: 'invalid', reason: 'Unknown license type.' };
    if (payload.t === 'm') {
      if (!payload.b) return { state: 'invalid', reason: 'This license is not bound to a device yet. Send your machine ID (' + this.ctx.machineId + ') to the administrator to receive a bound license.' };
      if (payload.b.toUpperCase() !== this.ctx.machineId.toUpperCase()) return { state: 'invalid', reason: 'This license is registered to another device (' + payload.b + '). This device is ' + this.ctx.machineId + '.' };
    }
    if (payload.v === LICENSE_FORMAT_VERSION_DEVICE_KEY) {
      const keys = this.existingDeviceKeys();
      if (!keys || payload.d !== deviceKeyFingerprint(keys.encPublic))
        return { state: 'invalid', reason: 'This license was issued for another installation of Learning Explorer (for example before it was reinstalled). Send a new purchase request from this device.' };
    }
    if (payload.e) {
      const exp = new Date(payload.e).getTime();
      if (isNaN(exp)) return { state: 'invalid', reason: 'The license expiry date is invalid.' };
      if (this.clockRolledBack()) return { state: 'invalid', reason: 'The system clock appears to have been set back. Correct the date and time to use time-limited licenses.' };
      if (exp < Date.now()) return { state: 'expired', reason: 'The license expired on ' + payload.e.slice(0, 10) + '.' };
    }
    return null;
  }

  private evaluate(row: LicenseRow): { state: LicenseState; reason: string } {
    if (row.revoked) return { state: 'revoked', reason: 'The license was deactivated on this device.' };
    const pkg = this.library.findPackage(row.courseId);
    const header = pkg ? (JSON.parse(pkg.headerJson) as PauHeader) : null;
    let parsed: { payload: LicensePayload; fingerprint: string };
    try {
      parsed = this.publisherKeyFor(row.token);
    } catch (e) {
      return { state: 'invalid', reason: (e as Error).message };
    }
    // The stored columns must match the signed token (no tampering with the database).
    const p = parsed.payload;
    if (p.lid !== row.id || p.c !== row.courseId || p.p !== row.packageId || p.k !== row.keyId || (p.b || null) !== (row.bindId || null) || (p.e || null) !== (row.expiresAt || null))
      return { state: 'invalid', reason: TAMPERED_REASON };
    const blocked = serverBlock(this.serverStatus(row.id), row.courseId, parsed.fingerprint);
    if (blocked) return blocked;
    const issue = this.problem(p, header, parsed.fingerprint, pkg ? pkg.publisherFp : null);
    return issue || { state: 'active', reason: 'Authorized' };
  }

  private rows(courseId?: string): LicenseRow[] {
    return courseId ? this.ctx.db.all<LicenseRow>(SELECT + ' WHERE course_id = :c ORDER BY activated_at DESC', { c: courseId }) : this.ctx.db.all<LicenseRow>(SELECT + ' ORDER BY activated_at DESC');
  }

  private toInfo(row: LicenseRow, state: { state: LicenseState; reason: string }): LicenseInfo {
    const pkg = this.library.findPackage(row.courseId);
    const server = this.serverStatus(row.id);
    return {
      id: row.id,
      shortId: row.id.slice(-4).toUpperCase(),
      courseId: row.courseId,
      courseTitle: pkg ? pkg.courseTitle : '(course not installed)',
      packageId: row.packageId,
      type: row.licenseType === 'm' ? 'machine_bound' : 'floating',
      bindId: row.bindId,
      boundToThisDevice: !!row.bindId && row.bindId.toUpperCase() === this.ctx.machineId.toUpperCase(),
      issuedAt: row.issuedAt,
      activatedAt: row.activatedAt,
      expiresAt: row.expiresAt,
      state: state.state,
      stateReason: state.reason,
      lastVerifiedAt: row.lastVerifiedAt,
      // QR-only (version 2) licenses have no license number: number_hint is empty.
      maskedNumber: row.numberHint ? '****-****-****-' + row.numberHint : null,
      qrOnly: !row.numberHint,
      serverStatus: server ? server.status : null,
      serverStatusAt: server ? server.updatedAt : null,
      serverReason: server ? server.reason : ''
    };
  }

  /** The license that currently authorizes a course (or the most relevant failing one). */
  status(courseId: string): LicenseInfo | null {
    const rows = this.rows(courseId);
    if (rows.length === 0) return null;
    const evaluated = rows.map((r) => ({ r, s: this.evaluate(r) }));
    const best = evaluated.find((e) => e.s.state === 'active') || evaluated[0];
    return this.toInfo(best.r, best.s);
  }

  list(): LicenseInfo[] {
    return this.rows().map((r) => this.toInfo(r, this.evaluate(r)));
  }

  /** Verifies the license of a course now and records the check (SRS 6.5). */
  verify(courseId: string): LicenseInfo {
    const info = this.status(courseId);
    if (!info) throw new UserError('No license is activated for this course on this device.');
    if (info.state === 'active') this.ctx.db.run('UPDATE licenses SET last_verified_at = :now WHERE id = :id', { now: nowIso(), id: info.id });
    audit(this.ctx, 'verify', 'license', info.id, info.state + (info.state === 'active' ? '' : ': ' + info.stateReason));
    return Object.assign({}, info, { lastVerifiedAt: info.state === 'active' ? nowIso() : info.lastVerifiedAt });
  }

  /** KeyProvider: releases the content key only for a currently valid license. */
  contentKey(courseId: string): Buffer {
    const rows = this.rows(courseId);
    if (rows.length === 0) throw new UserError('This course is not authorized on this device. Activate a license on the License (QR) page.');
    let reason = '';
    for (const r of rows) {
      const s = this.evaluate(r);
      if (s.state !== 'active') {
        reason = reason || s.reason;
        continue;
      }
      try {
        const key = this.ctx.secrets.unprotect(r.protectedKey);
        this.ctx.db.run('UPDATE licenses SET last_verified_at = :now WHERE id = :id', { now: nowIso(), id: r.id });
        return key;
      } catch (e) {
        reason = 'The stored license key cannot be read on this Windows account. Activate the license again.';
      }
    }
    throw new UserError('Access denied: ' + reason);
  }

  /* ---------------- activation ---------------- */

  /**
   * Checks a token without activating it, so the UI can show what it is for and
   * whether it is an older (version 1) license that also needs its license number.
   */
  inspect(token: unknown): { courseId: string; courseTitle: string | null; type: 'machine_bound' | 'floating'; bindId: string | null; expiresAt: string | null; problem: string | null; needsNumber: boolean } {
    if (typeof token !== 'string' || token.length > 8000) throw new UserError('This is not a course license QR code.');
    const parsed = this.publisherKeyFor(token.trim());
    const p = parsed.payload;
    const pkg = this.library.findPackage(p.c);
    const issue = this.problem(p, pkg ? (JSON.parse(pkg.headerJson) as PauHeader) : null, parsed.fingerprint, pkg ? pkg.publisherFp : null);
    return { courseId: p.c, courseTitle: pkg ? pkg.courseTitle : null, type: p.t === 'm' ? 'machine_bound' : 'floating', bindId: p.b, expiresAt: p.e, problem: issue ? issue.reason : null, needsNumber: licenseNeedsNumber(p) };
  }

  /**
   * Activates a license QR code. The license number is only used (and required)
   * for older version 1 licenses; QR-only (version 2) licenses ignore it.
   */
  async activate(token: unknown, licenseNumber?: unknown): Promise<LicenseInfo> {
    if (typeof token !== 'string' || token.length > 8000) throw new UserError('This is not a course license QR code.');
    if (!this.ctx.secrets.available()) throw new UserError('Secure storage is not available on this computer; the license cannot be stored safely.');
    // A compact SLSP3 QR is stored in its classic SLSP1/SLSP2 form (the signed text).
    const text = expandLicenseToken(token.trim());
    this.requireNotLocked();
    const { payload, fingerprint } = this.publisherKeyFor(text);
    const needsNumber = licenseNeedsNumber(payload);
    let normalized = '';
    if (needsNumber) {
      if (typeof licenseNumber !== 'string' || normalizeLicenseNumber(licenseNumber).length < 8 || licenseNumber.length > 100)
        throw new UserError('This older license needs its license number. Enter the number you received with the QR code.');
      normalized = normalizeLicenseNumber(licenseNumber);
    }
    const pkg = this.library.findPackage(payload.c);
    if (!pkg) throw new UserError('Import the course package (.pau) for this license first.');
    const issue = this.problem(payload, JSON.parse(pkg.headerJson) as PauHeader, fingerprint, pkg.publisherFp);
    if (issue) {
      audit(this.ctx, 'activate_rejected', 'license', payload.lid, issue.reason);
      throw new UserError(issue.reason);
    }
    // A license the administrator revoked cannot be activated again (until a newer status re-activates it).
    const blocked = serverBlock(this.serverStatus(payload.lid), payload.c, fingerprint);
    if (blocked) {
      audit(this.ctx, 'activate_rejected', 'license', payload.lid, blocked.reason);
      throw new UserError(blocked.reason);
    }
    let key: Buffer;
    try {
      key = unwrapLicenseKey(payload, needsNumber ? normalized : null, payload.v === LICENSE_FORMAT_VERSION_DEVICE_KEY ? this.deviceKeys() : null);
    } catch (e) {
      audit(this.ctx, 'activate_rejected', 'license', payload.lid, needsNumber ? 'wrong license number' : 'content key cannot be opened');
      if (payload.v === LICENSE_FORMAT_VERSION_DEVICE_KEY && e instanceof UserError && e.message.indexOf('another installation') >= 0) throw e;
      throw new UserError(
        needsNumber
          ? 'The license number does not match this license QR code. Check that you typed it exactly as given (it was issued together with this QR code) and try again.'
          : 'The course key in this license QR code cannot be opened. Ask the administrator for a new license.'
      );
    }
    // Proves the key opens this package (GCM authentication of the course content).
    await this.library.decryptCourse(pkg, key);
    const activatedAt = nowIso();
    this.ctx.db.tx(() => {
      this.ctx.db.run('DELETE FROM licenses WHERE id = :id', { id: payload.lid });
      this.ctx.db.run(
        'INSERT INTO licenses (id, course_id, package_id, key_id, token, license_type, bind_id, issued_at, expires_at, activated_at, number_hint, protected_key, last_verified_at) ' +
          'VALUES (:id, :c, :p, :k, :tok, :t, :b, :i, :e, :now, :hint, :key, :now)',
        {
          id: payload.lid,
          c: payload.c,
          p: payload.p,
          k: payload.k,
          tok: text,
          t: payload.t,
          b: payload.b,
          i: payload.i,
          e: payload.e,
          now: activatedAt,
          hint: needsNumber ? normalized.slice(-4) : '',
          key: this.ctx.secrets.protect(key)
        }
      );
      if (this.integrity) this.integrity.recordProof(payload.c, payload.lid, text, fingerprint);
      // Usage report for the generator: never the license number, token or key.
      recordChange(
        this.ctx,
        'license',
        payload.lid,
        'activate',
        { courseId: payload.c, packageId: payload.p, deviceId: this.ctx.machineId, type: payload.t, activatedAt },
        this.ctx.student ? this.ctx.student.id : null
      );
    });
    key.fill(0);
    this.library.unload(payload.c);
    audit(this.ctx, 'activate', 'license', payload.lid, pkg.courseTitle);
    activity(this.ctx, 'license', 'License activated', pkg.courseTitle);
    const info = this.status(payload.c);
    if (!info) throw new UserError('The license could not be stored.');
    return info;
  }

  /** Reads a license QR code from an image file (photo or screenshot). */
  async readQrImage(): Promise<string | null> {
    const files = await this.ctx.dialogs.openFiles({ title: 'Open license QR image', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'gif'] }], multiple: false });
    if (!files.length) return null;
    return this.decodeFile(files[0]);
  }

  decodeFile(file: string): string {
    if (fs.statSync(file).size > 20 * 1024 * 1024) throw new UserError('The image is too large.');
    const text = this.decodeQrImage(file);
    if (!text) throw new UserError('No QR code was found in this image. Use a sharper, well-lit image.');
    return text;
  }

  /** Deactivates a license on this device (the stored key is deleted). */
  remove(licenseId: string): void {
    const row = this.ctx.db.get<LicenseRow>(SELECT + ' WHERE id = :id', { id: licenseId });
    if (!row) throw new UserError('License not found.');
    this.ctx.db.tx(() => {
      this.ctx.db.run('DELETE FROM licenses WHERE id = :id', { id: licenseId });
      recordLicenseDeactivated(this.ctx, licenseId, row.courseId);
    });
    this.library.unload(row.courseId);
    audit(this.ctx, 'deactivate', 'license', licenseId);
  }

  /* ---------------- purchase workflow (SRS 6.6) ---------------- */

  /**
   * A purchase (or re-binding) request: course, package and device identifier.
   * It contains no secret; it only tells the administrator what to issue.
   */
  async purchaseRequest(courseId: string, rebindLicenseId?: string | null): Promise<PurchaseRequest> {
    const pkg = this.library.packageFor(courseId);
    if (this.integrity && this.integrity.cracked) {
      // A cracked device shows only its HX- ID: the generator recognizes it and issues nothing but an unlock code.
      const hx = this.integrity.displayMachineId();
      const qr = await QRCode.toDataURL(hx, { errorCorrectionLevel: 'M', margin: 1, width: 320 });
      return { text: hx, qrDataUrl: qr, machineId: hx, courseId: pkg.courseId, courseTitle: pkg.courseTitle, packageId: pkg.id };
    }
    const text = buildPurchaseRequest(
      { courseId: pkg.courseId, packageId: pkg.id, machineId: this.ctx.machineId, courseTitle: pkg.courseTitle, rebindLicenseId: rebindLicenseId || null, at: nowIso() },
      this.deviceKeys()
    );
    // The QR code shown to the student holds only the device ID: the administrator issues the license from it.
    const qrDataUrl = await QRCode.toDataURL(this.ctx.machineId, { errorCorrectionLevel: 'M', margin: 1, width: 320 });
    audit(this.ctx, rebindLicenseId ? 'rebind_request' : 'purchase_request', 'license', rebindLicenseId || null, pkg.courseTitle);
    return { text, qrDataUrl, machineId: this.ctx.machineId, courseId: pkg.courseId, courseTitle: pkg.courseTitle, packageId: pkg.id };
  }

  /** Saves a purchase request as a text file for e-mail or USB transfer. */
  async savePurchaseRequest(courseId: string, rebindLicenseId?: string | null): Promise<string | null> {
    const req = await this.purchaseRequest(courseId, rebindLicenseId);
    const target = await this.ctx.dialogs.saveFile({ title: 'Save license request', defaultPath: 'license-request-' + this.ctx.machineId + '.txt', filters: [{ name: 'Text', extensions: ['txt'] }] });
    if (!target) return null;
    const lines = [
      this.ctx.machineId,
      '',
      '# Course license request (Self-Learning Support Program)',
      '# Course: ' + req.courseTitle,
      '# Course ID: ' + req.courseId,
      '# Package ID: ' + req.packageId,
      '# Machine ID: ' + req.machineId,
      rebindLicenseId ? '# Re-bind license: ' + rebindLicenseId : '',
      '# Request code: ' + req.text
    ].filter((l, i) => l !== '' || i === 1);
    fs.writeFileSync(target, lines.join('\r\n') + '\r\n', 'utf8');
    return target;
  }

  /**
   * QR image of a stored license token. A QR-only license is usable by itself
   * (still limited to its bound device, course version and expiry); an older
   * version 1 license also needs its license number.
   */
  async tokenQr(licenseId: string): Promise<string> {
    const row = this.ctx.db.get<LicenseRow>(SELECT + ' WHERE id = :id', { id: licenseId });
    if (!row) throw new UserError('License not found.');
    return QRCode.toDataURL(licenseQrSegments(row.token) as any, { errorCorrectionLevel: 'L', margin: 4, scale: 8 }); // eslint-disable-line @typescript-eslint/no-explicit-any
  }
}
