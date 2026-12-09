/**
 * Offline synchronisation by file exchange (SRS 7.4; normative format and
 * conflict rules in shared/syncfile.ts). There is no server:
 *
 *  - Export: pending sync_outbox rows (syncOutbox.ts) are written to a
 *    .slspsync file, signed with this installation's device signing key, that
 *    the administrator imports into the QR License Generator. Rows are marked exported only after the file was written; a
 *    lost file can be rebuilt with "Export all again".
 *  - Import: a .slspstatus file signed by the generator reports the status of
 *    licenses. It is accepted only when its SLSPC1 certificate verifies with a
 *    publisher key this device trusts (the same trust as SLSP2 licenses) and
 *    the body signature verifies with the certificate's key. Entries are applied
 *    per license only when newer than the status already applied, so an older
 *    file never undoes a newer revocation. A revoked/deactivated status blocks
 *    the course (licenses.ts).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StatusImportResult, SyncExportResult, SyncStatus } from '../../shared/browser';
import {
  MAX_SYNC_FILE_BYTES,
  STATUS_FILE_EXTENSION,
  STATUS_FILE_FORMAT,
  STATUS_FILE_VERSION,
  StatusFile,
  StatusFileBody,
  StatusFileEntry,
  statusBlocks,
  SYNC_FILE_EXTENSION,
  SYNC_FILE_FORMAT,
  SYNC_FILE_VERSION,
  SyncChange,
  SyncEntity,
  SignedSyncFile,
  SyncFile,
  syncFileName
} from '../../shared/syncfile';
import { IssuerCertificate } from '../../shared/license';
import { base64url, fromBase64url, nowIso, parseJson, UserError } from '../util/common';
import { audit, Ctx } from './context';
import { LibraryService } from './library';
import { LicenseService } from './licenses';
import { readIssuerCertificate, signWithDevice, verify, verifyIssuerCertificate } from './pauCrypto';
import { SettingsService } from './settings';
import { recordChange } from './syncOutbox';

const MAX_STATUS_FILE_BYTES = 16 * 1024 * 1024;
const STATUSES = ['issued', 'activated', 'deactivated', 'revoked'];

interface OutboxRow {
  id: number;
  entity: SyncEntity;
  entityId: string;
  op: string;
  payload: string;
  studentId: string | null;
  createdAt: string;
}

function deviceName(): string {
  return (process.env.COMPUTERNAME || os.hostname() || 'Windows PC').slice(0, 100);
}

function time(iso: unknown): number {
  const t = typeof iso === 'string' ? new Date(iso).getTime() : NaN;
  return isNaN(t) ? NaN : t;
}

export class SyncService {
  constructor(private ctx: Ctx, private library: LibraryService, private licenses: LicenseService, private settings: SettingsService) {}

  /* ---------------- outbox seeding for databases created before sync existed ---------------- */

  /**
   * Once per database: databases from before version 2 hold students, licenses,
   * progress, results and score events that never went through the outbox.
   * They are queued once (same payload shapes) so the first export carries them.
   */
  seedExistingData(): number {
    if (this.settings.getInternal('syncSeeded')) return 0;
    const db = this.ctx.db;
    let n = 0;
    db.tx(() => {
      if (Number(db.scalar('SELECT COUNT(*) FROM sync_outbox') || 0) === 0) {
        const students = db.all<{ id: string; username: string; displayName: string; createdAt: string }>('SELECT id, username, display_name AS displayName, created_at AS createdAt FROM students ORDER BY created_at');
        const byId: Record<string, { username: string; displayName: string }> = {};
        students.forEach((s) => {
          byId[s.id] = s;
          recordChange(this.ctx, 'student', s.id, 'create', { id: s.id, username: s.username, displayName: s.displayName, updatedAt: nowIso() }, s.id);
          n += 1;
        });
        db.all<{ id: string; courseId: string; packageId: string; type: string; activatedAt: string }>(
          'SELECT id, course_id AS courseId, package_id AS packageId, license_type AS type, activated_at AS activatedAt FROM licenses ORDER BY activated_at'
        ).forEach((l) => {
          recordChange(this.ctx, 'license', l.id, 'activate', { courseId: l.courseId, packageId: l.packageId, deviceId: this.ctx.machineId, type: l.type, activatedAt: l.activatedAt }, null);
          n += 1;
        });
        db.all<{ studentId: string; courseId: string; sectionId: string; status: string; completedAt: string | null }>(
          'SELECT student_id AS studentId, course_id AS courseId, section_id AS sectionId, status, completed_at AS completedAt FROM section_progress ORDER BY first_visited_at'
        ).forEach((p) => {
          recordChange(this.ctx, 'progress', p.studentId + ':' + p.sectionId, 'upsert', { courseId: p.courseId, sectionId: p.sectionId, status: p.status, completedAt: p.completedAt }, p.studentId);
          n += 1;
        });
        db.all<{ id: string; studentId: string; courseId: string; assessmentId: string; score: number | null; totalScore: number | null; percent: number | null; passed: number | null; submittedAt: string | null; startedAt: string; resultJson: string | null }>(
          "SELECT id, student_id AS studentId, course_id AS courseId, assessment_id AS assessmentId, score, total_score AS totalScore, percent, passed, submitted_at AS submittedAt, started_at AS startedAt, result_json AS resultJson FROM exam_attempts WHERE status = 'submitted' ORDER BY submitted_at"
        ).forEach((r) => {
          const s = byId[r.studentId];
          if (!s) return;
          const stored = parseJson<Record<string, unknown>>(r.resultJson, {});
          recordChange(
            this.ctx,
            'result',
            r.id,
            'create',
            {
              studentId: this.ctx.machineId + ':' + s.username,
              studentName: s.displayName,
              courseId: r.courseId,
              courseTitle: stored.courseTitle || '',
              assessmentId: r.assessmentId,
              assessmentTitle: stored.assessmentTitle || '',
              score: r.score || 0,
              totalScore: r.totalScore || 0,
              percent: r.percent || 0,
              passed: !!r.passed,
              categoryScores: stored.categoryScores || [],
              questionFractions: stored.questionFractions || {},
              takenAt: r.submittedAt || r.startedAt
            },
            r.studentId
          );
          n += 1;
        });
        db.all<{ id: string; studentId: string; seq: number; kind: string; delta: number; balance: number; courseId: string | null; refId: string | null; description: string; at: string }>(
          'SELECT id, student_id AS studentId, seq, kind, delta, balance, course_id AS courseId, ref_id AS refId, description, at FROM score_events ORDER BY student_id, seq'
        ).forEach((e) => {
          recordChange(this.ctx, 'score', e.id, 'create', { seq: e.seq, kind: e.kind, delta: e.delta, balance: e.balance, courseId: e.courseId, refId: e.refId, description: e.description, at: e.at }, e.studentId);
          n += 1;
        });
      }
      this.settings.setInternal('syncSeeded', nowIso());
    });
    return n;
  }

  /* ---------------- status ---------------- */

  status(): SyncStatus {
    const last = this.settings.getInternal('syncLastStatusImport');
    return {
      deviceId: this.ctx.machineId,
      deviceName: deviceName(),
      pendingChanges: Number(this.ctx.db.scalar('SELECT COUNT(*) FROM sync_outbox WHERE exported_at IS NULL') || 0),
      totalChanges: Number(this.ctx.db.scalar('SELECT COUNT(*) FROM sync_outbox') || 0),
      lastExportAt: this.settings.getInternal('syncLastExportAt'),
      lastExportFile: this.settings.getInternal('syncLastExportFile'),
      lastStatusImport: last ? parseJson<StatusImportResult | null>(last, null) : null,
      blockedLicenses: this.licenses.list().filter((l) => statusBlocks(l.serverStatus) && (l.state === 'revoked' || l.state === 'deactivated')).length
    };
  }

  /* ---------------- export (.slspsync) ---------------- */

  /** Builds the sync file for the given rows (exported for tests and the dialog flow). */
  buildFile(all: boolean): { file: SyncFile; maxId: number } {
    const rows = this.ctx.db.all<OutboxRow>(
      'SELECT id, entity, entity_id AS entityId, op, payload, student_id AS studentId, created_at AS createdAt FROM sync_outbox' + (all ? '' : ' WHERE exported_at IS NULL') + ' ORDER BY id'
    );
    const changes: SyncChange[] = rows.map((r) => ({
      changeId: r.id,
      entity: r.entity,
      entityId: r.entityId,
      op: r.op,
      payload: parseJson<Record<string, unknown>>(r.payload, {}),
      studentId: r.studentId,
      createdAt: r.createdAt
    }));
    return {
      file: {
        format: SYNC_FILE_FORMAT,
        formatVersion: SYNC_FILE_VERSION,
        platform: 'windows',
        deviceId: this.ctx.machineId,
        deviceName: deviceName(),
        appVersion: this.ctx.appVersion,
        exportedAt: nowIso(),
        changes
      },
      maxId: rows.length ? rows[rows.length - 1].id : 0
    };
  }

  /** The signed envelope written to disk (shared/syncfile.ts SignedSyncFile). */
  sign(file: SyncFile): string {
    const keys = this.licenses.deviceKeys();
    const body = Buffer.from(JSON.stringify(file), 'utf8');
    const envelope: SignedSyncFile = {
      format: SYNC_FILE_FORMAT,
      formatVersion: SYNC_FILE_VERSION,
      deviceId: file.deviceId,
      deviceKey: base64url(keys.signPublic),
      body: base64url(body),
      signature: base64url(signWithDevice(body, keys))
    };
    return JSON.stringify(envelope);
  }

  /**
   * Exports the changes not exported yet (or, with all, every change again) to
   * a .slspsync file chosen by the student. Returns null when cancelled.
   */
  async exportFile(all: boolean): Promise<SyncExportResult | null> {
    const pending = Number(this.ctx.db.scalar('SELECT COUNT(*) FROM sync_outbox' + (all ? '' : ' WHERE exported_at IS NULL')) || 0);
    if (pending === 0) throw new UserError(all ? 'There are no changes to export yet.' : 'There are no new changes to export.');
    const target = await this.ctx.dialogs.saveFile({
      title: 'Export sync file',
      defaultPath: syncFileName(this.ctx.machineId, new Date()),
      filters: [{ name: 'Learning Explorer sync file', extensions: [SYNC_FILE_EXTENSION.slice(1)] }]
    });
    if (!target) return null;
    // Rows are read after the dialog, and marked in the same synchronous run, so a change made meanwhile is not lost.
    const { file, maxId } = this.buildFile(all);
    if (file.changes.length === 0) throw new UserError('There are no new changes to export.');
    const text = this.sign(file);
    if (Buffer.byteLength(text, 'utf8') > MAX_SYNC_FILE_BYTES) throw new UserError('The sync file would be too large. Export more often.');
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, target);
    const now = nowIso();
    this.ctx.db.tx(() => {
      this.ctx.db.run('UPDATE sync_outbox SET exported_at = :now WHERE id <= :max AND exported_at IS NULL', { now, max: maxId });
      this.settings.setInternal('syncLastExportAt', now);
      this.settings.setInternal('syncLastExportFile', path.basename(target));
    });
    audit(this.ctx, all ? 'sync_export_all' : 'sync_export', 'sync', null, file.changes.length + ' changes, ' + path.basename(target));
    return { file: target, changes: file.changes.length, all };
  }

  /* ---------------- import (.slspstatus) ---------------- */

  async importStatusDialog(): Promise<StatusImportResult | null> {
    const files = await this.ctx.dialogs.openFiles({
      title: 'Import license status file',
      filters: [{ name: 'License status file', extensions: [STATUS_FILE_EXTENSION.slice(1)] }],
      multiple: false
    });
    return files.length ? this.importStatusFile(files[0]) : null;
  }

  /** Verifies the envelope (certificate chain, signature) and returns the certificate and body. */
  private openStatusFile(file: string): { cert: IssuerCertificate; body: StatusFileBody } {
    if (fs.statSync(file).size > MAX_STATUS_FILE_BYTES) throw new UserError('The file is too large.');
    const env = parseJson<StatusFile | null>(fs.readFileSync(file, 'utf8'), null);
    if (!env || env.format !== STATUS_FILE_FORMAT || typeof env.certificate !== 'string' || typeof env.body !== 'string' || typeof env.signature !== 'string')
      throw new UserError('This is not a license status file.');
    if (env.formatVersion !== STATUS_FILE_VERSION) throw new UserError('This license status file was made by a newer version of the QR License Generator.');
    const issuer = readIssuerCertificate(env.certificate).cert;
    const publisher = this.library.trustedKeys().filter((k) => !!issuer && k.fingerprint === issuer.iss)[0];
    if (!publisher) throw new UserError('The license status file was not issued by a trusted license generator.');
    const cert = verifyIssuerCertificate(env.certificate, publisher.der);
    const bytes = fromBase64url(env.body);
    if (!verify(bytes, Buffer.from(env.signature, 'base64'), Buffer.from(cert.key, 'base64'))) throw new UserError('The license status file signature is invalid. The file was modified or damaged.');
    const body = parseJson<StatusFileBody | null>(bytes.toString('utf8'), null);
    if (!body || !Array.isArray(body.licenses)) throw new UserError('The license status file is damaged.');
    return { cert, body };
  }

  importStatusFile(file: string): StatusImportResult {
    let opened: { cert: IssuerCertificate; body: StatusFileBody };
    try {
      opened = this.openStatusFile(file);
    } catch (e) {
      audit(this.ctx, 'status_import_rejected', 'sync', null, path.basename(file) + ': ' + (e as Error).message);
      throw e;
    }
    const { cert, body } = opened;
    const result: StatusImportResult = {
      file: path.basename(file),
      importedAt: nowIso(),
      issuer: String(body.issuer || cert.name || '').slice(0, 100),
      issuedAt: String(body.issuedAt || ''),
      total: body.licenses.length,
      applied: 0,
      older: 0,
      unknown: 0,
      outOfScope: 0,
      blockedCourses: []
    };
    const affected: Record<string, true> = {};
    this.ctx.db.tx(() => {
      body.licenses.forEach((raw) => {
        const e = raw as StatusFileEntry;
        if (
          !e ||
          typeof e.licenseId !== 'string' ||
          !e.licenseId ||
          e.licenseId.length > 100 ||
          typeof e.courseId !== 'string' ||
          !e.courseId ||
          STATUSES.indexOf(e.status) < 0 ||
          isNaN(time(e.updatedAt))
        ) {
          result.outOfScope += 1;
          return;
        }
        // The generator may only speak for the courses its certificate lists.
        if (cert.c && cert.c.indexOf(e.courseId) < 0) {
          result.outOfScope += 1;
          return;
        }
        const local = this.ctx.db.get<{ courseId: string }>('SELECT course_id AS courseId FROM licenses WHERE id = :id', { id: e.licenseId });
        if (local) {
          // ...and only for licenses of its own publisher and of the course it names.
          const chain = this.licenses.fingerprintOf(e.licenseId);
          if (!chain || chain.courseId !== e.courseId || chain.fingerprint !== cert.iss) {
            result.outOfScope += 1;
            return;
          }
        }
        const existing = this.licenses.serverStatus(e.licenseId);
        if (existing && existing.issuerFp !== cert.iss) {
          result.outOfScope += 1;
          return;
        }
        if (existing && !(time(e.updatedAt) > time(existing.updatedAt))) {
          result.older += 1;
          return;
        }
        this.ctx.db.run(
          'INSERT OR REPLACE INTO license_server_status (license_id, course_id, issuer_fp, status, valid_until, reason, updated_at, issuer_name, applied_at) VALUES (:id, :c, :fp, :st, :vu, :r, :u, :n, :now)',
          {
            id: e.licenseId,
            c: e.courseId,
            fp: cert.iss,
            st: e.status,
            vu: typeof e.validUntil === 'string' ? e.validUntil : null,
            r: typeof e.reason === 'string' ? e.reason.slice(0, 500) : '',
            u: e.updatedAt,
            n: result.issuer,
            now: result.importedAt
          }
        );
        if (local) {
          result.applied += 1;
          affected[e.courseId] = true;
        } else {
          // Remembered: the license stays blocked if it is activated on this device later.
          result.unknown += 1;
        }
      });
    });
    Object.keys(affected).forEach((courseId) => {
      // Forget decrypted content so the next access re-checks the license.
      this.library.unload(courseId);
      const st = this.licenses.status(courseId);
      if (st && (st.state === 'revoked' || st.state === 'deactivated')) result.blockedCourses.push(st.courseTitle);
    });
    this.settings.setInternal('syncLastStatusImport', JSON.stringify(result));
    audit(
      this.ctx,
      'status_import',
      'sync',
      null,
      result.file + ': ' + result.applied + ' applied, ' + result.older + ' older, ' + result.unknown + ' not on this device, ' + result.outOfScope + ' out of scope'
    );
    return result;
  }
}
