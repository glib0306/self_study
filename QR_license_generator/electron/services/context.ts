import { AdminUser, Permission, ROLE_PERMISSIONS } from '../../shared/generator';
import { Db } from '../db/database';
import { UserError } from '../util/common';

/** File dialogs are abstracted so services can be tested without Electron. */
export interface Dialogs {
  openFiles(options: { title: string; filters: Array<{ name: string; extensions: string[] }>; multiple: boolean }): Promise<string[]>;
  saveFile(options: { title: string; defaultPath: string; filters: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
  openDirectory(options: { title: string; defaultPath?: string }): Promise<string | null>;
}

/**
 * Protects secrets (issuer and escrow private keys, course content keys, the
 * database key) with Windows DPAPI through Electron's safeStorage.
 */
export interface SecretBox {
  available(): boolean;
  protect(plain: Buffer): string;
  unprotect(stored: string): Buffer;
}

export interface Ctx {
  db: Db;
  userDataDir: string;
  appVersion: string;
  user: AdminUser | null;
  dialogs: Dialogs;
  secrets: SecretBox;
}

export function currentUsername(ctx: Ctx): string {
  return ctx.user ? ctx.user.username : 'system';
}

export function requireUser(ctx: Ctx): AdminUser {
  if (!ctx.user) throw new UserError('Please sign in first.');
  return ctx.user;
}

export function can(ctx: Ctx, permission: Permission): boolean {
  return !!ctx.user && ROLE_PERMISSIONS[ctx.user.role].indexOf(permission) >= 0;
}

export function requirePermission(ctx: Ctx, permission: Permission): void {
  requireUser(ctx);
  if (!can(ctx, permission)) throw new UserError('Your role does not allow this action.');
}

/** Appends an entry to the audit log (SRS 10: audit logging). */
export function audit(ctx: Ctx, action: string, entityType: string, entityId: string | null, detail = ''): void {
  ctx.db.run('INSERT INTO audit_log (at, username, action, entity_type, entity_id, detail) VALUES (:at, :u, :a, :t, :e, :d)', {
    at: new Date().toISOString(),
    u: currentUsername(ctx),
    a: action,
    t: entityType,
    e: entityId,
    d: detail.slice(0, 1000)
  });
}

/** Records a license operation for "Recent License Activities" and the activity report. */
export function activity(ctx: Ctx, operation: string, courseTitle: string, licenseNumber: string, detail = ''): void {
  ctx.db.run('INSERT INTO activities (at, username, operation, course_title, license_number, detail) VALUES (:at, :u, :o, :c, :n, :d)', {
    at: new Date().toISOString(),
    u: currentUsername(ctx),
    o: operation,
    c: courseTitle.slice(0, 200),
    n: licenseNumber,
    d: detail.slice(0, 300)
  });
}
