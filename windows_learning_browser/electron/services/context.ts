import { Db } from '../db/database';
import { StudentAccount } from '../../shared/browser';

/** File dialogs are abstracted so services can be tested without Electron. */
export interface Dialogs {
  openFiles(options: { title: string; filters: Array<{ name: string; extensions: string[] }>; multiple: boolean }): Promise<string[]>;
  saveFile(options: { title: string; defaultPath: string; filters: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
  openDirectory(options: { title: string; defaultPath?: string }): Promise<string | null>;
}

/**
 * Protects small secrets (content keys, face templates, the database key) with
 * the operating system: Windows DPAPI through Electron's safeStorage, bound to
 * the signed-in Windows user.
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
  machineId: string;
  student: StudentAccount | null;
  dialogs: Dialogs;
  secrets: SecretBox;
  /** Sends an event to the renderer. */
  emit(event: string, payload: unknown): void;
}

export function currentUsername(ctx: Ctx): string {
  return ctx.student ? ctx.student.username : 'system';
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

/** Records an entry for the student's "Recent Activities" list. */
export function activity(ctx: Ctx, kind: string, title: string, detail = ''): void {
  ctx.db.run('INSERT INTO activities (student_id, at, kind, title, detail) VALUES (:s, :at, :k, :t, :d)', {
    s: ctx.student ? ctx.student.id : null,
    at: new Date().toISOString(),
    k: kind,
    t: title.slice(0, 200),
    d: detail.slice(0, 300)
  });
}
