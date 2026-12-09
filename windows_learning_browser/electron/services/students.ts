/**
 * Student accounts and authentication (SRS 6.2, 10).
 *
 * Passwords: scrypt (N=16384, r=8, p=1) with a random 16-byte salt; only the
 * hash is stored. Five failed attempts lock the account for an increasing time.
 *
 * Face recognition: the camera image never leaves the renderer and is never
 * stored. The renderer computes a 128-number face descriptor (face-api) and
 * sends only that. Enrollment needs explicit consent, averages several samples
 * and stores the template encrypted with Windows DPAPI. Matching uses the
 * euclidean distance against the configured threshold. The student can delete
 * the template (withdraw consent) at any time; password sign-in stays
 * available. Limitation, shown in the UI: there is no liveness detection, so a
 * photo of the student may be accepted; face sign-in is a convenience, not a
 * strong factor.
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { FACE_DESCRIPTOR_LENGTH, StudentAccount } from '../../shared/browser';
import { newId, nowIso, requireText, UserError } from '../util/common';
import { activity, audit, Ctx } from './context';
import { recordChange, studentPayload } from './syncOutbox';

const SCRYPT = { N: 16384, r: 8, p: 1, keyLength: 32 };
const MAX_FAILURES = 5;
const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,32}$/;

interface StudentRow {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  faceTemplate: string | null;
  faceConsentAt: string | null;
  failedAttempts: number;
  lockedUntil: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

const SELECT = 'SELECT id, username, display_name AS displayName, password_hash AS passwordHash, face_template AS faceTemplate, face_consent_at AS faceConsentAt, failed_attempts AS failedAttempts, locked_until AS lockedUntil, created_at AS createdAt, last_login_at AS lastLoginAt FROM students';

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keyLength, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  const actual = scryptSync(password, salt, expected.length, { N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function validatePassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < 6 || password.length > 128) throw new UserError('The password must be 6-128 characters.');
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) throw new UserError('The password must contain letters and digits.');
  return password;
}

export function descriptorDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

export function validateDescriptor(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== FACE_DESCRIPTOR_LENGTH) throw new UserError('Invalid face data.');
  return value.map((x) => {
    if (typeof x !== 'number' || !isFinite(x) || Math.abs(x) > 2) throw new UserError('Invalid face data.');
    return x;
  });
}

function toAccount(r: StudentRow): StudentAccount {
  return {
    id: r.id,
    username: r.username,
    displayName: r.displayName,
    hasFace: !!r.faceTemplate,
    faceConsentAt: r.faceConsentAt,
    createdAt: r.createdAt,
    lastLoginAt: r.lastLoginAt
  };
}

export class StudentService {
  constructor(private ctx: Ctx, private faceThreshold: () => number) {}

  list(): StudentAccount[] {
    return this.ctx.db.all<StudentRow>(SELECT + ' ORDER BY COALESCE(last_login_at, created_at) DESC').map(toAccount);
  }

  private row(username: string): StudentRow | undefined {
    return this.ctx.db.get<StudentRow>(SELECT + ' WHERE username = :u', { u: username });
  }

  private byId(id: string): StudentRow {
    const r = this.ctx.db.get<StudentRow>(SELECT + ' WHERE id = :id', { id });
    if (!r) throw new UserError('Student account not found.');
    return r;
  }

  register(input: Record<string, unknown>): StudentAccount {
    const username = requireText(input.username, 'Username', 3, 32);
    if (!USERNAME_PATTERN.test(username)) throw new UserError('The username may contain letters, digits, dot, dash and underscore (3-32).');
    const displayName = requireText(input.displayName, 'Student name', 1, 60);
    const password = validatePassword(input.password);
    if (this.row(username)) throw new UserError('This username is already registered on this computer.');
    const id = newId();
    const now = nowIso();
    const hash = hashPassword(password);
    this.ctx.db.tx(() => {
      this.ctx.db.run('INSERT INTO students (id, username, display_name, password_hash, created_at) VALUES (:id, :u, :d, :h, :now)', { id, u: username, d: displayName, h: hash, now });
      // Profile only: never the password hash or face data.
      recordChange(this.ctx, 'student', id, 'create', studentPayload({ id, username, displayName }), id);
    });
    const account = toAccount(this.byId(id));
    this.ctx.student = account;
    audit(this.ctx, 'register', 'student', id, username);
    return account;
  }

  private checkLock(r: StudentRow): void {
    if (r.lockedUntil && new Date(r.lockedUntil).getTime() > Date.now()) {
      const secs = Math.ceil((new Date(r.lockedUntil).getTime() - Date.now()) / 1000);
      throw new UserError('Too many failed attempts. Try again in ' + secs + ' seconds.');
    }
  }

  private fail(r: StudentRow, method: string): never {
    const failures = r.failedAttempts + 1;
    let lockedUntil: string | null = null;
    if (failures >= MAX_FAILURES) {
      const minutes = Math.min(30, Math.pow(2, failures - MAX_FAILURES));
      lockedUntil = new Date(Date.now() + minutes * 60000).toISOString();
    }
    this.ctx.db.run('UPDATE students SET failed_attempts = :f, locked_until = :l WHERE id = :id', { f: failures, l: lockedUntil, id: r.id });
    audit(this.ctx, 'login_failed', 'student', r.id, method);
    throw new UserError(method === 'face' ? 'Face not recognised. Try again or sign in with your password.' : 'The username or password is incorrect.');
  }

  private succeed(r: StudentRow, method: string): StudentAccount {
    const now = nowIso();
    this.ctx.db.run('UPDATE students SET failed_attempts = 0, locked_until = NULL, last_login_at = :now WHERE id = :id', { now, id: r.id });
    const account = toAccount(this.byId(r.id));
    this.ctx.student = account;
    audit(this.ctx, 'login', 'student', r.id, method);
    activity(this.ctx, 'login', 'Signed in', method === 'face' ? 'Face recognition' : 'Password');
    return account;
  }

  login(username: unknown, password: unknown): StudentAccount {
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > 128) throw new UserError('The username or password is incorrect.');
    const r = this.row(username.trim());
    if (!r) {
      // Same work as a real check, so timing does not reveal which usernames exist.
      verifyPassword(password, hashPassword('x'));
      throw new UserError('The username or password is incorrect.');
    }
    this.checkLock(r);
    if (!verifyPassword(password, r.passwordHash)) this.fail(r, 'password');
    return this.succeed(r, 'password');
  }

  private template(r: StudentRow): number[] | null {
    if (!r.faceTemplate) return null;
    try {
      return JSON.parse(this.ctx.secrets.unprotect(r.faceTemplate).toString('utf8')) as number[];
    } catch (e) {
      return null;
    }
  }

  /**
   * Face sign-in. With a username the descriptor is verified against that
   * account; without one the closest enrolled account is identified, provided
   * it is clearly closer than the next one.
   */
  faceLogin(username: unknown, descriptor: unknown): StudentAccount {
    const d = validateDescriptor(descriptor);
    const threshold = this.faceThreshold();
    if (typeof username === 'string' && username) {
      const r = this.row(username);
      if (!r || !r.faceTemplate) throw new UserError('Face sign-in is not set up for this account.');
      this.checkLock(r);
      const t = this.template(r);
      if (!t || descriptorDistance(t, d) > threshold) this.fail(r, 'face');
      return this.succeed(r, 'face');
    }
    const candidates = this.ctx.db
      .all<StudentRow>(SELECT + ' WHERE face_template IS NOT NULL')
      .map((r) => ({ r, t: this.template(r) }))
      .filter((c) => !!c.t)
      .map((c) => ({ r: c.r, dist: descriptorDistance(c.t as number[], d) }))
      .sort((a, b) => a.dist - b.dist);
    if (candidates.length === 0) throw new UserError('No account on this computer uses face sign-in.');
    const best = candidates[0];
    const ambiguous = candidates.length > 1 && candidates[1].dist - best.dist < 0.05;
    if (best.dist > threshold || ambiguous) {
      audit(this.ctx, 'login_failed', 'student', null, 'face identification');
      throw new UserError('Face not recognised. Try again or sign in with your password.');
    }
    this.checkLock(best.r);
    return this.succeed(best.r, 'face');
  }

  /** Enrolls the signed-in student's face from several descriptor samples (consent required). */
  enrollFace(samples: unknown, consent: unknown): StudentAccount {
    const me = this.requireStudent();
    if (consent !== true) throw new UserError('Face sign-in requires your consent.');
    if (!this.ctx.secrets.available()) throw new UserError('Secure storage is not available on this computer, so face data cannot be stored safely.');
    if (!Array.isArray(samples) || samples.length < 1 || samples.length > 10) throw new UserError('Invalid face samples.');
    const list = samples.map(validateDescriptor);
    const mean = new Array(FACE_DESCRIPTOR_LENGTH).fill(0) as number[];
    list.forEach((s) => s.forEach((v, i) => (mean[i] += v / list.length)));
    if (list.some((s) => descriptorDistance(s, mean) > 0.4)) throw new UserError('The face samples differ too much. Look straight at the camera in good light and try again.');
    // Refuse a face that is already enrolled for another account on this computer.
    const others = this.ctx.db.all<StudentRow>(SELECT + ' WHERE face_template IS NOT NULL AND id <> :id', { id: me.id });
    others.forEach((o) => {
      const t = this.template(o);
      if (t && descriptorDistance(t, mean) < this.faceThreshold()) throw new UserError('This face is already registered for another account.');
    });
    const stored = this.ctx.secrets.protect(Buffer.from(JSON.stringify(mean.map((v) => Math.round(v * 1e6) / 1e6)), 'utf8'));
    this.ctx.db.run('UPDATE students SET face_template = :t, face_consent_at = :now WHERE id = :id', { t: stored, now: nowIso(), id: me.id });
    audit(this.ctx, 'face_enroll', 'student', me.id, list.length + ' samples');
    return this.refresh();
  }

  /** Deletes the face template (withdraws consent). */
  removeFace(): StudentAccount {
    const me = this.requireStudent();
    this.ctx.db.run('UPDATE students SET face_template = NULL, face_consent_at = NULL WHERE id = :id', { id: me.id });
    audit(this.ctx, 'face_remove', 'student', me.id);
    return this.refresh();
  }

  changePassword(current: unknown, next: unknown): void {
    const me = this.requireStudent();
    const r = this.byId(me.id);
    if (typeof current !== 'string' || !verifyPassword(current, r.passwordHash)) throw new UserError('The current password is incorrect.');
    const pw = validatePassword(next);
    this.ctx.db.run('UPDATE students SET password_hash = :h WHERE id = :id', { h: hashPassword(pw), id: me.id });
    audit(this.ctx, 'password_change', 'student', me.id);
  }

  updateProfile(displayName: unknown): StudentAccount {
    const me = this.requireStudent();
    const name = requireText(displayName, 'Student name', 1, 60);
    this.ctx.db.tx(() => {
      this.ctx.db.run('UPDATE students SET display_name = :d WHERE id = :id', { d: name, id: me.id });
      recordChange(this.ctx, 'student', me.id, 'update', studentPayload({ id: me.id, username: me.username, displayName: name }), me.id);
    });
    return this.refresh();
  }

  /** Deletes the signed-in account and all of its learning data. */
  deleteAccount(password: unknown): void {
    const me = this.requireStudent();
    const r = this.byId(me.id);
    if (typeof password !== 'string' || !verifyPassword(password, r.passwordHash)) throw new UserError('The password is incorrect.');
    this.ctx.db.tx(() => {
      this.ctx.db.run('DELETE FROM activities WHERE student_id = :id', { id: me.id });
      this.ctx.db.run('DELETE FROM students WHERE id = :id', { id: me.id });
      recordChange(this.ctx, 'student', me.id, 'delete', {}, me.id);
    });
    audit(this.ctx, 'delete', 'student', me.id, me.username);
    this.ctx.student = null;
  }

  logout(): void {
    if (this.ctx.student) audit(this.ctx, 'logout', 'student', this.ctx.student.id);
    this.ctx.student = null;
  }

  requireStudent(): StudentAccount {
    if (!this.ctx.student) throw new UserError('Please sign in first.');
    return this.ctx.student;
  }

  private refresh(): StudentAccount {
    const me = this.requireStudent();
    const account = toAccount(this.byId(me.id));
    this.ctx.student = account;
    return account;
  }
}
