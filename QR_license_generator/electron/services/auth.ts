/**
 * Administrator accounts (SRS 10: secure authentication, role-based access).
 * Passwords are stored only as salted scrypt hashes; five failed sign-ins
 * lock an account for an increasing time.
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { AdminUser, Role } from '../../shared/generator';
import { newId, nowIso, requireOneOf, requireText, UserError } from '../util/common';
import { audit, Ctx, requirePermission, requireUser } from './context';

const SCRYPT = { N: 16384, r: 8, p: 1 };
const MAX_FAILURES = 5;

/**
 * Administrator created automatically on a fresh profile, so the first start
 * goes straight to sign-in. Only the salted scrypt hash is kept here.
 */
const DEFAULT_ADMIN = {
  username: 'queen',
  displayName: 'Administrator',
  passwordHash: 'scrypt$16384$8$1$f8UCwGk41y0eWNZecimZ2A==$2fsbMAVGLUuF6MKzcbCmdwOz2PTcXXpfuvmHV1JH0cg='
};

interface UserRow {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  passwordHash: string;
  status: 'active' | 'disabled';
  failedAttempts: number;
  lockedUntil: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

const SELECT =
  'SELECT id, username, display_name AS displayName, role, password_hash AS passwordHash, status, failed_attempts AS failedAttempts, locked_until AS lockedUntil, created_at AS createdAt, last_login_at AS lastLoginAt FROM users';

function toUser(r: UserRow): AdminUser {
  return { id: r.id, username: r.username, displayName: r.displayName, role: r.role, status: r.status, createdAt: r.createdAt, lastLoginAt: r.lastLoginAt };
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), scryptSync(password, salt, 32, SCRYPT).toString('base64')].join('$');
}

export function verifyPassword(password: string, stored: string): boolean {
  const p = stored.split('$');
  if (p.length !== 6 || p[0] !== 'scrypt') return false;
  const expected = Buffer.from(p[5], 'base64');
  const actual = scryptSync(password, Buffer.from(p[4], 'base64'), expected.length, { N: Number(p[1]), r: Number(p[2]), p: Number(p[3]) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function requirePassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) throw new UserError('The password must be 8-128 characters long.');
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) throw new UserError('The password must contain letters and digits.');
  return value;
}

function requireUsername(value: unknown): string {
  const name = requireText(value, 'Username', 3, 40);
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new UserError('The username may contain letters, digits, dot, dash and underscore.');
  return name;
}

export class AuthService {
  constructor(private ctx: Ctx) {}

  private row(username: string): UserRow | undefined {
    return this.ctx.db.get<UserRow>(SELECT + ' WHERE username = :u', { u: username });
  }

  private byId(id: string): UserRow {
    const r = this.ctx.db.get<UserRow>(SELECT + ' WHERE id = :id', { id });
    if (!r) throw new UserError('User not found.');
    return r;
  }

  status(): { needsSetup: boolean; user: AdminUser | null } {
    return { needsSetup: Number(this.ctx.db.scalar('SELECT COUNT(*) FROM users')) === 0, user: this.ctx.user };
  }

  /** Creates the default administrator when the database has no users yet. */
  ensureDefaultAdmin(): void {
    if (!this.status().needsSetup) return;
    const id = newId();
    this.ctx.db.run('INSERT INTO users (id, username, display_name, role, password_hash, created_at) VALUES (:id, :u, :d, :r, :h, :now)', {
      id,
      u: DEFAULT_ADMIN.username,
      d: DEFAULT_ADMIN.displayName,
      r: 'administrator',
      h: DEFAULT_ADMIN.passwordHash,
      now: nowIso()
    });
    audit(this.ctx, 'setup', 'user', id, DEFAULT_ADMIN.username);
  }

  /** First start: creates the first administrator. */
  setup(username: unknown, displayName: unknown, password: unknown): AdminUser {
    if (!this.status().needsSetup) throw new UserError('An administrator already exists.');
    const u = this.insert(requireUsername(username), requireText(displayName, 'Name', 1, 60), 'administrator', requirePassword(password));
    this.ctx.user = u;
    audit(this.ctx, 'setup', 'user', u.id, u.username);
    return u;
  }

  private insert(username: string, displayName: string, role: Role, password: string): AdminUser {
    if (this.row(username)) throw new UserError('This username is already in use.');
    const id = newId();
    this.ctx.db.run('INSERT INTO users (id, username, display_name, role, password_hash, created_at) VALUES (:id, :u, :d, :r, :h, :now)', {
      id,
      u: username,
      d: displayName,
      r: role,
      h: hashPassword(password),
      now: nowIso()
    });
    return toUser(this.byId(id));
  }

  login(username: unknown, password: unknown): AdminUser {
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > 128) throw new UserError('The username or password is incorrect.');
    const r = this.row(username.trim());
    if (!r) {
      verifyPassword(password, hashPassword('x'));
      throw new UserError('The username or password is incorrect.');
    }
    if (r.status !== 'active') throw new UserError('This account is disabled.');
    if (r.lockedUntil && new Date(r.lockedUntil).getTime() > Date.now())
      throw new UserError('Too many failed attempts. Try again in ' + Math.ceil((new Date(r.lockedUntil).getTime() - Date.now()) / 1000) + ' seconds.');
    if (!verifyPassword(password, r.passwordHash)) {
      const failures = r.failedAttempts + 1;
      const locked = failures >= MAX_FAILURES ? new Date(Date.now() + Math.min(30, Math.pow(2, failures - MAX_FAILURES)) * 60000).toISOString() : null;
      this.ctx.db.run('UPDATE users SET failed_attempts = :f, locked_until = :l WHERE id = :id', { f: failures, l: locked, id: r.id });
      audit(this.ctx, 'login_failed', 'user', r.id, r.username);
      throw new UserError('The username or password is incorrect.');
    }
    this.ctx.db.run('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = :now WHERE id = :id', { now: nowIso(), id: r.id });
    this.ctx.user = toUser(this.byId(r.id));
    audit(this.ctx, 'login', 'user', r.id, r.username);
    return this.ctx.user;
  }

  logout(): void {
    if (this.ctx.user) audit(this.ctx, 'logout', 'user', this.ctx.user.id);
    this.ctx.user = null;
  }

  changeOwnPassword(current: unknown, next: unknown): void {
    const me = requireUser(this.ctx);
    if (typeof current !== 'string' || !verifyPassword(current, this.byId(me.id).passwordHash)) throw new UserError('The current password is incorrect.');
    this.ctx.db.run('UPDATE users SET password_hash = :h WHERE id = :id', { h: hashPassword(requirePassword(next)), id: me.id });
    audit(this.ctx, 'password_change', 'user', me.id);
  }

  list(): AdminUser[] {
    requirePermission(this.ctx, 'users');
    return this.ctx.db.all<UserRow>(SELECT + ' ORDER BY username').map(toUser);
  }

  create(username: unknown, displayName: unknown, role: unknown, password: unknown): AdminUser {
    requirePermission(this.ctx, 'users');
    const u = this.insert(requireUsername(username), requireText(displayName, 'Name', 1, 60), requireOneOf<Role>(role, ['administrator', 'operator'], 'role'), requirePassword(password));
    audit(this.ctx, 'create', 'user', u.id, u.username + ' (' + u.role + ')');
    return u;
  }

  update(id: string, displayName: unknown, role: unknown, status: unknown): AdminUser {
    requirePermission(this.ctx, 'users');
    const r = this.byId(id);
    const newRole = requireOneOf<Role>(role, ['administrator', 'operator'], 'role');
    const newStatus = requireOneOf<'active' | 'disabled'>(status, ['active', 'disabled'], 'status');
    if (r.role === 'administrator' && r.status === 'active' && (newRole !== 'administrator' || newStatus !== 'active') && this.activeAdmins() <= 1)
      throw new UserError('At least one active administrator is required.');
    this.ctx.db.run('UPDATE users SET display_name = :d, role = :r, status = :s WHERE id = :id', { d: requireText(displayName, 'Name', 1, 60), r: newRole, s: newStatus, id });
    audit(this.ctx, 'update', 'user', id, newRole + ' ' + newStatus);
    if (this.ctx.user && this.ctx.user.id === id) this.ctx.user = toUser(this.byId(id));
    return toUser(this.byId(id));
  }

  resetPassword(id: string, password: unknown): void {
    requirePermission(this.ctx, 'users');
    this.byId(id);
    this.ctx.db.run('UPDATE users SET password_hash = :h, failed_attempts = 0, locked_until = NULL WHERE id = :id', { h: hashPassword(requirePassword(password)), id });
    audit(this.ctx, 'reset_password', 'user', id);
  }

  remove(id: string): void {
    requirePermission(this.ctx, 'users');
    const r = this.byId(id);
    if (this.ctx.user && this.ctx.user.id === id) throw new UserError('You cannot delete your own account.');
    if (r.role === 'administrator' && r.status === 'active' && this.activeAdmins() <= 1) throw new UserError('At least one active administrator is required.');
    this.ctx.db.run('DELETE FROM users WHERE id = :id', { id });
    audit(this.ctx, 'delete', 'user', id, r.username);
  }

  private activeAdmins(): number {
    return Number(this.ctx.db.scalar("SELECT COUNT(*) FROM users WHERE role = 'administrator' AND status = 'active'"));
  }
}
