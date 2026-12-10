/**
 * Teacher accounts and sign-in: password or face recognition.
 *
 * Passwords: scrypt (N=16384, r=8, p=1) with a random salt; only the hash is
 * stored. Five failed attempts lock the account for an increasing time.
 * There are no default credentials: the first start asks for a teacher account.
 *
 * Face recognition: the camera picture stays in the renderer and is never
 * stored. The renderer sends only the 128-number face descriptor (face-api).
 * Enrollment needs explicit consent, averages several samples and stores the
 * template encrypted with Windows DPAPI. Sign-in identifies the closest
 * enrolled teacher, provided the match is clear. There is no liveness check
 * (a photo may be accepted); the UI says so and password sign-in always works.
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { FACE_DESCRIPTOR_LENGTH, FACE_THRESHOLD, TeacherAccount } from '../../shared/domain';
import { newId, nowIso, requireId, requireText, UserError } from '../util/common';
import { audit, Ctx } from './context';

const SCRYPT = { N: 16384, r: 8, p: 1, keyLength: 32 };
const MAX_FAILURES = 5;
const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,32}$/;

interface TeacherRow {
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

const SELECT =
  'SELECT id, username, display_name AS displayName, password_hash AS passwordHash, face_template AS faceTemplate, face_consent_at AS faceConsentAt, ' +
  'failed_attempts AS failedAttempts, locked_until AS lockedUntil, created_at AS createdAt, last_login_at AS lastLoginAt FROM teachers';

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
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw new UserError('The password must be 8-128 characters.');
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

function validateDescriptor(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== FACE_DESCRIPTOR_LENGTH) throw new UserError('Invalid face data.');
  return value.map((x) => {
    if (typeof x !== 'number' || !isFinite(x) || Math.abs(x) > 2) throw new UserError('Invalid face data.');
    return x;
  });
}

function toAccount(r: TeacherRow): TeacherAccount {
  return { id: r.id, username: r.username, displayName: r.displayName, hasFace: !!r.faceTemplate, faceConsentAt: r.faceConsentAt, createdAt: r.createdAt, lastLoginAt: r.lastLoginAt };
}

export class AuthService {
  /** Face identification has no account to lock, so repeated misses pause face sign-in for everyone. */
  private faceMisses = 0;
  private facePausedUntil = 0;

  constructor(private ctx: Ctx) {}

  /** What the sign-in screen needs: whether an account must be created first and whether anyone uses face sign-in. */
  status(): { needsSetup: boolean; faceEnrolled: boolean } {
    return {
      needsSetup: Number(this.ctx.db.scalar('SELECT COUNT(*) FROM teachers')) === 0,
      faceEnrolled: Number(this.ctx.db.scalar('SELECT COUNT(*) FROM teachers WHERE face_template IS NOT NULL')) > 0
    };
  }

  current(): TeacherAccount | null {
    return this.ctx.teacher;
  }

  requireTeacher(): TeacherAccount {
    if (!this.ctx.teacher) throw new UserError('Please sign in first.');
    return this.ctx.teacher;
  }

  private row(username: string): TeacherRow | undefined {
    return this.ctx.db.get<TeacherRow>(SELECT + ' WHERE username = :u', { u: username });
  }

  private byId(id: string): TeacherRow {
    const r = this.ctx.db.get<TeacherRow>(SELECT + ' WHERE id = :id', { id });
    if (!r) throw new UserError('Teacher account not found.');
    return r;
  }

  private insert(input: Record<string, unknown>): TeacherRow {
    const username = requireText(input.username, 'Username', 3, 32);
    if (!USERNAME_PATTERN.test(username)) throw new UserError('The username may contain letters, digits, dot, dash and underscore (3-32).');
    const displayName = requireText(input.displayName, 'Name', 1, 60);
    const password = validatePassword(input.password);
    if (this.row(username)) throw new UserError('This username is already used.');
    const id = newId();
    this.ctx.db.run('INSERT INTO teachers (id, username, display_name, password_hash, created_at) VALUES (:id, :u, :d, :h, :now)', { id, u: username, d: displayName, h: hashPassword(password), now: nowIso() });
    return this.byId(id);
  }

  /** First start only: creates the first teacher account and signs it in. */
  setup(input: unknown): TeacherAccount {
    if (!this.status().needsSetup) throw new UserError('A teacher account already exists. Sign in instead.');
    const r = this.insert((input || {}) as Record<string, unknown>);
    audit(this.ctx, 'setup', 'teacher', r.id, r.username);
    return this.succeed(r, 'password');
  }

  /** A signed-in teacher adds another teacher account on this computer. */
  addTeacher(input: unknown): TeacherAccount {
    this.requireTeacher();
    const r = this.insert((input || {}) as Record<string, unknown>);
    audit(this.ctx, 'create', 'teacher', r.id, r.username);
    return toAccount(r);
  }

  list(): TeacherAccount[] {
    this.requireTeacher();
    return this.ctx.db.all<TeacherRow>(SELECT + ' ORDER BY display_name COLLATE NOCASE').map(toAccount);
  }

  removeTeacher(id: unknown): void {
    const me = this.requireTeacher();
    const r = this.byId(requireId(id));
    if (r.id === me.id) throw new UserError('You cannot delete the account you are signed in with.');
    this.ctx.db.run('DELETE FROM teachers WHERE id = :id', { id: r.id });
    audit(this.ctx, 'delete', 'teacher', r.id, r.username);
  }

  private checkLock(r: TeacherRow): void {
    if (r.lockedUntil && new Date(r.lockedUntil).getTime() > Date.now()) {
      const secs = Math.ceil((new Date(r.lockedUntil).getTime() - Date.now()) / 1000);
      throw new UserError('Too many failed attempts. Try again in ' + secs + ' seconds.');
    }
  }

  private fail(r: TeacherRow, method: string): never {
    const failures = r.failedAttempts + 1;
    const lockedUntil = failures >= MAX_FAILURES ? new Date(Date.now() + Math.min(30, Math.pow(2, failures - MAX_FAILURES)) * 60000).toISOString() : null;
    this.ctx.db.run('UPDATE teachers SET failed_attempts = :f, locked_until = :l WHERE id = :id', { f: failures, l: lockedUntil, id: r.id });
    audit(this.ctx, 'login_failed', 'teacher', r.id, method);
    throw new UserError('The username or password is incorrect.');
  }

  private succeed(r: TeacherRow, method: string): TeacherAccount {
    this.ctx.db.run('UPDATE teachers SET failed_attempts = 0, locked_until = NULL, last_login_at = :now WHERE id = :id', { now: nowIso(), id: r.id });
    const account = toAccount(this.byId(r.id));
    this.ctx.teacher = account;
    audit(this.ctx, 'login', 'teacher', r.id, method);
    return account;
  }

  login(username: unknown, password: unknown): TeacherAccount {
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

  private template(r: TeacherRow): number[] | null {
    if (!r.faceTemplate) return null;
    try {
      return JSON.parse(this.ctx.secrets.unprotect(r.faceTemplate).toString('utf8')) as number[];
    } catch (e) {
      return null;
    }
  }

  /** Face sign-in: identifies the enrolled teacher whose template is clearly the closest. */
  faceLogin(descriptor: unknown): TeacherAccount {
    if (Date.now() < this.facePausedUntil) throw new UserError('Too many unrecognised faces. Try again in ' + Math.ceil((this.facePausedUntil - Date.now()) / 1000) + ' seconds or sign in with your password.');
    const d = validateDescriptor(descriptor);
    const candidates = this.ctx.db
      .all<TeacherRow>(SELECT + ' WHERE face_template IS NOT NULL')
      .map((r) => ({ r, t: this.template(r) }))
      .filter((c) => !!c.t)
      .map((c) => ({ r: c.r, dist: descriptorDistance(c.t as number[], d) }))
      .sort((a, b) => a.dist - b.dist);
    if (candidates.length === 0) throw new UserError('No teacher on this computer uses face sign-in yet.');
    const best = candidates[0];
    const ambiguous = candidates.length > 1 && candidates[1].dist - best.dist < 0.05;
    if (best.dist > FACE_THRESHOLD || ambiguous) {
      this.faceMisses += 1;
      if (this.faceMisses >= MAX_FAILURES) {
        this.faceMisses = 0;
        this.facePausedUntil = Date.now() + 30000;
      }
      audit(this.ctx, 'login_failed', 'teacher', null, 'face');
      throw new UserError('Face not recognised. Try again or sign in with your password.');
    }
    this.checkLock(best.r);
    this.faceMisses = 0;
    return this.succeed(best.r, 'face');
  }

  logout(): void {
    if (this.ctx.teacher) audit(this.ctx, 'logout', 'teacher', this.ctx.teacher.id);
    this.ctx.teacher = null;
  }

  /** Stores the signed-in teacher's face template from several samples (consent required). */
  enrollFace(samples: unknown, consent: unknown): TeacherAccount {
    const me = this.requireTeacher();
    if (consent !== true) throw new UserError('Face sign-in requires your consent.');
    if (!this.ctx.secrets.available()) throw new UserError('Secure storage is not available on this computer, so face data cannot be stored safely.');
    if (!Array.isArray(samples) || samples.length < 1 || samples.length > 10) throw new UserError('Invalid face samples.');
    const list = samples.map(validateDescriptor);
    const mean = new Array(FACE_DESCRIPTOR_LENGTH).fill(0) as number[];
    list.forEach((s) => s.forEach((v, i) => (mean[i] += v / list.length)));
    if (list.some((s) => descriptorDistance(s, mean) > 0.4)) throw new UserError('The face samples differ too much. Look straight at the camera in good light and try again.');
    this.ctx.db.all<TeacherRow>(SELECT + ' WHERE face_template IS NOT NULL AND id <> :id', { id: me.id }).forEach((o) => {
      const t = this.template(o);
      if (t && descriptorDistance(t, mean) < FACE_THRESHOLD) throw new UserError('This face is already registered for another teacher.');
    });
    const stored = this.ctx.secrets.protect(Buffer.from(JSON.stringify(mean.map((v) => Math.round(v * 1e6) / 1e6)), 'utf8'));
    this.ctx.db.run('UPDATE teachers SET face_template = :t, face_consent_at = :now WHERE id = :id', { t: stored, now: nowIso(), id: me.id });
    audit(this.ctx, 'face_enroll', 'teacher', me.id, list.length + ' samples');
    return this.refresh();
  }

  /** Deletes the face template (withdraws consent). */
  removeFace(): TeacherAccount {
    const me = this.requireTeacher();
    this.ctx.db.run('UPDATE teachers SET face_template = NULL, face_consent_at = NULL WHERE id = :id', { id: me.id });
    audit(this.ctx, 'face_remove', 'teacher', me.id);
    return this.refresh();
  }

  changePassword(current: unknown, next: unknown): void {
    const me = this.requireTeacher();
    const r = this.byId(me.id);
    if (typeof current !== 'string' || !verifyPassword(current, r.passwordHash)) throw new UserError('The current password is incorrect.');
    this.ctx.db.run('UPDATE teachers SET password_hash = :h WHERE id = :id', { h: hashPassword(validatePassword(next)), id: me.id });
    audit(this.ctx, 'password_change', 'teacher', me.id);
  }

  private refresh(): TeacherAccount {
    const account = toAccount(this.byId(this.requireTeacher().id));
    this.ctx.teacher = account;
    return account;
  }
}
