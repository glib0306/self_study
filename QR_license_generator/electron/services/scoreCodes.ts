/**
 * Learning score codes (shared/license.ts, SLSPS2). A student whose learning
 * score fell to 0 or less cannot study until the administrator creates a score
 * code for the student's device ID; the code adds the chosen points once.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as QRCode from 'qrcode';
import { writeQrBmp } from './licenses';
import { SCORE_CODE_MAX_POINTS, SCORE_CODE_VERSION_COMPACT, ScoreCodePayload, scoreCodePrice, UNLOCK_POINTS_PER_CURRENCY_UNIT } from '../../shared/license';
import { nowIso, optionalText, UserError } from '../util/common';
import { audit, Ctx, currentUsername } from './context';
import { KeyService } from './keys';
import { issueScoreCode, newScoreCodeId, parseScoreCode, scoreCodeQrSegments } from './pauCrypto';
import { CRACKED_DEVICE_ID, normalizeDeviceId } from './students';

export interface ScoreCodeRecord {
  id: string;
  deviceId: string;
  username: string | null;
  points: number;
  note: string;
  price: number | null;
  currency: string;
  code: string;
  issuedBy: string;
  issuedAt: string;
}

/** User field of an unlock code (no username can contain "#"; Learning Explorer services/integrity.ts). */
export const UNLOCK_USER = '#unlock';
const USERNAME = /^[A-Za-z0-9._-]{3,32}$/;
const SELECT = 'SELECT id, device_id AS deviceId, username, points, note, price, currency, code, issued_by AS issuedBy, issued_at AS issuedAt FROM score_codes';

/** Numeric-mode QR with a wide quiet zone and large modules, so a webcam can read it off a screen. */
export function scoreQr(code: string): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return QRCode.toDataURL(scoreCodeQrSegments(code) as any, { errorCorrectionLevel: 'L', margin: 4, scale: 8 });
}

export class ScoreCodeService {
  constructor(private ctx: Ctx, private keys: KeyService) {}

  async create(input: unknown): Promise<ScoreCodeRecord & { qrDataUrl: string }> {
    const v = (input || {}) as Record<string, unknown>;
    const deviceId = normalizeDeviceId(String(v.deviceId || ''));
    if (!/^HW-[0-9A-F]{12}$/.test(deviceId)) throw new UserError('Enter the device ID shown in the student\'s Learning Explorer (HW- and 12 characters).');
    const points = Number(v.points);
    if (!isFinite(points) || Math.round(points) !== points || points < 1 || points > SCORE_CODE_MAX_POINTS) throw new UserError('Points must be a whole number from 1 to ' + SCORE_CODE_MAX_POINTS + '.');
    const rawUser = typeof v.username === 'string' ? v.username.trim() : '';
    if (rawUser && !USERNAME.test(rawUser)) throw new UserError('The student username may contain letters, digits, dot, dash and underscore (3-32).');
    const note = optionalText(v.note, 'Note', 200).trim();
    // The price follows from the points (500 points = 1 USD), not typed in.
    const price = scoreCodePrice(points);
    const currency = optionalText(v.currency, 'Currency', 8).trim().toUpperCase();
    const signer = this.keys.statusSigner();
    const payload: ScoreCodePayload = { v: SCORE_CODE_VERSION_COMPACT, id: newScoreCodeId(), b: deviceId, u: rawUser || null, pts: points, i: nowIso() };
    const code = issueScoreCode(payload, signer.key, signer.certificate);
    // Self-check with the browsers' rules before the code is stored.
    parseScoreCode(code, [this.keys.publisher()]);
    const rec: ScoreCodeRecord = { id: payload.id, deviceId, username: payload.u, points, note, price, currency, code, issuedBy: currentUsername(this.ctx), issuedAt: payload.i };
    this.ctx.db.run(
      'INSERT INTO score_codes (id, device_id, username, points, note, price, currency, code, issued_by, issued_at) VALUES (:id, :d, :u, :p, :n, :pr, :cur, :c, :by, :at)',
      { id: rec.id, d: deviceId, u: rec.username, p: points, n: note, pr: price, cur: currency, c: code, by: rec.issuedBy, at: rec.issuedAt }
    );
    audit(this.ctx, 'create', 'score_code', rec.id, deviceId + (rec.username ? ' / ' + rec.username : '') + ' +' + points);
    return Object.assign(rec, { qrDataUrl: await scoreQr(code) });
  }

  /**
   * Unlock code for a cracked device (shown as HX-...): a score code for its
   * HW- ID with the reserved user "#unlock". Learning Explorer accepts it only
   * while it is locked: it restores the study history reset by the lock, adds
   * the points and lifts the lock. Priced at 100 points = 1 unit of currency.
   */
  async createUnlock(input: unknown): Promise<ScoreCodeRecord & { qrDataUrl: string }> {
    const v = (input || {}) as Record<string, unknown>;
    const raw = String(v.deviceId || '').trim().toUpperCase();
    if (!CRACKED_DEVICE_ID.test(raw) && !/^HW-[0-9A-F]{12}$/.test(raw)) throw new UserError('Enter the device ID shown on the locked Learning Explorer (HX- and 12 characters).');
    const hw = 'HW-' + raw.slice(3);
    const shown = 'HX-' + raw.slice(3);
    const points = Number(v.points);
    if (!isFinite(points) || Math.round(points) !== points || points < 1 || points > SCORE_CODE_MAX_POINTS) throw new UserError('Points must be a whole number from 1 to ' + SCORE_CODE_MAX_POINTS + '.');
    const price = scoreCodePrice(points, UNLOCK_POINTS_PER_CURRENCY_UNIT);
    const currency = optionalText(v.currency, 'Currency', 8).trim().toUpperCase();
    const note = optionalText(v.note, 'Note', 200).trim() || 'Unlock code';
    const signer = this.keys.statusSigner();
    const payload: ScoreCodePayload = { v: SCORE_CODE_VERSION_COMPACT, id: newScoreCodeId(), b: hw, u: UNLOCK_USER, pts: points, i: nowIso() };
    const code = issueScoreCode(payload, signer.key, signer.certificate);
    parseScoreCode(code, [this.keys.publisher()]);
    const rec: ScoreCodeRecord = { id: payload.id, deviceId: shown, username: UNLOCK_USER, points, note, price, currency, code, issuedBy: currentUsername(this.ctx), issuedAt: payload.i };
    this.ctx.db.run(
      'INSERT INTO score_codes (id, device_id, username, points, note, price, currency, code, issued_by, issued_at) VALUES (:id, :d, :u, :p, :n, :pr, :cur, :c, :by, :at)',
      { id: rec.id, d: shown, u: UNLOCK_USER, p: points, n: note, pr: price, cur: currency, c: code, by: rec.issuedBy, at: rec.issuedAt }
    );
    audit(this.ctx, 'create', 'unlock_code', rec.id, shown + ' +' + points);
    return Object.assign(rec, { qrDataUrl: await scoreQr(code) });
  }

  list(limit = 200): ScoreCodeRecord[] {
    return this.ctx.db.all<ScoreCodeRecord>(SELECT + ' ORDER BY issued_at DESC LIMIT :n', { n: Math.max(1, Math.min(2000, Math.floor(limit))) });
  }

  /** Saves the score code QR as a BMP (or PNG) image. */
  async saveQrImage(id: string): Promise<string | null> {
    const r = this.ctx.db.get<ScoreCodeRecord>(SELECT + ' WHERE id = :id', { id });
    if (!r) throw new UserError('Score code not found.');
    const target = await this.ctx.dialogs.saveFile({
      title: 'Save QR code',
      defaultPath: 'score_' + r.deviceId + '_' + r.points + '.bmp',
      filters: [{ name: 'BMP image', extensions: ['bmp'] }, { name: 'PNG image', extensions: ['png'] }]
    });
    if (!target) return null;
    const segments = scoreCodeQrSegments(r.code) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (path.extname(target).toLowerCase() === '.png') fs.writeFileSync(target, await QRCode.toBuffer(segments, { errorCorrectionLevel: 'L', margin: 4, scale: 8 }));
    else writeQrBmp(target, segments);
    audit(this.ctx, 'Save QR image', 'score_code', id, path.basename(target));
    return target;
  }

  async qr(id: string): Promise<string> {
    const r = this.ctx.db.get<ScoreCodeRecord>(SELECT + ' WHERE id = :id', { id });
    if (!r) throw new UserError('Score code not found.');
    return scoreQr(r.code);
  }
}
