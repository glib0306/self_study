/**
 * QR license numbers (SRS 6.5, 6.6, 8): generation bound to course, package and
 * machine identifier, management (search, validate, bind, activate, extend,
 * revoke) and sales records.
 *
 * Licenses are QR-only (shared/license.ts): scanning the QR code alone
 * activates the course. The license number stays the reference for records,
 * search and support.
 *
 * - Floating licenses are payload version 2.
 * - Machine-bound licenses are bound from the student's signed purchase
 *   request (SLSP-REQ2) and issued as payload version 3: the content key is
 *   encrypted to that Learning Explorer installation's device key, so the QR
 *   code works only there. A bare machine identifier is not accepted, because
 *   anyone can claim any identifier.
 *
 * Older version 1 tokens (which need the license number) keep working. They
 * are reissued in the current format the next time the license is re-bound,
 * or when its validity changes and its device key is known.
 */
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as QRCode from 'qrcode';
import * as XLSX from 'xlsx';
import { License, LicenseStatus, LicenseType } from '../../shared/domain';
import { LICENSE_FORMAT_VERSION_DEVICE_KEY, LicensePayload, licenseNeedsNumber, MACHINE_ID_PATTERN, normalizeLicenseNumber } from '../../shared/license';
import {
  fromBase64url,
  newId,
  nowIso,
  optionalText,
  requireId,
  requireNumber,
  requireObject,
  requireOneOf,
  requireText,
  safeFileName,
  UserError
} from '../util/common';
import { audit, Ctx } from './context';
import { KeyStore } from './keyStore';
import { deviceKeyFingerprint, issueLicenseToken, parseLicenseToken, readPurchaseRequest, unwrapLicenseKey } from './pauCrypto';

type LicenseRow = License & { qrPayload: string; keyId: string; deviceKey: string | null };

const COLUMNS =
  'l.id, l.license_number AS licenseNumber, l.course_id AS courseId, c.title AS courseTitle, l.package_id AS packageId, p.version_label AS packageVersion, ' +
  'l.license_type AS licenseType, l.bind_id AS bindId, l.status, l.valid_until AS validUntil, l.buyer_name AS buyerName, l.buyer_contact AS buyerContact, ' +
  'l.price, l.currency, l.notes, l.qr_payload AS qrPayload, l.created_at AS createdAt, l.updated_at AS updatedAt, l.activated_at AS activatedAt, ' +
  'l.revoked_at AS revokedAt, p.key_id AS keyId, l.device_key AS deviceKey';

/** A verified purchase request: the machine to bind to and its device encryption key (base64). */
interface BindRequest {
  machineId: string;
  deviceKey: string;
}

/** Reads a signed purchase request (SLSP-REQ2) for a package; bare machine identifiers and older requests are refused. */
function bindRequest(text: unknown, packageId: string, label = 'The purchase request'): BindRequest {
  const v = readPurchaseRequest(typeof text === 'string' ? text : '');
  if (v.body.p !== packageId) throw new UserError(label + ' (machine ' + v.body.m + ') is for another course package ("' + v.body.t + '"). Use a license for that package.');
  return { machineId: v.body.m.toUpperCase(), deviceKey: v.encKey.toString('base64') };
}
const FROM = ' FROM licenses l JOIN courses c ON c.id = l.course_id JOIN packages p ON p.id = l.package_id';

export interface LicenseFilter {
  courseId?: string | null;
  packageId?: string | null;
  status?: LicenseStatus | null;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface LicenseStats {
  total: number;
  activated: number;
  inactive: number;
  unbound: number;
  revoked: number;
  revenue: number;
}

export interface GenerateOptions {
  packageId: string;
  licenseType: LicenseType;
  quantity: number;
  prefix: string;
  validityDays: number;
  /** Signed purchase requests (SLSP-REQ2...), one per machine-bound license; empty to bind later. */
  requests: string[];
  buyerName: string;
  buyerContact: string;
  price: number;
  currency: string;
  notes: string;
}

export interface ValidationResult {
  valid: boolean;
  checks: Array<{ label: string; ok: boolean; detail: string }>;
  license: License | null;
}

function strip(row: LicenseRow): License {
  const copy = Object.assign({}, row) as Partial<LicenseRow>;
  delete copy.qrPayload;
  delete copy.keyId;
  delete copy.deviceKey;
  return copy as License;
}

function licenseNumber(prefix: string): string {
  const hex = randomBytes(8).toString('hex').toUpperCase();
  return prefix + '-' + hex.slice(0, 4) + '-' + hex.slice(4, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16);
}

/** Reads the payload of a stored (trusted) token without verifying it again. */
function storedPayload(token: string): LicensePayload | null {
  try {
    return JSON.parse(fromBase64url(token.split('.')[1]).toString('utf8')) as LicensePayload;
  } catch (e) {
    return null;
  }
}

/** True when the stored QR token is an older version 1 token that needs the license number. */
export function storedTokenNeedsNumber(token: string): boolean {
  const p = storedPayload(token);
  return !!p && licenseNeedsNumber(p);
}

function requireMachineId(value: unknown): string {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!MACHINE_ID_PATTERN.test(v)) throw new UserError('Invalid machine identifier "' + v + '" (4-64 letters, digits or dashes).');
  return v.toUpperCase();
}

export class LicenseService {
  constructor(private ctx: Ctx, private keys: KeyStore, private qrLevel: () => 'L' | 'M' | 'Q' | 'H') {}

  private row(id: unknown): LicenseRow {
    const r = this.ctx.db.get<LicenseRow>('SELECT ' + COLUMNS + FROM + ' WHERE l.id = :id', { id: requireId(id) });
    if (!r) throw new UserError('License not found.');
    return r;
  }

  get(id: unknown): License {
    return strip(this.row(id));
  }

  private cekFor(packageId: string): { cek: Buffer; keyId: string; courseId: string } {
    const r = this.ctx.db.get<{ protectedKey: string; keyId: string; courseId: string }>(
      'SELECT protected_key AS protectedKey, key_id AS keyId, course_id AS courseId FROM course_keys WHERE package_id = :p',
      { p: packageId }
    );
    if (!r) throw new UserError('The content key of this package is not available. Rebuild the package on this computer.');
    return { cek: this.keys.unprotectKey(r.protectedKey), keyId: r.keyId, courseId: r.courseId };
  }

  private token(row: { id: string; licenseNumber: string; packageId: string; licenseType: LicenseType; bindId: string | null; validUntil: string | null; deviceKey: string | null }): string {
    // A bound machine-bound license is encrypted to the device key from the purchase request (version 3).
    if (row.licenseType === 'machine_bound' && row.bindId && !row.deviceKey)
      throw new UserError(
        'License ' + row.licenseNumber + ' was bound to ' + row.bindId + ' before device keys existed. Bind it again with a purchase request (SLSP-REQ2) from that machine; then its QR code is reissued.'
      );
    const key = this.cekFor(row.packageId);
    return issueLicenseToken(
      {
        licenseId: row.id,
        licenseNumber: row.licenseNumber,
        courseId: key.courseId,
        packageId: row.packageId,
        keyId: key.keyId,
        machineBound: row.licenseType === 'machine_bound',
        bindId: row.bindId,
        validUntil: row.validUntil,
        issuedAt: nowIso(),
        // QR-only: the student only scans the QR code.
        qrOnly: true,
        deviceKey: row.licenseType === 'machine_bound' && row.bindId && row.deviceKey ? Buffer.from(row.deviceKey, 'base64') : null
      },
      key.cek,
      this.keys.publisher().privateKey
    );
  }

  generate(raw: unknown): License[] {
    const o = requireObject(raw, 'license options');
    const options: GenerateOptions = {
      packageId: requireId(o.packageId, 'package'),
      licenseType: requireOneOf<LicenseType>(o.licenseType, ['machine_bound', 'floating'], 'license type'),
      quantity: Math.floor(requireNumber(o.quantity, 'Quantity', 1, 1000)),
      prefix: requireText(o.prefix, 'License prefix', 1, 6).toUpperCase(),
      validityDays: Math.floor(requireNumber(o.validityDays, 'Validity period', 0, 36500)),
      requests: Array.isArray(o.requests) ? o.requests.filter((b) => typeof b === 'string' && b.trim() !== '').map((b) => String(b).trim()) : [],
      buyerName: optionalText(o.buyerName, 'Buyer', 100).trim(),
      buyerContact: optionalText(o.buyerContact, 'Contact', 100).trim(),
      price: requireNumber(o.price == null ? 0 : o.price, 'Price', 0, 1e9),
      currency: requireText(o.currency || 'USD', 'Currency', 3, 3).toUpperCase(),
      notes: optionalText(o.notes, 'Notes', 500)
    };
    if (!/^[A-Z0-9]+$/.test(options.prefix)) throw new UserError('License prefix may contain only A-Z and 0-9.');
    const pkg = this.ctx.db.get<{ courseId: string }>('SELECT course_id AS courseId FROM packages WHERE id = :id', { id: options.packageId });
    if (!pkg) throw new UserError('Select a built package first.');
    if (options.licenseType === 'floating' && options.requests.length > 0) throw new UserError('Floating licenses are not bound to a machine.');
    if (options.requests.length > 0 && options.requests.length !== options.quantity)
      throw new UserError('Enter one purchase request per license (' + options.quantity + ' needed, ' + options.requests.length + ' given).');
    const binds = options.requests.map((text, i) => bindRequest(text, options.packageId, 'Purchase request ' + (i + 1)));
    if (new Set(binds.map((b) => b.machineId)).size !== binds.length) throw new UserError('Two purchase requests come from the same machine.');
    const validUntil = options.validityDays > 0 ? new Date(Date.now() + options.validityDays * 86400000).toISOString() : null;
    const ids: string[] = [];
    this.ctx.db.tx(() => {
      for (let i = 0; i < options.quantity; i += 1) {
        const id = newId();
        let number = licenseNumber(options.prefix);
        while (this.ctx.db.scalar('SELECT 1 FROM licenses WHERE license_number = :n', { n: number })) number = licenseNumber(options.prefix);
        const bindId = binds[i] ? binds[i].machineId : null;
        const deviceKey = binds[i] ? binds[i].deviceKey : null;
        const status: LicenseStatus = options.licenseType === 'floating' ? 'inactive' : bindId ? 'inactive' : 'unbound';
        const now = nowIso();
        const payload = this.token({ id, licenseNumber: number, packageId: options.packageId, licenseType: options.licenseType, bindId, validUntil, deviceKey });
        this.ctx.db.run(
          'INSERT INTO licenses (id, license_number, course_id, package_id, license_type, bind_id, device_key, status, valid_until, buyer_name, buyer_contact, price, currency, notes, qr_payload, created_at, updated_at) ' +
            'VALUES (:id, :n, :c, :p, :t, :b, :dk, :s, :v, :bn, :bc, :price, :cur, :notes, :qr, :now, :now)',
          {
            id,
            n: number,
            c: pkg.courseId,
            p: options.packageId,
            t: options.licenseType,
            b: bindId,
            dk: deviceKey,
            s: status,
            v: validUntil,
            bn: options.buyerName,
            bc: options.buyerContact,
            price: options.price,
            cur: options.currency,
            notes: options.notes,
            qr: payload,
            now
          }
        );
        ids.push(id);
      }
    });
    audit(this.ctx, 'generate', 'license', options.packageId, options.quantity + ' license(s), ' + options.licenseType);
    return ids.map((id) => this.get(id));
  }

  list(filter: unknown): { items: License[]; total: number } {
    const f = (filter || {}) as LicenseFilter;
    const where: string[] = [];
    const params: Record<string, string> = {};
    if (f.courseId) {
      where.push('l.course_id = :c');
      params.c = requireId(f.courseId);
    }
    if (f.packageId) {
      where.push('l.package_id = :p');
      params.p = requireId(f.packageId);
    }
    if (f.status) {
      where.push('l.status = :s');
      params.s = requireOneOf(f.status, ['unbound', 'inactive', 'activated', 'revoked'], 'status');
    }
    if (f.search && typeof f.search === 'string' && f.search.trim()) {
      where.push("(l.license_number LIKE :q ESCAPE '\\' OR l.bind_id LIKE :q ESCAPE '\\' OR l.buyer_name LIKE :q ESCAPE '\\')");
      params.q = '%' + f.search.trim().slice(0, 64).replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    }
    const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const total = Number(this.ctx.db.scalar('SELECT COUNT(*)' + FROM + w, params) || 0);
    const pageSize = Math.min(500, Math.max(1, Math.floor(f.pageSize || 20)));
    const page = Math.max(1, Math.floor(f.page || 1));
    const items = this.ctx.db
      .all<LicenseRow>('SELECT ' + COLUMNS + FROM + w + ' ORDER BY l.created_at DESC, l.license_number LIMIT ' + pageSize + ' OFFSET ' + (page - 1) * pageSize, params)
      .map(strip);
    return { items, total };
  }

  stats(courseId?: unknown): LicenseStats {
    const params = courseId ? { c: requireId(courseId) } : undefined;
    const w = courseId ? ' WHERE course_id = :c' : '';
    const result: LicenseStats = { total: 0, activated: 0, inactive: 0, unbound: 0, revoked: 0, revenue: 0 };
    this.ctx.db.all<{ status: LicenseStatus; n: number; revenue: number }>('SELECT status, COUNT(*) AS n, SUM(price) AS revenue FROM licenses' + w + ' GROUP BY status', params).forEach((r) => {
      result[r.status] = r.n;
      result.total += r.n;
      if (r.status !== 'revoked') result.revenue += r.revenue || 0;
    });
    return result;
  }

  /** QR code of a license; needsNumber is true only for older version 1 tokens. */
  async qr(id: unknown): Promise<{ text: string; dataUrl: string; licenseNumber: string; needsNumber: boolean }> {
    const r = this.row(id);
    const dataUrl = await QRCode.toDataURL(r.qrPayload, { errorCorrectionLevel: this.qrLevel(), margin: 1, width: 360 });
    return { text: r.qrPayload, dataUrl, licenseNumber: r.licenseNumber, needsNumber: storedTokenNeedsNumber(r.qrPayload) };
  }

  async saveQrImage(id: unknown): Promise<string | null> {
    const r = this.row(id);
    const target = await this.ctx.dialogs.saveFile({
      title: 'Save QR code',
      defaultPath: safeFileName(r.licenseNumber) + '.png',
      filters: [{ name: 'PNG image', extensions: ['png'] }]
    });
    if (!target) return null;
    await QRCode.toFile(target, r.qrPayload, { errorCorrectionLevel: this.qrLevel(), margin: 2, width: 600 });
    return target;
  }

  private regenerate(id: string, patch: { bind?: BindRequest; validUntil?: string | null; status?: LicenseStatus }): License {
    const r = this.row(id);
    const next = {
      id: r.id,
      licenseNumber: r.licenseNumber,
      packageId: r.packageId,
      licenseType: r.licenseType,
      bindId: patch.bind ? patch.bind.machineId : r.bindId,
      deviceKey: patch.bind ? patch.bind.deviceKey : r.deviceKey,
      validUntil: patch.validUntil !== undefined ? patch.validUntil : r.validUntil
    };
    this.ctx.db.run('UPDATE licenses SET bind_id = :b, device_key = :dk, valid_until = :v, status = :s, qr_payload = :qr, updated_at = :now WHERE id = :id', {
      b: next.bindId,
      dk: next.deviceKey,
      v: next.validUntil,
      s: patch.status || r.status,
      qr: this.token(next),
      now: nowIso(),
      id: r.id
    });
    return this.get(r.id);
  }

  /** Binds (or re-binds) a machine-bound license to the machine that made a signed purchase request. */
  bind(id: unknown, request: unknown): License {
    const r = this.row(id);
    if (r.status === 'revoked') throw new UserError('A revoked license cannot be bound.');
    if (r.licenseType !== 'machine_bound') throw new UserError('Floating licenses are not bound to a machine.');
    const req = bindRequest(request, r.packageId);
    const license = this.regenerate(r.id, { bind: req, status: 'inactive' });
    audit(this.ctx, r.bindId ? 'rebind' : 'bind', 'license', r.id, req.machineId);
    return license;
  }

  activate(id: unknown): License {
    const r = this.row(id);
    if (r.status === 'revoked') throw new UserError('A revoked license cannot be activated.');
    if (r.licenseType === 'machine_bound' && !r.bindId) throw new UserError('Bind the license to a machine before activating it.');
    this.ctx.db.run("UPDATE licenses SET status = 'activated', activated_at = :now, updated_at = :now WHERE id = :id", { now: nowIso(), id: r.id });
    audit(this.ctx, 'activate', 'license', r.id);
    return this.get(r.id);
  }

  extend(id: unknown, validUntil: unknown): License {
    const r = this.row(id);
    if (r.status === 'revoked') throw new UserError('A revoked license cannot be extended.');
    let until: string | null = null;
    if (validUntil != null && validUntil !== '') {
      const d = new Date(String(validUntil));
      if (isNaN(d.getTime()) || d.getTime() < Date.now()) throw new UserError('Choose a future date, or leave empty for a permanent license.');
      until = d.toISOString();
    }
    const license = this.regenerate(r.id, { validUntil: until });
    audit(this.ctx, 'extend', 'license', r.id, until || 'permanent');
    return license;
  }

  updateSale(id: unknown, raw: unknown): License {
    const r = this.row(id);
    const o = requireObject(raw, 'sale');
    this.ctx.db.run('UPDATE licenses SET buyer_name = :bn, buyer_contact = :bc, price = :p, currency = :c, notes = :n, updated_at = :now WHERE id = :id', {
      bn: optionalText(o.buyerName, 'Buyer', 100).trim(),
      bc: optionalText(o.buyerContact, 'Contact', 100).trim(),
      p: requireNumber(o.price, 'Price', 0, 1e9),
      c: requireText(o.currency || 'USD', 'Currency', 3, 3).toUpperCase(),
      n: optionalText(o.notes, 'Notes', 500),
      now: nowIso(),
      id: r.id
    });
    return this.get(r.id);
  }

  revoke(id: unknown): License {
    const r = this.row(id);
    this.ctx.db.run("UPDATE licenses SET status = 'revoked', revoked_at = :now, updated_at = :now WHERE id = :id", { now: nowIso(), id: r.id });
    audit(this.ctx, 'revoke', 'license', r.id, r.licenseNumber);
    return this.get(r.id);
  }

  remove(id: unknown): void {
    const r = this.row(id);
    this.ctx.db.run('DELETE FROM licenses WHERE id = :id', { id: r.id });
    audit(this.ctx, 'delete', 'license', r.id, r.licenseNumber);
  }

  /**
   * Validates a QR token the way a Learning Browser does. QR-only (version 2)
   * tokens unlock the content key without a number; for older version 1 tokens
   * the license number is optional here and checked when given.
   */
  validate(qrText: unknown, number: unknown, machineId: unknown): ValidationResult {
    const checks: ValidationResult['checks'] = [];
    const add = (label: string, ok: boolean, detail: string) => checks.push({ label, ok, detail });
    let license: License | null = null;
    try {
      const text = requireText(qrText, 'QR content', 10, 4000);
      const payload = parseLicenseToken(text, this.keys.publisher().publicKeyDer);
      add('Signature', true, 'Signed by this publisher');
      const r = this.ctx.db.get<LicenseRow>('SELECT ' + COLUMNS + FROM + ' WHERE l.id = :id', { id: payload.lid });
      license = r ? strip(r) : null;
      add('License record', !!r, r ? r.licenseNumber : 'Not found in this database');
      if (r) {
        add('Status', r.status !== 'revoked', r.status);
        add('Current QR', r.qrPayload === text, r.qrPayload === text ? 'Latest issued token' : 'Superseded by a newer token (rebind/extend)');
      }
      add('Validity', !payload.e || new Date(payload.e).getTime() > Date.now(), payload.e ? 'Until ' + payload.e.slice(0, 10) : 'Permanent');
      if (machineId && String(machineId).trim()) {
        const m = requireMachineId(machineId);
        add('Machine binding', payload.t === 'f' || payload.b === m, payload.t === 'f' ? 'Floating license' : 'Bound to ' + (payload.b || 'no machine'));
      } else {
        add('Machine binding', payload.t === 'f' || !!payload.b, payload.t === 'f' ? 'Floating license' : payload.b ? 'Bound to ' + payload.b : 'Not bound yet');
      }
      const given = number && String(number).trim() ? String(number) : '';
      if (payload.v === LICENSE_FORMAT_VERSION_DEVICE_KEY) {
        // Only the installation that sent the purchase request holds the private key; check the token names its key.
        const stored = r && r.deviceKey ? deviceKeyFingerprint(Buffer.from(r.deviceKey, 'base64')) : null;
        add(
          'Encrypted to the device key',
          !!payload.x && !!payload.d && (!r || stored === payload.d),
          r ? (stored === payload.d ? 'Only the Learning Explorer installation that sent the purchase request can unlock it' : 'Does not match the device key of this license') : 'Device key ' + payload.d
        );
        if (given && r) {
          const same = normalizeLicenseNumber(given) === normalizeLicenseNumber(r.licenseNumber);
          add('License number (reference)', same, same ? 'Matches the license record' : 'Does not match this license (' + r.licenseNumber + ')');
        }
      } else if (!licenseNeedsNumber(payload)) {
        try {
          const cek = unwrapLicenseKey(payload);
          add('QR code unlocks content key', cek.length === 32, 'QR-only license: no license number needed');
        } catch (e) {
          add('QR code unlocks content key', false, 'The content key cannot be recovered');
        }
        if (given && r) {
          const same = normalizeLicenseNumber(given) === normalizeLicenseNumber(r.licenseNumber);
          add('License number (reference)', same, same ? 'Matches the license record' : 'Does not match this license (' + r.licenseNumber + ')');
        }
      } else if (given) {
        try {
          const cek = unwrapLicenseKey(payload, given);
          add('License number unlocks content key', cek.length === 32, 'OK (older license that needs the number)');
        } catch (e) {
          add('License number unlocks content key', false, 'Wrong license number');
        }
      } else {
        add('License format', true, 'Older license: the student also types the license number. Bind it again with a purchase request to reissue it as QR-only.');
      }
    } catch (e) {
      add('QR content', false, e instanceof Error ? e.message : String(e));
    }
    return { valid: checks.every((c) => c.ok), checks, license };
  }

  /**
   * Reads purchase request codes (SLSP-REQ2...) from request files saved by
   * Learning Explorers, or from a text/CSV list of codes. Several files can be
   * chosen at once. The codes are verified when the licenses are generated.
   */
  async importRequests(): Promise<string[] | null> {
    const files = await this.ctx.dialogs.openFiles({ title: 'Import purchase requests', filters: [{ name: 'Request files, text or CSV', extensions: ['txt', 'csv'] }], multiple: true });
    if (files.length === 0) return null;
    const codes: string[] = [];
    let bareIds = 0;
    for (const file of files.slice(0, 1000)) {
      if (fs.statSync(file).size > 5 * 1024 * 1024) throw new UserError('The file is too large.');
      const text = fs.readFileSync(file, 'utf8');
      (text.match(/SLSP-REQ2\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g) || []).forEach((c) => codes.indexOf(c) < 0 && codes.push(c));
      bareIds += text.split(/[\r\n,;\t]+/).filter((s) => MACHINE_ID_PATTERN.test(s.trim().replace(/^"|"$/g, '')) && /^HW-/i.test(s.trim())).length;
    }
    if (codes.length === 0)
      throw new UserError(
        bareIds > 0
          ? 'The file lists machine identifiers only. A machine identifier alone is not enough for a machine-bound license: ask each student for the purchase request (request file or SLSP-REQ2 code) from Learning Explorer > License (QR).'
          : 'No purchase request codes (SLSP-REQ2...) were found in the file.'
      );
    return codes.slice(0, 1000);
  }

  async exportList(filter: unknown): Promise<string | null> {
    const all = this.list(Object.assign({}, filter as object, { page: 1, pageSize: 500 }));
    const rows: License[] = all.items.slice();
    for (let page = 2; rows.length < all.total; page += 1) rows.push(...this.list(Object.assign({}, filter as object, { page, pageSize: 500 })).items);
    const target = await this.ctx.dialogs.saveFile({
      title: 'Export licenses',
      defaultPath: 'licenses-' + new Date().toISOString().slice(0, 10) + '.xlsx',
      filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }]
    });
    if (!target) return null;
    const sheet = XLSX.utils.json_to_sheet(
      rows.map((l) => ({
        'License Number': l.licenseNumber,
        Course: l.courseTitle,
        Package: 'v' + l.packageVersion,
        Type: l.licenseType === 'machine_bound' ? 'Machine-bound' : 'Floating',
        'Bind ID (Machine)': l.bindId || '',
        Status: l.status,
        'Valid Until': l.validUntil ? l.validUntil.slice(0, 10) : 'Permanent',
        Buyer: l.buyerName,
        Contact: l.buyerContact,
        Price: l.price,
        Currency: l.currency,
        'Created At': l.createdAt.replace('T', ' ').slice(0, 16)
      }))
    );
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Licenses');
    XLSX.writeFile(book, target);
    audit(this.ctx, 'export', 'licenses', null, rows.length + ' rows');
    return target;
  }

  /** Sales history grouped by month and course (SRS 8.5). */
  sales(): { byMonth: Array<{ month: string; count: number; revenue: number }>; byCourse: Array<{ courseTitle: string; count: number; revenue: number }> } {
    const byMonth = this.ctx.db.all<{ month: string; count: number; revenue: number }>(
      "SELECT substr(created_at, 1, 7) AS month, COUNT(*) AS count, COALESCE(SUM(CASE WHEN status <> 'revoked' THEN price ELSE 0 END), 0) AS revenue FROM licenses GROUP BY month ORDER BY month"
    );
    const byCourse = this.ctx.db.all<{ courseTitle: string; count: number; revenue: number }>(
      "SELECT c.title AS courseTitle, COUNT(*) AS count, COALESCE(SUM(CASE WHEN l.status <> 'revoked' THEN l.price ELSE 0 END), 0) AS revenue FROM licenses l JOIN courses c ON c.id = l.course_id GROUP BY c.id ORDER BY count DESC"
    );
    return { byMonth, byCourse };
  }
}
