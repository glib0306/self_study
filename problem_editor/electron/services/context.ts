import { Db } from '../db/database';
import { StoragePaths, User } from '../../shared/domain';

/** File dialogs are abstracted so services can be tested without Electron. */
export interface Dialogs {
  openFiles(options: { title: string; filters: Array<{ name: string; extensions: string[] }>; multiple: boolean }): Promise<string[]>;
  saveFile(options: { title: string; defaultPath: string; filters: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
  openDirectory(options: { title: string; defaultPath?: string }): Promise<string | null>;
}

export interface Session {
  user: User | null;
}

export interface Ctx {
  db: Db;
  paths: StoragePaths;
  userDataDir: string;
  appVersion: string;
  session: Session;
  dialogs: Dialogs;
  /** Sends an event to the renderer (e.g. build progress). */
  emit(event: string, payload: unknown): void;
}

export function currentUsername(ctx: Ctx): string {
  return ctx.session.user ? ctx.session.user.username : 'system';
}

/** Appends an entry to the audit log (SRS 10: audit logging). */
export function audit(ctx: Ctx, action: string, entityType: string, entityId: string | null, detail = ''): void {
  ctx.db.run(
    'INSERT INTO audit_log (at, username, action, entity_type, entity_id, detail) VALUES (:at, :u, :a, :t, :e, :d)',
    { at: new Date().toISOString(), u: currentUsername(ctx), a: action, t: entityType, e: entityId, d: detail.slice(0, 1000) }
  );
}
