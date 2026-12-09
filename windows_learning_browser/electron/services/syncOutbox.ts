/**
 * Synchronisation outbox (SRS 7.4, format in shared/syncfile.ts).
 *
 * Every change the QR License Generator must learn about is appended here by
 * the service that makes the change, inside the same database transaction, so
 * a crash can never keep the change but lose its outbox row (or the reverse).
 * Rows are exported to .slspsync files (services/sync.ts) and marked
 * exported_at; nothing is deleted, so "Export all again" can rebuild a lost file.
 *
 * Payload shapes are those documented in shared/syncfile.ts and written by the
 * Android app (data/SyncOutbox.java callers). They never contain password
 * hashes, face data, license numbers, license tokens or content keys.
 */
import { SyncEntity } from '../../shared/syncfile';
import { nowIso } from '../util/common';
import { Ctx } from './context';

export function recordChange(ctx: Ctx, entity: SyncEntity, entityId: string, op: string, payload: Record<string, unknown> | null, studentId: string | null): void {
  ctx.db.run('INSERT INTO sync_outbox (entity, entity_id, op, payload, student_id, created_at) VALUES (:e, :id, :op, :p, :s, :now)', {
    e: entity,
    id: entityId,
    op,
    p: JSON.stringify(payload || {}),
    s: studentId,
    now: nowIso()
  });
}

/** student create/update: { id, username, displayName, updatedAt }. */
export function studentPayload(s: { id: string; username: string; displayName: string }): Record<string, unknown> {
  return { id: s.id, username: s.username, displayName: s.displayName, updatedAt: nowIso() };
}

/** progress upsert; entityId = studentId + ':' + sectionId. */
export function recordProgress(ctx: Ctx, studentId: string, courseId: string, sectionId: string, status: 'not_started' | 'in_progress' | 'completed', completedAt: string | null): void {
  recordChange(ctx, 'progress', studentId + ':' + sectionId, 'upsert', { courseId, sectionId, status, completedAt }, studentId);
}

/** license deactivate: { courseId, deviceId }; entityId = license id. */
export function recordLicenseDeactivated(ctx: Ctx, licenseId: string, courseId: string): void {
  recordChange(ctx, 'license', licenseId, 'deactivate', { courseId, deviceId: ctx.machineId }, ctx.student ? ctx.student.id : null);
}
