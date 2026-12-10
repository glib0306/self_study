/**
 * Detection of a cracked (modified) Learning Explorer.
 *
 * Every license this device activates is kept as proof (license_proof, the
 * signed token, never deleted). Studying a course leaves progress, practice
 * answers and exam attempts; a course with such activity but no signed
 * license on record was opened without a real license QR code: the license
 * check was bypassed. A stored license whose columns differ from its signed
 * token means the database was edited. Courses that already had activity
 * when this check was introduced (integrity_baseline) are not judged.
 *
 * When detected (user decision 2026-12-10):
 *  - the study history of every student on the device is reset (progress,
 *    notes, bookmarks, practice, exams, learning score; accounts stay),
 *  - learning is locked, and the device shows its ID as HX-... instead of
 *    HW-..., so the QR License Number Generator recognizes the device and
 *    refuses course and score codes for it,
 *  - the results file for the teacher reports the cracked state.
 * Only an unlock code from the generator (a score code for this device with
 * the reserved user "#unlock") lifts the lock. The reset history is kept as a
 * hidden copy (setting deviceIntegrityBackup); the unlock code restores it and
 * adds its points (user decision 2026-12-10: unlock codes are sold at 100
 * points per 1 USD).
 *
 * The state is kept in the database and in a file beside it, so restoring an
 * older database does not clear it. This deters casual cracking; a modified
 * program can also skip these checks.
 */
import * as fs from 'fs';
import * as path from 'path';
import { nowIso, parseJson } from '../util/common';
import { activity, audit, Ctx } from './context';
import { LibraryService } from './library';
import { parseAnyLicenseToken } from './pauCrypto';

/** User field of an unlock code: no username can contain "#". */
export const UNLOCK_USER = '#unlock';
const SETTING = 'deviceIntegrity';
const LOCK_FILE = 'device-lock.json';
const BACKUP = 'deviceIntegrityBackup';
/** Study tables reset on a crack, in the order they are restored. */
const STUDY_TABLES = ['course_state', 'section_progress', 'notes', 'bookmarks', 'practice_attempts', 'exam_attempts', 'score_events'];
type Row = Record<string, string | number | null>;

export interface IntegrityState {
  cracked: boolean;
  detectedAt: string | null;
  reasons: string[];
}

/** HX-... (cracked) form of an HW-... device ID. */
export function crackedMachineId(machineId: string): string {
  return machineId.replace(/^HW-/i, 'HX-');
}

export class IntegrityService {
  constructor(private ctx: Ctx, private library: LibraryService) {}

  private lockFile(): string {
    return path.join(this.ctx.userDataDir, LOCK_FILE);
  }

  state(): IntegrityState {
    const s = parseJson<IntegrityState | null>(String(this.ctx.db.scalar('SELECT value FROM settings WHERE key = :k', { k: SETTING }) || ''), null);
    if (s && s.cracked) return s;
    // The database may have been replaced by an older copy: the file beside it still knows.
    const f = parseJson<IntegrityState | null>(fs.existsSync(this.lockFile()) ? fs.readFileSync(this.lockFile(), 'utf8') : '', null);
    if (f && f.cracked) {
      this.save(f);
      return f;
    }
    return { cracked: false, detectedAt: null, reasons: [] };
  }

  get cracked(): boolean {
    return this.state().cracked;
  }

  /** The device ID to show and report: HX-... once the device is known to be cracked. */
  displayMachineId(): string {
    return this.cracked ? crackedMachineId(this.ctx.machineId) : this.ctx.machineId;
  }

  private save(s: IntegrityState): void {
    this.ctx.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { k: SETTING, v: JSON.stringify(s) });
  }

  /** Remembers the signed license that unlocked a course (called when a license is activated). */
  recordProof(courseId: string, licenseId: string, token: string, rootFingerprint: string): void {
    this.ctx.db.run('INSERT OR REPLACE INTO license_proof (license_id, course_id, token, root_fp, recorded_at) VALUES (:l, :c, :t, :r, :now)', {
      l: licenseId,
      c: courseId,
      t: token,
      r: rootFingerprint,
      now: nowIso()
    });
  }

  /** Reasons this device looks cracked (empty when nothing is wrong). */
  findEvidence(tamperedLicenses: string[]): string[] {
    const reasons: string[] = [];
    const studied = this.ctx.db.all<{ c: string }>(
      "SELECT course_id AS c FROM section_progress WHERE status <> 'not_started' UNION SELECT course_id FROM practice_attempts UNION SELECT course_id FROM exam_attempts"
    );
    const trusted = this.library.trustedKeys();
    const trustedFps = new Set(trusted.map((k) => k.fingerprint));
    for (const { c } of studied) {
      if (this.ctx.db.scalar('SELECT 1 FROM integrity_baseline WHERE course_id = :c', { c })) continue;
      const proofs = this.ctx.db.all<{ token: string; root: string }>('SELECT token, root_fp AS root FROM license_proof WHERE course_id = :c', { c });
      const title = (this.library.findPackage(c) || { courseTitle: c }).courseTitle;
      if (!proofs.length) {
        reasons.push('Course "' + title + '" was studied without an activated license.');
        continue;
      }
      // A proof whose signer is still trusted must verify; one from a key removed later is not judged.
      const judged = proofs.filter((p) => trustedFps.has(p.root));
      if (!judged.length) continue;
      const genuine = judged.some((p) => {
        try {
          return parseAnyLicenseToken(p.token, trusted).payload.c === c;
        } catch (e) {
          return false;
        }
      });
      if (!genuine) reasons.push('The license record of course "' + title + '" is forged.');
    }
    tamperedLicenses.forEach((t) => reasons.push('The stored license of course "' + t + '" was modified.'));
    return reasons;
  }

  /** Runs the checks; on evidence, marks the device cracked, resets every student's history and locks learning. */
  check(tamperedLicenses: string[]): IntegrityState {
    const current = this.state();
    if (current.cracked) return current;
    const reasons = this.findEvidence(tamperedLicenses);
    if (!reasons.length) return current;
    const s: IntegrityState = { cracked: true, detectedAt: nowIso(), reasons };
    this.ctx.db.tx(() => {
      this.save(s);
      this.resetStudy();
    });
    try {
      fs.writeFileSync(this.lockFile(), JSON.stringify(s), 'utf8');
    } catch (e) {
      /* the database setting still holds the state */
    }
    this.library.lockAll();
    audit(this.ctx, 'cracked', 'device', crackedMachineId(this.ctx.machineId), reasons.join(' | '));
    activity(this.ctx, 'security', 'Device locked', 'Learning Explorer was modified: study history reset');
    return s;
  }

  /** Study history of every student back to the start (accounts and installed courses stay). */
  private resetStudy(): void {
    const backup: Record<string, Row[]> = {};
    STUDY_TABLES.forEach((t) => (backup[t] = this.ctx.db.all<Row>('SELECT * FROM ' + t)));
    this.ctx.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { k: BACKUP, v: JSON.stringify({ savedAt: nowIso(), tables: backup }) });
    STUDY_TABLES.slice().reverse().forEach((t) => this.ctx.db.run('DELETE FROM ' + t));
    // The reset history is the new starting point.
    this.ctx.db.run('DELETE FROM integrity_baseline');
  }

  /** True while a hidden copy of the history reset on a crack is kept. */
  hasBackup(): boolean {
    return !!this.ctx.db.scalar('SELECT 1 FROM settings WHERE key = :k', { k: BACKUP });
  }

  /**
   * Puts back the study history reset on a crack (replacing what was recorded
   * while locked). Rows whose student or course no longer exists are skipped.
   * Returns the number of rows restored.
   */
  private restoreStudy(): number {
    const saved = parseJson<{ tables: Record<string, Row[]> } | null>(String(this.ctx.db.scalar('SELECT value FROM settings WHERE key = :k', { k: BACKUP }) || ''), null);
    if (!saved || !saved.tables) return 0;
    let restored = 0;
    STUDY_TABLES.slice().reverse().forEach((t) => this.ctx.db.run('DELETE FROM ' + t));
    for (const t of STUDY_TABLES) {
      for (const row of saved.tables[t] || []) {
        const cols = Object.keys(row).filter((c) => /^[a-z_][a-z0-9_]*$/i.test(c));
        if (!cols.length) continue;
        const params: Row = {};
        cols.forEach((c, i) => (params['p' + i] = row[c]));
        try {
          this.ctx.db.run('INSERT OR REPLACE INTO ' + t + ' (' + cols.join(', ') + ') VALUES (' + cols.map((c, i) => ':p' + i).join(', ') + ')', params);
          restored += 1;
        } catch (e) {
          /* student or course removed meanwhile */
        }
      }
    }
    // Restored courses are the starting point again: they are not judged a second time.
    const studied = this.ctx.db.all<{ c: string }>('SELECT course_id AS c FROM section_progress UNION SELECT course_id FROM practice_attempts UNION SELECT course_id FROM exam_attempts');
    studied.forEach(({ c }) => this.ctx.db.run('INSERT OR IGNORE INTO integrity_baseline (course_id) VALUES (:c)', { c }));
    this.ctx.db.run('DELETE FROM settings WHERE key = :k', { k: BACKUP });
    return restored;
  }

  /** Lifts the lock and restores the study history (after a valid unlock code from the generator). Returns the rows restored. */
  unlock(codeId: string): number {
    const restored = this.ctx.db.tx(() => this.restoreStudy());
    this.ctx.db.run('DELETE FROM settings WHERE key = :k', { k: SETTING });
    try {
      if (fs.existsSync(this.lockFile())) fs.unlinkSync(this.lockFile());
    } catch (e) {
      /* removed with the next unlock */
    }
    audit(this.ctx, 'unlock', 'device', codeId, 'unlock code from the license administrator; ' + restored + ' history rows restored');
    activity(this.ctx, 'security', 'Device unlocked', 'Unlock code from the license administrator: study history restored');
    return restored;
  }
}
