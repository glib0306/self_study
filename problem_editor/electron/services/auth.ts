/**
 * Local user accounts and role-based access control. Passwords are stored as
 * salted scrypt hashes, never as plaintext (SRS 10).
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { Role, ROLE_PERMISSIONS, Permission, User, UserStatus } from '../../shared/domain';
import { newId, nowIso, requireId, requireOneOf, requireText, UserError } from '../util/common';
import { audit, Ctx } from './context';

const SCRYPT = { N: 16384, r: 8, p: 1 };
const MAX_FAILURES = 5;
const LOCK_MS = 30 * 1000;
/** Each further lockout of the same account doubles the wait, up to this limit. */
const MAX_LOCK_MS = 30 * 60 * 1000;

export function lockDuration(lockouts: number): number {
  return Math.min(MAX_LOCK_MS, LOCK_MS * Math.pow(2, Math.max(0, lockouts - 1)));
}

function waitText(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return s < 120 ? s + ' seconds' : Math.ceil(s / 60) + ' minutes';
}

/**
 * Administrator created automatically on a fresh profile, so the first start
 * goes straight to sign-in. Only the salted scrypt hash is kept here.
 */
const DEFAULT_ADMIN = {
  username: 'queen',
  displayName: 'Administrator',
  salt: '2007d142f03f0ce9c45b70245bcbb638',
  hash: '9602b2ce7d94864874ab6ce4f225b5302051fd57a1eeb1fe4405d62508f8ebae3076bff530ee3443a55cf2e0564f96e292a249ac93a7c03c03b5f4bc01d78f74'
};

interface UserRow {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  status: UserStatus;
  createdAt: string;
  lastLoginAt: string | null;
  passwordHash: string;
  passwordSalt: string;
}

const USER_COLUMNS =
  'id, username, display_name AS displayName, role, status, created_at AS createdAt, last_login_at AS lastLoginAt, password_hash AS passwordHash, password_salt AS passwordSalt';

function toUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    status: row.status,
    createdAt: row.createdAt,
    lastLoginAt: row.lastLoginAt
  };
}

export function hashPassword(password: string, saltHex: string): string {
  return scryptSync(password, Buffer.from(saltHex, 'hex'), 64, SCRYPT).toString('hex');
}

function verifyPassword(password: string, row: UserRow): boolean {
  const expected = Buffer.from(row.passwordHash, 'hex');
  const actual = Buffer.from(hashPassword(password, row.passwordSalt), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function requirePassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128)
    throw new UserError('Password must be 8 to 128 characters long.');
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) throw new UserError('Password must contain letters and digits.');
  return value;
}

function requireUsername(value: unknown): string {
  const name = requireText(value, 'Username', 3, 40);
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new UserError('Username may contain letters, digits, dot, dash and underscore.');
  return name;
}

export function hasPermission(user: User | null, permission: Permission): boolean {
  return !!user && user.status === 'active' && ROLE_PERMISSIONS[user.role].indexOf(permission) >= 0;
}

export class AuthService {
  private failures = new Map<string, { count: number; lockedUntil: number }>();

  constructor(private ctx: Ctx) {}

  private getRow(id: string): UserRow {
    const row = this.ctx.db.get<UserRow>('SELECT ' + USER_COLUMNS + ' FROM users WHERE id = :id', { id });
    if (!row) throw new UserError('User not found.');
    return row;
  }

  status(): { needsSetup: boolean; user: User | null } {
    const count = Number(this.ctx.db.scalar('SELECT COUNT(*) FROM users') || 0);
    return { needsSetup: count === 0, user: this.ctx.session.user };
  }

  /** Creates the default administrator when the database has no users yet. */
  ensureDefaultAdmin(): void {
    if (!this.status().needsSetup) return;
    const id = newId();
    this.ctx.db.run(
      'INSERT INTO users (id, username, display_name, role, status, password_hash, password_salt, created_at) VALUES (:id, :u, :d, \'administrator\', \'active\', :h, :s, :c)',
      { id, u: DEFAULT_ADMIN.username, d: DEFAULT_ADMIN.displayName, h: DEFAULT_ADMIN.hash, s: DEFAULT_ADMIN.salt, c: nowIso() }
    );
    audit(this.ctx, 'setup', 'user', id, 'default administrator created');
  }

  /** Creates the first administrator; only allowed while no user exists. */
  setup(username: unknown, displayName: unknown, password: unknown): User {
    if (!this.status().needsSetup) throw new UserError('Setup has already been completed.');
    const user = this.insert(requireUsername(username), requireText(displayName, 'Display name', 1, 80), 'administrator', requirePassword(password));
    this.ctx.session.user = user;
    audit(this.ctx, 'setup', 'user', user.id, 'first administrator created');
    return user;
  }

  login(username: unknown, password: unknown): User {
    const name = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const row = this.ctx.db.get<UserRow>('SELECT ' + USER_COLUMNS + ' FROM users WHERE username = :u', { u: name });
    // Existing accounts keep their lockout in the database; unknown names only in memory.
    const lock = row
      ? this.ctx.db.get<{ failed: number; lockouts: number; until: string | null }>('SELECT failed_attempts AS failed, lockouts, locked_until AS until FROM users WHERE id = :id', { id: row.id })
      : null;
    const state = this.failures.get(name);
    const lockedUntil = lock ? (lock.until ? new Date(lock.until).getTime() : 0) : state ? state.lockedUntil : 0;
    if (lockedUntil > Date.now()) throw new UserError('Too many failed attempts. Try again in ' + waitText(lockedUntil - Date.now()) + '.');
    const ok = !!row && typeof password === 'string' && verifyPassword(password, row);
    if (!row || !ok) {
      if (row && lock) {
        const failed = lock.failed + 1;
        if (failed >= MAX_FAILURES) {
          const lockouts = lock.lockouts + 1;
          const until = new Date(Date.now() + lockDuration(lockouts)).toISOString();
          this.ctx.db.run('UPDATE users SET failed_attempts = 0, lockouts = :n, locked_until = :t WHERE id = :id', { n: lockouts, t: until, id: row.id });
          audit(this.ctx, 'locked', 'user', row.id, 'until ' + until);
        } else this.ctx.db.run('UPDATE users SET failed_attempts = :f WHERE id = :id', { f: failed, id: row.id });
      } else {
        const next = { count: (state ? state.count : 0) + 1, lockedUntil: 0 };
        if (next.count >= MAX_FAILURES) {
          next.lockedUntil = Date.now() + LOCK_MS;
          next.count = 0;
        }
        this.failures.set(name, next);
      }
      audit(this.ctx, 'login_failed', 'user', row ? row.id : null, name);
      throw new UserError('Incorrect username or password.');
    }
    if (row.status !== 'active') throw new UserError('This account is disabled.');
    this.failures.delete(name);
    const at = nowIso();
    this.ctx.db.run('UPDATE users SET last_login_at = :at, failed_attempts = 0, lockouts = 0, locked_until = NULL WHERE id = :id', { at, id: row.id });
    const user = toUser(Object.assign({}, row, { lastLoginAt: at }));
    this.ctx.session.user = user;
    audit(this.ctx, 'login', 'user', user.id);
    return user;
  }

  logout(): void {
    if (this.ctx.session.user) audit(this.ctx, 'logout', 'user', this.ctx.session.user.id);
    this.ctx.session.user = null;
  }

  changeOwnPassword(oldPassword: unknown, newPassword: unknown): void {
    const me = this.ctx.session.user;
    if (!me) throw new UserError('Not signed in.');
    const row = this.getRow(me.id);
    if (typeof oldPassword !== 'string' || !verifyPassword(oldPassword, row)) throw new UserError('Current password is incorrect.');
    this.setPassword(me.id, requirePassword(newPassword));
    audit(this.ctx, 'password_changed', 'user', me.id);
  }

  private insert(username: string, displayName: string, role: Role, password: string): User {
    const salt = randomBytes(16).toString('hex');
    const id = newId();
    try {
      this.ctx.db.run(
        'INSERT INTO users (id, username, display_name, role, status, password_hash, password_salt, created_at) VALUES (:id, :u, :d, :r, \'active\', :h, :s, :c)',
        { id, u: username.toLowerCase(), d: displayName, r: role, h: hashPassword(password, salt), s: salt, c: nowIso() }
      );
    } catch (e) {
      throw new UserError('Username "' + username + '" is already taken.');
    }
    return toUser(this.getRow(id));
  }

  private setPassword(id: string, password: string): void {
    const salt = randomBytes(16).toString('hex');
    // A new password also releases a lockout.
    this.ctx.db.run('UPDATE users SET password_hash = :h, password_salt = :s, failed_attempts = 0, lockouts = 0, locked_until = NULL WHERE id = :id', { h: hashPassword(password, salt), s: salt, id });
  }

  /* ---------------- administration (requires 'users') ---------------- */

  list(): User[] {
    return this.ctx.db.all<UserRow>('SELECT ' + USER_COLUMNS + ' FROM users ORDER BY created_at').map(toUser);
  }

  create(username: unknown, displayName: unknown, role: unknown, password: unknown): User {
    const user = this.insert(
      requireUsername(username),
      requireText(displayName, 'Display name', 1, 80),
      requireOneOf<Role>(role, ['administrator', 'course_creator'], 'role'),
      requirePassword(password)
    );
    audit(this.ctx, 'create', 'user', user.id, user.username + ' (' + user.role + ')');
    return user;
  }

  update(id: unknown, displayName: unknown, role: unknown, status: unknown): User {
    const userId = requireId(id);
    const row = this.getRow(userId);
    const nextRole = requireOneOf<Role>(role, ['administrator', 'course_creator'], 'role');
    const nextStatus = requireOneOf<UserStatus>(status, ['active', 'disabled'], 'status');
    if (row.role === 'administrator' && (nextRole !== 'administrator' || nextStatus !== 'active')) this.ensureAnotherAdmin(userId);
    this.ctx.db.run('UPDATE users SET display_name = :d, role = :r, status = :s WHERE id = :id', {
      d: requireText(displayName, 'Display name', 1, 80),
      r: nextRole,
      s: nextStatus,
      id: userId
    });
    audit(this.ctx, 'update', 'user', userId, nextRole + ', ' + nextStatus);
    const user = toUser(this.getRow(userId));
    if (this.ctx.session.user && this.ctx.session.user.id === userId) this.ctx.session.user = user;
    return user;
  }

  resetPassword(id: unknown, password: unknown): void {
    const userId = requireId(id);
    this.getRow(userId);
    this.setPassword(userId, requirePassword(password));
    audit(this.ctx, 'password_reset', 'user', userId);
  }

  remove(id: unknown): void {
    const userId = requireId(id);
    const row = this.getRow(userId);
    if (this.ctx.session.user && this.ctx.session.user.id === userId) throw new UserError('You cannot delete your own account.');
    if (row.role === 'administrator') this.ensureAnotherAdmin(userId);
    this.ctx.db.run('DELETE FROM users WHERE id = :id', { id: userId });
    audit(this.ctx, 'delete', 'user', userId, row.username);
  }

  private ensureAnotherAdmin(exceptId: string): void {
    const others = Number(
      this.ctx.db.scalar("SELECT COUNT(*) FROM users WHERE role = 'administrator' AND status = 'active' AND id <> :id", { id: exceptId }) || 0
    );
    if (others === 0) throw new UserError('At least one active administrator is required.');
  }
}
