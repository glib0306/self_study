import { Db } from '../db/database';
import { TeacherAccount } from '../../shared/domain';

/** File dialogs are abstracted so the self-test can script them. */
export interface Dialogs {
  openFiles(options: { title: string; filters: Array<{ name: string; extensions: string[] }>; multiple: boolean }): Promise<string[]>;
  saveFile(options: { title: string; defaultPath: string; filters: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
}

/** Small secrets (face templates) encrypted with Windows DPAPI through Electron safeStorage. */
export interface SecretBox {
  available(): boolean;
  protect(plain: Buffer): string;
  unprotect(stored: string): Buffer;
}

export interface Ctx {
  db: Db;
  dialogs: Dialogs;
  secrets: SecretBox;
  appVersion: string;
  /** The signed-in teacher, null before sign-in. */
  teacher: TeacherAccount | null;
}

/** Appends an entry to the audit log. */
export function audit(ctx: Ctx, action: string, entityType: string, entityId: string | null, detail = ''): void {
  ctx.db.run('INSERT INTO audit_log (at, username, action, entity_type, entity_id, detail) VALUES (:at, :u, :a, :t, :e, :d)', {
    at: new Date().toISOString(),
    u: ctx.teacher ? ctx.teacher.username : 'system',
    a: action,
    t: entityType,
    e: entityId,
    d: detail.slice(0, 1000)
  });
}
