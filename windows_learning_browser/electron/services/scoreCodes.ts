/**
 * Learning score codes (shared/license.ts, SLSPS2 or SLSPS1) from the QR License Number
 * Generator. A code adds points to the signed-in student's learning score; it
 * is accepted only when its signature chains to a trusted publisher, it names
 * this device (and, when set, this student) and it was not used before.
 */
import * as QRCode from 'qrcode';
import { ScoreStatus } from '../../shared/browser';
import { nowIso, UserError } from '../util/common';
import { activity, audit, Ctx } from './context';
import { IntegrityService, UNLOCK_USER } from './integrity';
import { LibraryService } from './library';
import { parseScoreCode } from './pauCrypto';
import { ScoreEngine } from './scoreEngine';

export class ScoreCodeService {
  constructor(private ctx: Ctx, private library: LibraryService, private score: ScoreEngine, private integrity: IntegrityService) {}

  private student() {
    if (!this.ctx.student) throw new UserError('Please sign in first.');
    return this.ctx.student;
  }

  status(): ScoreStatus {
    const me = this.student();
    this.score.ensureStarted(me.id);
    const cracked = this.integrity.cracked;
    return { score: this.score.current(me.id), blocked: cracked || this.score.isBlocked(me.id), deviceId: this.integrity.displayMachineId(), username: me.username, cracked };
  }

  /** QR code of this device's ID, shown on the lock screen for the administrator to scan. */
  deviceQr(): Promise<string> {
    this.student();
    return QRCode.toDataURL(this.integrity.displayMachineId(), { errorCorrectionLevel: 'M', margin: 1, width: 240 });
  }

  redeem(text: unknown): ScoreStatus & { added: number; unlocked?: boolean; restored?: number } {
    const me = this.student();
    if (typeof text !== 'string' || !text.trim()) throw new UserError('Enter or scan the score code.');
    const keys = this.library.trustedKeys();
    if (keys.length === 0) throw new UserError('No trusted course publisher yet. Import a course package and confirm its publisher first.');
    const { payload, issuer } = parseScoreCode(text, keys);
    if (payload.b.toUpperCase() !== this.ctx.machineId.toUpperCase()) throw new UserError('This score code is for another device (' + payload.b + '). This device is ' + this.integrity.displayMachineId() + '.');
    if (payload.u === UNLOCK_USER) {
      // Unlock code from the license administrator for this (cracked) device:
      // restores the study history kept when the lock started, then adds its points.
      if (!this.integrity.cracked) throw new UserError('This unlock code is not needed: this device is not locked.');
      if (this.ctx.db.scalar('SELECT 1 FROM score_codes WHERE id = :id', { id: payload.id })) throw new UserError('This score code was already used.');
      const pts = Math.max(0, Math.round(payload.pts || 0));
      const result = this.ctx.db.tx(() => {
        this.ctx.db.run('INSERT INTO score_codes (id, student_id, points, issuer_fp, issuer_name, issued_at, redeemed_at) VALUES (:id, :s, :p, :fp, :n, :i, :now)', {
          id: payload.id,
          s: me.id,
          p: pts,
          fp: issuer.iss,
          n: issuer.name || '',
          i: payload.i,
          now: nowIso()
        });
        const restored = this.integrity.unlock(payload.id);
        const added = pts > 0 ? this.score.apply(me.id, 'adjust', pts, null, payload.id, 'Unlock code from ' + (issuer.name || 'license administrator') + ' (+' + pts + ')') : 0;
        return { restored, added };
      });
      return Object.assign(this.status(), { added: result.added, restored: result.restored, unlocked: true });
    }
    if (this.integrity.cracked) throw new UserError('This device is locked because Learning Explorer was modified. Only an unlock code from your teacher opens it (device ID ' + this.integrity.displayMachineId() + ').');
    if (payload.u && payload.u.toLowerCase() !== me.username.toLowerCase()) throw new UserError('This score code is for the student "' + payload.u + '".');
    if (this.ctx.db.scalar('SELECT 1 FROM score_codes WHERE id = :id', { id: payload.id })) throw new UserError('This score code was already used.');
    const added = this.ctx.db.tx(() => {
      this.ctx.db.run(
        'INSERT INTO score_codes (id, student_id, points, issuer_fp, issuer_name, issued_at, redeemed_at) VALUES (:id, :s, :p, :fp, :n, :i, :now)',
        { id: payload.id, s: me.id, p: payload.pts, fp: issuer.iss, n: issuer.name || '', i: payload.i, now: nowIso() }
      );
      return this.score.apply(me.id, 'adjust', payload.pts, null, payload.id, 'Score code from ' + (issuer.name || 'license administrator') + ' (+' + payload.pts + ')');
    });
    audit(this.ctx, 'redeem', 'score_code', payload.id, '+' + added);
    activity(this.ctx, 'score', 'Score code redeemed', '+' + added + ' points');
    return Object.assign(this.status(), { added });
  }
}
