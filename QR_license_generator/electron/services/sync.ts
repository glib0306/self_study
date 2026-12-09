/**
 * Offline synchronisation by file exchange (SRS 7.4; SRS 8.4 "track license
 * usage", "revoke licenses"). The normative formats and conflict rules are in
 * shared/syncfile.ts; this service implements the generator's side:
 *
 *  - importFiles: .slspsync files written by the Learning Explorers (Windows,
 *    Android). Every file is validated as untrusted input (size, format,
 *    version, entity/op whitelist, field types and lengths) and applied in one
 *    database transaction, at most once per (deviceId, changeId).
 *  - exportStatus: the signed .slspstatus file that tells devices which
 *    licenses are revoked / deactivated / active again.
 *
 * License reports from devices are recorded as usage and activities only; the
 * generator's license status stays authoritative.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ReportOptions, StatusExportResult, SyncedStudent, SyncImportSummary } from '../../shared/generator';
import {
  MAX_SYNC_FILE_BYTES,
  STATUS_FILE_EXTENSION,
  STATUS_FILE_FORMAT,
  STATUS_FILE_VERSION,
  StatusFile,
  StatusFileBody,
  StatusFileEntry,
  SYNC_ENTITIES,
  SYNC_FILE_EXTENSION,
  SYNC_FILE_FORMAT,
  SYNC_FILE_VERSION,
  SYNC_OPS,
  SyncEntity,
  SyncPlatform
} from '../../shared/syncfile';
import { base64url, fromBase64url, localDateTime, nowIso, parseJson, UserError } from '../util/common';
import { activity, audit, Ctx, requirePermission } from './context';
import { KeyService } from './keys';
import { p256Point, p256Spki, sign, verify, verifyDeviceSignature, verifyIssuerCertificate } from './pauCrypto';
import { normalizeDeviceId, StudentService } from './students';

/** A change that is refused; the reason is shown in the import summary. */
class Reject extends Error {}

const MAX_FILES_PER_IMPORT = 50;
const MAX_CHANGES_PER_FILE = 500000;
const MAX_PAYLOAD_CHARS = 256 * 1024;
const MAX_ID = 128;
const MAX_REASONS = 8;
const PLATFORMS: SyncPlatform[] = ['windows', 'android'];
const PROGRESS_RANK: Record<string, number> = { not_started: 0, in_progress: 1, completed: 2 };
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/* ---------------- field validation (payloads are untrusted) ---------------- */

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function text(v: unknown, field: string, min: number, max: number): string {
  if (typeof v !== 'string') throw new Reject(field + ' must be text');
  if (v.length < min) throw new Reject(field + ' is missing');
  if (v.length > max) throw new Reject(field + ' is too long');
  return v;
}

/** An identifier: 1-128 characters, no control characters. */
function ident(v: unknown, field: string): string {
  const s = text(v, field, 1, MAX_ID);
  if (CONTROL.test(s) || s.trim() !== s) throw new Reject(field + ' is not a valid identifier');
  return s;
}

function optIdent(v: unknown, field: string): string | null {
  return v === null || v === undefined ? null : ident(v, field);
}

/** An ISO-8601 time, normalised to UTC "YYYY-MM-DDTHH:mm:ss.sssZ" so times compare as text. */
function time(v: unknown, field: string): string {
  if (typeof v !== 'string' || v.length > 40 || !ISO_TIME.test(v)) throw new Reject(field + ' is not an ISO-8601 time');
  const d = new Date(v);
  if (isNaN(d.getTime())) throw new Reject(field + ' is not a valid time');
  return d.toISOString();
}

function optTime(v: unknown, field: string): string | null {
  return v === null || v === undefined ? null : time(v, field);
}

function num(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== 'number' || !isFinite(v) || v < min || v > max) throw new Reject(field + ' must be a number between ' + min + ' and ' + max);
  return v;
}

function int(v: unknown, field: string, min: number, max: number): number {
  const n = num(v, field, min, max);
  if (Math.floor(n) !== n) throw new Reject(field + ' must be a whole number');
  return n;
}

function bool(v: unknown, field: string): boolean {
  if (typeof v !== 'boolean') throw new Reject(field + ' must be true or false');
  return v;
}

function oneOf<T extends string>(v: unknown, field: string, values: T[]): T {
  if (typeof v !== 'string' || values.indexOf(v as T) < 0) throw new Reject(field + ' must be one of ' + values.join(', '));
  return v as T;
}

/* ---------------- parsed file ---------------- */

interface Change {
  changeId: number;
  entity: SyncEntity;
  entityId: string;
  op: string;
  payload: Record<string, unknown>;
  studentId: string | null;
  createdAt: string;
}

interface ParsedFile {
  platform: SyncPlatform;
  deviceId: string;
  deviceName: string;
  appVersion: string;
  exportedAt: string;
  /** The device signing key (raw P-256 point) that signed the file. */
  signKey: Buffer;
  /** Valid changes in changeId order, and the reasons for invalid ones. */
  changes: Change[];
  invalid: Array<{ changeId: number | null; reason: string }>;
}

/** Validates the envelope (whole file refused) and every change (only that change refused). */
export function parseSyncFile(raw: string): ParsedFile {
  let data: unknown;
  try {
    data = JSON.parse(raw.replace(/^﻿/, ''));
  } catch (e) {
    throw new UserError('The file is not a Learning Explorer sync file (not JSON).');
  }
  if (!isObject(data) || data.format !== SYNC_FILE_FORMAT) throw new UserError('The file is not a Learning Explorer sync file.');
  if (data.formatVersion === 1)
    throw new UserError('This sync file was made by an older Learning Explorer that does not sign its sync files, so it cannot be trusted. Update Learning Explorer on that device, then export the sync file again.');
  if (data.formatVersion !== SYNC_FILE_VERSION) throw new UserError('Unsupported sync file version ' + String(data.formatVersion).slice(0, 10) + '; update the QR License Number Generator.');
  // Signed envelope (shared/syncfile.ts SignedSyncFile): the body must be signed by the device key in the envelope.
  if (typeof data.deviceKey !== 'string' || typeof data.body !== 'string' || typeof data.signature !== 'string' || data.deviceKey.length > 100 || data.signature.length > 200)
    throw new UserError('The sync file is damaged: the signature is missing.');
  let signKey: Buffer;
  try {
    signKey = p256Point(p256Spki(fromBase64url(data.deviceKey)));
  } catch (e) {
    throw new UserError('The sync file has an invalid device key.');
  }
  const bodyBytes = fromBase64url(data.body);
  if (!verifyDeviceSignature(bodyBytes, fromBase64url(data.signature), signKey)) throw new UserError('The sync file signature is invalid: the file was changed after the device exported it.');
  const outerDevice = data.deviceId;
  try {
    data = JSON.parse(bodyBytes.toString('utf8'));
  } catch (e) {
    throw new UserError('The sync file is damaged (the signed content is not JSON).');
  }
  if (!isObject(data) || data.format !== SYNC_FILE_FORMAT || data.formatVersion !== SYNC_FILE_VERSION) throw new UserError('The sync file is damaged (the signed content is not a sync file).');
  if (data.deviceId !== outerDevice) throw new UserError('The sync file is damaged: the device ID of the signed content differs.');
  let deviceId: string;
  try {
    deviceId = normalizeDeviceId(data.deviceId);
  } catch (e) {
    throw new UserError('The sync file has an invalid device ID.');
  }
  let envelope: Pick<ParsedFile, 'platform' | 'deviceName' | 'appVersion' | 'exportedAt'>;
  try {
    envelope = {
      platform: oneOf<SyncPlatform>(data.platform, 'platform', PLATFORMS),
      deviceName: text(data.deviceName === undefined ? '' : data.deviceName, 'deviceName', 0, 120).split('').map((ch) => (CONTROL.test(ch) ? ' ' : ch)).join('').trim(),
      appVersion: text(data.appVersion === undefined ? '' : data.appVersion, 'appVersion', 0, 40),
      exportedAt: time(data.exportedAt, 'exportedAt')
    };
  } catch (e) {
    throw new UserError('The sync file is damaged: ' + (e as Error).message + '.');
  }
  if (!Array.isArray(data.changes)) throw new UserError('The sync file is damaged: changes are missing.');
  if (data.changes.length > MAX_CHANGES_PER_FILE) throw new UserError('The sync file has too many changes.');
  const changes: Change[] = [];
  const invalid: ParsedFile['invalid'] = [];
  data.changes.forEach((c: unknown, i: number) => {
    const changeId = isObject(c) && typeof c.changeId === 'number' && Number.isSafeInteger(c.changeId) && c.changeId > 0 ? c.changeId : null;
    try {
      if (!isObject(c)) throw new Reject('change ' + (i + 1) + ' is not an object');
      if (changeId === null) throw new Reject('change ' + (i + 1) + ' has no valid changeId');
      const entity = oneOf<SyncEntity>(c.entity, 'entity', SYNC_ENTITIES);
      const op = oneOf<string>(c.op, entity + ' op', SYNC_OPS[entity]);
      if (!isObject(c.payload)) throw new Reject('payload must be an object');
      if (JSON.stringify(c.payload).length > MAX_PAYLOAD_CHARS) throw new Reject('payload is too large');
      changes.push({ changeId, entity, entityId: ident(c.entityId, 'entityId'), op, payload: c.payload, studentId: optIdent(c.studentId, 'studentId'), createdAt: time(c.createdAt, 'createdAt') });
    } catch (e) {
      if (!(e instanceof Reject)) throw e;
      invalid.push({ changeId, reason: e.message });
    }
  });
  changes.sort((a, b) => a.changeId - b.changeId);
  return Object.assign({ deviceId, changes, invalid, signKey }, envelope);
}

/* ---------------- device-side check of a status file ---------------- */

/**
 * Checks a .slspstatus file the way a Learning Explorer does (shared/syncfile.ts):
 * certificate signed by a trusted publisher, body signed by the certificate's
 * key, entries outside the certificate's course scope dropped.
 */
export function readStatusFile(raw: string, publisherDer: Buffer): { body: StatusFileBody; issuerName: string } {
  const f = parseJson<StatusFile | null>(raw.replace(/^﻿/, ''), null);
  if (!f || f.format !== STATUS_FILE_FORMAT || f.formatVersion !== STATUS_FILE_VERSION || typeof f.body !== 'string' || typeof f.signature !== 'string' || typeof f.certificate !== 'string')
    throw new UserError('The file is not a license status file.');
  const cert = verifyIssuerCertificate(f.certificate, publisherDer);
  const bytes = fromBase64url(f.body);
  if (!verify(bytes, Buffer.from(f.signature, 'base64'), Buffer.from(cert.key, 'base64'))) throw new UserError('The license status file signature is invalid.');
  const body = parseJson<StatusFileBody | null>(bytes.toString('utf8'), null);
  if (!body || !Array.isArray(body.licenses)) throw new UserError('The license status file is damaged.');
  body.licenses = body.licenses.filter((e) => !cert.c || cert.c.indexOf(e.courseId) >= 0);
  return { body, issuerName: cert.name };
}

/* ---------------- service ---------------- */

interface FileCounts {
  applied: number;
  duplicates: number;
  ignored: number;
  rejected: number;
  students: number;
  results: number;
}

export class SyncService {
  constructor(private ctx: Ctx, private keys: KeyService, private students: StudentService) {}

  /* ---------- import ---------- */

  async importFiles(files?: string[]): Promise<SyncImportSummary | null> {
    requirePermission(this.ctx, 'licenses');
    if (!files) {
      files = await this.ctx.dialogs.openFiles({ title: 'Import sync files from Learning Explorers', filters: [{ name: 'Sync files', extensions: [SYNC_FILE_EXTENSION.slice(1)] }], multiple: true });
      if (!files.length) return null;
    }
    if (files.length > MAX_FILES_PER_IMPORT) throw new UserError('Import at most ' + MAX_FILES_PER_IMPORT + ' sync files at a time.');
    const summary: SyncImportSummary = { files: files.length, filesFailed: 0, applied: 0, duplicates: 0, ignored: 0, rejected: 0, reasons: [], students: 0, results: 0, devices: [], blockedDevices: [], perFile: [] };
    const reason = (s: string) => {
      if (summary.reasons.length < MAX_REASONS) summary.reasons.push(s);
    };
    for (const file of files) {
      const name = path.basename(String(file));
      let deviceId: string | null = null;
      try {
        const stat = fs.statSync(file);
        if (!stat.isFile()) throw new UserError('Not a file.');
        if (stat.size > MAX_SYNC_FILE_BYTES) throw new UserError('The file is larger than ' + Math.round(MAX_SYNC_FILE_BYTES / 1048576) + ' MB.');
        const parsed = parseSyncFile(fs.readFileSync(file, 'utf8'));
        deviceId = parsed.deviceId;
        const counts = this.ctx.db.tx(() => this.applyFile(parsed, (r) => reason(name + ': ' + r)));
        if (counts.blocked && summary.blockedDevices.indexOf(parsed.deviceId) < 0) summary.blockedDevices.push(parsed.deviceId);
        if (summary.devices.indexOf(parsed.deviceId) < 0) summary.devices.push(parsed.deviceId);
        (['applied', 'duplicates', 'ignored', 'rejected', 'students', 'results'] as Array<keyof FileCounts>).forEach((k) => (summary[k] += counts[k]));
        const line = counts.applied + ' applied, ' + counts.duplicates + ' already imported, ' + counts.ignored + ' superseded, ' + counts.rejected + ' rejected';
        summary.perFile.push({ file: name, deviceId, ok: true, message: line, applied: counts.applied, duplicates: counts.duplicates, ignored: counts.ignored, rejected: counts.rejected });
        audit(this.ctx, 'import', 'sync_file', parsed.deviceId, name + ' (' + parsed.platform + '): ' + line + (counts.blocked ? '; device is blocked' : ''));
        activity(this.ctx, 'Sync File Imported', '', '', parsed.deviceId + (parsed.deviceName ? ' (' + parsed.deviceName + ')' : '') + ': ' + line);
      } catch (e) {
        const message = e instanceof UserError ? e.message : 'The file could not be imported: ' + (e as Error).message;
        summary.filesFailed += 1;
        reason(name + ': ' + message);
        summary.perFile.push({ file: name, deviceId, ok: false, message, applied: 0, duplicates: 0, ignored: 0, rejected: 0 });
        audit(this.ctx, 'import_failed', 'sync_file', deviceId, name + ': ' + message);
      }
    }
    return summary;
  }

  /** Applies one parsed file; runs inside the file's transaction. */
  private applyFile(f: ParsedFile, reject: (reason: string) => void): FileCounts & { blocked: boolean } {
    const counts = { applied: 0, duplicates: 0, ignored: 0, rejected: 0, students: 0, results: 0, blocked: false };
    counts.blocked = this.students.recordSyncDevice(f.deviceId, f.platform, f.deviceName).blocked;
    // Trust on first use: the device's signing key must be the one registered
    // from its purchase request or first sync file (the whole file is refused otherwise).
    this.students.registerDeviceKeys(f.deviceId, null, f.signKey);
    const now = nowIso();
    const record = (c: { changeId: number; entity: string; entityId: string }, outcome: 'applied' | 'ignored' | 'rejected', why = '') =>
      this.ctx.db.run('INSERT INTO sync_applied (device_id, change_id, entity, entity_id, outcome, reason, applied_at) VALUES (:d, :c, :e, :i, :o, :r, :now)', {
        d: f.deviceId,
        c: c.changeId,
        e: c.entity.slice(0, 20),
        i: c.entityId.slice(0, MAX_ID),
        o: outcome,
        r: why.slice(0, 300),
        now
      });
    const seen = (changeId: number) => !!this.ctx.db.scalar('SELECT 1 FROM sync_applied WHERE device_id = :d AND change_id = :c', { d: f.deviceId, c: changeId });

    // Structurally invalid changes: rejected; remembered when they have a change id.
    f.invalid.forEach((x) => {
      if (x.changeId !== null && seen(x.changeId)) {
        counts.duplicates += 1;
        return;
      }
      counts.rejected += 1;
      reject((x.changeId !== null ? '#' + x.changeId + ' ' : '') + x.reason);
      if (x.changeId !== null) record({ changeId: x.changeId, entity: '?', entityId: '?' }, 'rejected', x.reason);
    });
    for (const c of f.changes) {
      if (seen(c.changeId)) {
        counts.duplicates += 1;
        continue;
      }
      let outcome: 'applied' | 'ignored';
      try {
        outcome = this.applyChange(f, c, counts);
      } catch (e) {
        if (!(e instanceof Reject)) throw e;
        counts.rejected += 1;
        reject('#' + c.changeId + ' ' + c.entity + ' ' + c.op + ': ' + e.message);
        record(c, 'rejected', e.message);
        continue;
      }
      counts[outcome] += 1;
      record(c, outcome);
    }
    return counts;
  }

  /** Validates (before any write) and applies one change by the rules of shared/syncfile.ts. */
  private applyChange(f: ParsedFile, c: Change, counts: FileCounts): 'applied' | 'ignored' {
    const p = c.payload;
    const now = nowIso();
    switch (c.entity) {
      case 'student': {
        let fields: { username: string; displayName: string; updatedAt: string } | null = null;
        if (c.op !== 'delete') {
          if (ident(p.id, 'id') !== c.entityId) throw new Reject('payload id differs from entityId');
          fields = { username: ident(p.username, 'username'), displayName: text(p.displayName, 'displayName', 0, 120), updatedAt: time(p.updatedAt, 'updatedAt') };
        }
        const updatedAt = fields ? fields.updatedAt : c.createdAt;
        const existing = this.ctx.db.get<{ deviceId: string; updatedAt: string }>('SELECT device_id AS deviceId, updated_at AS updatedAt FROM sync_students WHERE id = :id', { id: c.entityId });
        if (existing && existing.deviceId.toUpperCase() !== f.deviceId) throw new Reject('the student belongs to device ' + existing.deviceId);
        // Last writer wins by updatedAt (a tie goes to the later change of the device).
        if (existing && updatedAt < existing.updatedAt) return 'ignored';
        if (!existing)
          this.ctx.db.run(
            'INSERT INTO sync_students (id, device_id, username, display_name, updated_at, deleted, first_synced_at, last_synced_at) VALUES (:id, :d, :u, :n, :at, :del, :now, :now)',
            { id: c.entityId, d: f.deviceId, u: fields ? fields.username : '', n: fields ? fields.displayName : '', at: updatedAt, del: fields ? 0 : 1, now }
          );
        else if (fields)
          this.ctx.db.run('UPDATE sync_students SET username = :u, display_name = :n, updated_at = :at, deleted = 0, last_synced_at = :now WHERE id = :id', {
            u: fields.username,
            n: fields.displayName,
            at: updatedAt,
            now,
            id: c.entityId
          });
        else this.ctx.db.run('UPDATE sync_students SET deleted = 1, updated_at = :at, last_synced_at = :now WHERE id = :id', { at: updatedAt, now, id: c.entityId });
        counts.students += 1;
        return 'applied';
      }
      case 'license': {
        const courseId = ident(p.courseId, 'courseId');
        let reportedDevice: string;
        try {
          reportedDevice = normalizeDeviceId(p.deviceId);
        } catch (e) {
          throw new Reject('deviceId is invalid');
        }
        if (reportedDevice !== f.deviceId) throw new Reject('the license was reported for another device');
        const activate = c.op === 'activate';
        const extra = activate
          ? { packageId: optIdent(p.packageId, 'packageId'), type: oneOf<string>(p.type, 'type', ['m', 'f']), activatedAt: time(p.activatedAt, 'activatedAt') }
          : null;
        const existing = this.ctx.db.get<{ last: number }>('SELECT last_change_id AS last FROM license_usage WHERE license_id = :l AND device_id = :d', { l: c.entityId, d: f.deviceId });
        // An older report (e.g. from an older file imported later) does not undo a newer one.
        if (existing && Number(existing.last) > c.changeId) return 'ignored';
        if (extra)
          this.ctx.db.run(
            'INSERT INTO license_usage (license_id, device_id, course_id, package_id, type, student_id, active, activated_at, deactivated_at, last_change_id, updated_at) ' +
              'VALUES (:l, :d, :c, :p, :t, :s, 1, :at, NULL, :ch, :u) ON CONFLICT (license_id, device_id) DO UPDATE SET ' +
              'course_id = :c, package_id = COALESCE(:p, package_id), type = :t, student_id = COALESCE(:s, student_id), active = 1, activated_at = :at, last_change_id = :ch, updated_at = :u',
            { l: c.entityId, d: f.deviceId, c: courseId, p: extra.packageId, t: extra.type, s: c.studentId, at: extra.activatedAt, ch: c.changeId, u: c.createdAt }
          );
        else
          this.ctx.db.run(
            'INSERT INTO license_usage (license_id, device_id, course_id, student_id, active, deactivated_at, last_change_id, updated_at) VALUES (:l, :d, :c, :s, 0, :at, :ch, :at) ' +
              'ON CONFLICT (license_id, device_id) DO UPDATE SET active = 0, deactivated_at = :at, student_id = COALESCE(:s, student_id), last_change_id = :ch, updated_at = :at',
            { l: c.entityId, d: f.deviceId, c: courseId, s: c.studentId, at: c.createdAt, ch: c.changeId }
          );
        // Recorded as an activity only: the generator's license status is authoritative.
        const lic = this.ctx.db.get<{ number: string; title: string }>('SELECT l.number, p.title FROM licenses l JOIN packages p ON p.id = l.package_id WHERE l.id = :id', { id: c.entityId });
        const title = lic ? lic.title : String(this.ctx.db.scalar('SELECT title FROM packages WHERE course_id = :c ORDER BY imported_at DESC LIMIT 1', { c: courseId }) || courseId);
        activity(
          this.ctx,
          activate ? 'Activated on device' : 'Deactivated on device',
          title,
          lic ? lic.number : '',
          f.deviceId + ' · ' + localDateTime(extra ? extra.activatedAt : c.createdAt) + (lic ? '' : ' · license ' + c.entityId + ' is not in this generator')
        );
        return 'applied';
      }
      case 'progress': {
        const courseId = ident(p.courseId, 'courseId');
        const sectionId = ident(p.sectionId, 'sectionId');
        const status = oneOf<string>(p.status, 'status', ['not_started', 'in_progress', 'completed']);
        const completedAt = optTime(p.completedAt, 'completedAt');
        const suffix = ':' + sectionId;
        if (c.entityId.length <= suffix.length || c.entityId.slice(-suffix.length) !== suffix) throw new Reject('entityId must be studentId:sectionId');
        const studentId = c.entityId.slice(0, -suffix.length);
        if (c.studentId && c.studentId !== studentId) throw new Reject('studentId differs from entityId');
        const existing = this.ctx.db.get<{ status: string; completedAt: string | null; updatedAt: string }>(
          'SELECT status, completed_at AS completedAt, updated_at AS updatedAt FROM sync_progress WHERE student_id = :s AND section_id = :sec',
          { s: studentId, sec: sectionId }
        );
        if (!existing) {
          this.ctx.db.run(
            'INSERT INTO sync_progress (student_id, section_id, course_id, device_id, status, completed_at, updated_at) VALUES (:s, :sec, :c, :d, :st, :ca, :u)',
            { s: studentId, sec: sectionId, c: courseId, d: f.deviceId, st: status, ca: completedAt, u: c.createdAt }
          );
          return 'applied';
        }
        // Monotonic: completed > in_progress > not_started; the earliest completedAt is kept.
        const nextStatus = PROGRESS_RANK[status] > PROGRESS_RANK[existing.status] ? status : existing.status;
        const nextCompleted = !existing.completedAt ? completedAt : !completedAt ? existing.completedAt : completedAt < existing.completedAt ? completedAt : existing.completedAt;
        if (nextStatus === existing.status && nextCompleted === existing.completedAt) return 'ignored';
        this.ctx.db.run('UPDATE sync_progress SET status = :st, completed_at = :ca, updated_at = :u WHERE student_id = :s AND section_id = :sec', {
          st: nextStatus,
          ca: nextCompleted,
          u: c.createdAt > existing.updatedAt ? c.createdAt : existing.updatedAt,
          s: studentId,
          sec: sectionId
        });
        return 'applied';
      }
      case 'result': {
        const r = {
          studentKey: text(p.studentId, 'studentId', 1, 200),
          studentName: text(p.studentName, 'studentName', 0, 120),
          courseId: ident(p.courseId, 'courseId'),
          courseTitle: text(p.courseTitle, 'courseTitle', 0, 300),
          assessmentId: ident(p.assessmentId, 'assessmentId'),
          assessmentTitle: text(p.assessmentTitle, 'assessmentTitle', 0, 300),
          score: num(p.score, 'score', -1e9, 1e9),
          totalScore: num(p.totalScore, 'totalScore', 0, 1e9),
          percent: num(p.percent, 'percent', 0, 100),
          passed: bool(p.passed, 'passed'),
          takenAt: time(p.takenAt, 'takenAt')
        };
        ['categoryScores', 'questionFractions'].forEach((k) => {
          if (p[k] !== undefined && p[k] !== null && typeof p[k] !== 'object') throw new Reject(k + ' must be a list or an object');
        });
        // Immutable, keyed by attempt id: repeats are ignored.
        if (this.ctx.db.scalar('SELECT 1 FROM sync_results WHERE attempt_id = :id', { id: c.entityId })) return 'ignored';
        this.ctx.db.run(
          'INSERT INTO sync_results (attempt_id, device_id, student_id, student_key, student_name, course_id, course_title, assessment_id, assessment_title, score, total_score, percent, passed, taken_at, payload_json, imported_at) ' +
            'VALUES (:id, :d, :s, :sk, :sn, :c, :ct, :a, :at, :sc, :ts, :pc, :ps, :tk, :pj, :now)',
          {
            id: c.entityId,
            d: f.deviceId,
            s: c.studentId,
            sk: r.studentKey,
            sn: r.studentName,
            c: r.courseId,
            ct: r.courseTitle,
            a: r.assessmentId,
            at: r.assessmentTitle,
            sc: r.score,
            ts: r.totalScore,
            pc: r.percent,
            ps: r.passed ? 1 : 0,
            tk: r.takenAt,
            pj: JSON.stringify(p),
            now
          }
        );
        counts.results += 1;
        return 'applied';
      }
      case 'score': {
        if (!c.studentId) throw new Reject('studentId is missing');
        const e = {
          seq: int(p.seq, 'seq', 0, 2147483647),
          kind: text(p.kind, 'kind', 1, 40),
          delta: int(p.delta, 'delta', -1e9, 1e9),
          balance: int(p.balance, 'balance', -1e9, 1e9),
          courseId: optIdent(p.courseId, 'courseId'),
          refId: p.refId === null || p.refId === undefined ? null : text(p.refId, 'refId', 0, 200),
          description: text(p.description === undefined ? '' : p.description, 'description', 0, 300),
          at: time(p.at, 'at')
        };
        // Append-only, keyed by event id.
        if (this.ctx.db.scalar('SELECT 1 FROM sync_score_events WHERE id = :id', { id: c.entityId })) return 'ignored';
        this.ctx.db.run(
          'INSERT INTO sync_score_events (id, student_id, device_id, seq, kind, delta, balance, course_id, ref_id, description, at, imported_at) VALUES (:id, :s, :d, :seq, :k, :de, :b, :c, :r, :desc, :at, :now)',
          { id: c.entityId, s: c.studentId, d: f.deviceId, seq: e.seq, k: e.kind, de: e.delta, b: e.balance, c: e.courseId, r: e.refId, desc: e.description, at: e.at, now }
        );
        return 'applied';
      }
      default:
        throw new Reject('unknown entity');
    }
  }

  /* ---------- queries ---------- */

  /** The current learning score: balance of the student's event with the highest seq. */
  learningScore(studentId: string): number | null {
    const v = this.ctx.db.scalar('SELECT balance FROM sync_score_events WHERE student_id = :s ORDER BY seq DESC, at DESC LIMIT 1', { s: studentId });
    return v === undefined || v === null ? null : Number(v);
  }

  syncedStudents(search?: string): SyncedStudent[] {
    requirePermission(this.ctx, 'students');
    const q = String(search || '').trim().toLowerCase();
    return this.ctx.db
      .all<Omit<SyncedStudent, 'deleted'> & { deleted: number }>(
        'SELECT s.id, s.device_id AS deviceId, COALESCE(d.platform, \'\') AS platform, s.username, s.display_name AS displayName, s.updated_at AS updatedAt, s.deleted, s.last_synced_at AS lastSyncedAt, ' +
          '(SELECT COUNT(*) FROM sync_results r WHERE r.student_id = s.id) AS results, ' +
          "(SELECT COUNT(*) FROM sync_progress p WHERE p.student_id = s.id AND p.status = 'completed') AS sectionsCompleted, " +
          '(SELECT e.balance FROM sync_score_events e WHERE e.student_id = s.id ORDER BY e.seq DESC, e.at DESC LIMIT 1) AS learningScore ' +
          'FROM sync_students s LEFT JOIN devices d ON d.device_id = s.device_id ORDER BY s.deleted, s.display_name COLLATE NOCASE'
      )
      .map((s): SyncedStudent => ({ ...s, deleted: !!s.deleted }))
      .filter((s) => !q || s.displayName.toLowerCase().indexOf(q) >= 0 || s.username.toLowerCase().indexOf(q) >= 0 || s.deviceId.toLowerCase().indexOf(q) >= 0);
  }

  private courseTitles(): Record<string, string> {
    const out: Record<string, string> = {};
    this.ctx.db.all<{ c: string; t: string }>('SELECT course_id AS c, title AS t FROM packages ORDER BY imported_at').forEach((r) => (out[r.c] = r.t));
    return out;
  }

  private filters(o: ReportOptions, column: string, since: string | null, until: string | null): { sql: string; params: Record<string, string> } {
    const parts: string[] = [];
    const params: Record<string, string> = {};
    if (since) {
      parts.push(column + ' >= :since');
      params.since = since;
    }
    if (until) {
      parts.push(column + ' < :until');
      params.until = until;
    }
    if (o.packageId) {
      parts.push('x.course_id = (SELECT course_id FROM packages WHERE id = :pkg)');
      params.pkg = o.packageId;
    }
    return { sql: parts.length ? ' WHERE ' + parts.join(' AND ') : '', params };
  }

  /** "Learning results (synced)": one row per submitted attempt. */
  resultsReport(o: ReportOptions, since: string | null, until: string | null): { columns: string[]; rows: Array<Array<string | number>> } {
    const w = this.filters(o, 'x.taken_at', since, until);
    const titles = this.courseTitles();
    const rows = this.ctx.db.all<{ studentName: string; username: string | null; deviceId: string; courseId: string; courseTitle: string; assessmentTitle: string; score: number; totalScore: number; percent: number; passed: number; takenAt: string }>(
      'SELECT COALESCE(s.display_name, x.student_name) AS studentName, s.username, x.device_id AS deviceId, x.course_id AS courseId, x.course_title AS courseTitle, x.assessment_title AS assessmentTitle, ' +
        'x.score, x.total_score AS totalScore, x.percent, x.passed, x.taken_at AS takenAt FROM sync_results x LEFT JOIN sync_students s ON s.id = x.student_id' +
        w.sql +
        ' ORDER BY x.taken_at DESC LIMIT 20000',
      w.params
    );
    const round = (n: number) => Math.round(Number(n) * 100) / 100;
    return {
      columns: ['Student', 'Device', 'Course', 'Assessment', 'Score', 'Percent', 'Passed', 'Taken at'],
      rows: rows.map((r) => [
        r.studentName + (r.username ? ' (' + r.username + ')' : ''),
        r.deviceId,
        r.courseTitle || titles[r.courseId] || r.courseId,
        r.assessmentTitle,
        round(r.score) + ' / ' + round(r.totalScore),
        round(r.percent) + '%',
        r.passed ? 'Yes' : 'No',
        localDateTime(r.takenAt)
      ])
    };
  }

  /** "Learning progress (synced)": one row per student and course. */
  progressReport(o: ReportOptions, since: string | null, until: string | null): { columns: string[]; rows: Array<Array<string | number>> } {
    const w = this.filters(o, 'x.updated_at', since, until);
    const titles = this.courseTitles();
    const rows = this.ctx.db.all<{ studentId: string; name: string | null; username: string | null; deviceId: string; courseId: string; completed: number; sections: number; last: string; score: number | null }>(
      'SELECT x.student_id AS studentId, s.display_name AS name, s.username, x.device_id AS deviceId, x.course_id AS courseId, ' +
        "SUM(CASE WHEN x.status = 'completed' THEN 1 ELSE 0 END) AS completed, COUNT(*) AS sections, MAX(x.updated_at) AS last, " +
        '(SELECT e.balance FROM sync_score_events e WHERE e.student_id = x.student_id ORDER BY e.seq DESC, e.at DESC LIMIT 1) AS score ' +
        'FROM sync_progress x LEFT JOIN sync_students s ON s.id = x.student_id' +
        w.sql +
        ' GROUP BY x.student_id, x.course_id ORDER BY last DESC LIMIT 20000',
      w.params
    );
    return {
      columns: ['Student', 'Device', 'Course', 'Sections completed', 'Last update', 'Learning score'],
      rows: rows.map((r) => [
        r.name ? r.name + (r.username ? ' (' + r.username + ')' : '') : r.studentId,
        r.deviceId,
        titles[r.courseId] || r.courseId,
        Number(r.completed) + ' / ' + Number(r.sections),
        localDateTime(r.last),
        r.score === null || r.score === undefined ? '' : Number(r.score)
      ])
    };
  }

  /* ---------- status file ---------- */

  /**
   * Which licenses go into the status file:
   *  - every revoked or deactivated license (the devices block the course), and
   *  - every activated license that was deactivated at some time
   *    (licenses.last_deactivated_at), so devices that applied the earlier
   *    "deactivated" entry unblock it: its updatedAt is newer.
   * Licenses that were never deactivated or revoked are not listed: devices
   * accept them by their signed QR text alone. Each entry carries the
   * license's updated_at, so a device keeps the newest state it has seen and an
   * older file never undoes a newer one. Courses outside the generator
   * certificate's course scope are left out (devices would ignore them).
   */
  statusEntries(scope: string[] | null): { entries: StatusFileEntry[]; outOfScope: number; reactivated: number } {
    const rows = this.ctx.db.all<{ id: string; courseId: string; status: string; validUntil: string | null; reason: string; updatedAt: string }>(
      'SELECT l.id, p.course_id AS courseId, l.status, l.valid_until AS validUntil, l.revoke_reason AS reason, l.updated_at AS updatedAt FROM licenses l JOIN packages p ON p.id = l.package_id ' +
        "WHERE l.status IN ('revoked', 'deactivated') OR (l.status = 'activated' AND l.last_deactivated_at IS NOT NULL) ORDER BY l.updated_at, l.id"
    );
    let outOfScope = 0;
    let reactivated = 0;
    const entries: StatusFileEntry[] = [];
    rows.forEach((r) => {
      if (scope && scope.indexOf(r.courseId) < 0) {
        outOfScope += 1;
        return;
      }
      if (r.status === 'activated') reactivated += 1;
      entries.push({ licenseId: r.id, courseId: r.courseId, status: r.status as StatusFileEntry['status'], validUntil: r.validUntil, reason: r.status === 'revoked' ? r.reason : '', updatedAt: r.updatedAt });
    });
    return { entries, outOfScope, reactivated };
  }

  async exportStatus(target?: string): Promise<StatusExportResult | null> {
    requirePermission(this.ctx, 'licenses');
    const signer = this.keys.statusSigner();
    if (!target) {
      const d = new Date();
      const p = (n: number) => (n < 10 ? '0' : '') + n;
      const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
      const chosen = await this.ctx.dialogs.saveFile({
        title: 'Export license status file for Learning Explorers',
        defaultPath: 'license-status-' + stamp + STATUS_FILE_EXTENSION,
        filters: [{ name: 'License status file', extensions: [STATUS_FILE_EXTENSION.slice(1)] }]
      });
      if (!chosen) return null;
      target = chosen;
    }
    const { entries, outOfScope, reactivated } = this.statusEntries(signer.cert.c);
    const body: StatusFileBody = { issuedAt: nowIso(), issuer: signer.cert.name, licenses: entries };
    const bytes = Buffer.from(JSON.stringify(body), 'utf8');
    const file: StatusFile = { format: STATUS_FILE_FORMAT, formatVersion: STATUS_FILE_VERSION, certificate: signer.certificate, body: base64url(bytes), signature: sign(bytes, signer.key).toString('base64') };
    const text = JSON.stringify(file, null, 2);
    // Self-check with the devices' rules before the file is written.
    const check = readStatusFile(text, this.keys.publisher().der);
    if (check.body.licenses.length !== entries.length) throw new UserError('The license status file failed its self-check.');
    fs.writeFileSync(target, text, 'utf8');
    const result: StatusExportResult = {
      file: target,
      entries: entries.length,
      revoked: entries.filter((e) => e.status === 'revoked').length,
      deactivated: entries.filter((e) => e.status === 'deactivated').length,
      reactivated,
      outOfScope
    };
    audit(this.ctx, 'export', 'license_status', null, path.basename(target) + ': ' + entries.length + ' license(s)' + (outOfScope ? ', ' + outOfScope + ' outside the certificate scope' : ''));
    activity(this.ctx, 'Export License Status', '', '', result.revoked + ' revoked, ' + result.deactivated + ' deactivated, ' + result.reactivated + ' active again');
    return result;
  }
}
