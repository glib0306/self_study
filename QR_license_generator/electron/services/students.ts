/**
 * Students (purchasers) and their learning devices (SRS 8.2): a device is
 * known only by its privacy-conscious identifier (HW-... from the Learning
 * Browser), never by hardware serial numbers.
 */
import * as fs from 'fs';
import { Device, Student } from '../../shared/generator';
import { MACHINE_ID_PATTERN } from '../../shared/license';
import { newId, nowIso, optionalText, requireId, requireOneOf, requireText, UserError } from '../util/common';
import { audit, Ctx, requirePermission } from './context';

interface StudentRow {
  id: string;
  studentNo: string;
  name: string;
  email: string;
  phone: string;
  organization: string;
  status: 'active' | 'inactive';
  notes: string;
  createdAt: string;
}

const SELECT_STUDENT =
  'SELECT id, student_no AS studentNo, name, email, phone, organization, status, notes, created_at AS createdAt FROM students';

/** Splits one CSV line (RFC 4180 quoting). */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  // Undo the formula guard of csvCell ("'=..."), so exported files import unchanged.
  return out.map((s) => s.trim().replace(/^'(?=[=+\-@])/, ''));
}

/** One CSV cell; values that a spreadsheet would run as formulas are neutralised. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return '﻿' + [header].concat(rows as string[][]).map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/**
 * HX-... is how a Learning Explorer shows its device ID after it found that it
 * was modified (cracked): it reset its students and locked learning. Nothing
 * but an unlock code is issued for it.
 */
export const CRACKED_DEVICE_ID = /^HX-[0-9A-F]{12}$/i;

export function crackedDeviceMessage(id: string): string {
  return (
    'CRACKED DEVICE: Learning Explorer on device ' +
    id.trim().toUpperCase() +
    ' was modified to open courses without a real license. It reset its students and locked learning. No course or score codes are issued for it; only an unlock code (Score Codes page).'
  );
}

export function normalizeDeviceId(value: unknown): string {
  const v = String(value || '').trim().toUpperCase();
  if (CRACKED_DEVICE_ID.test(v)) throw new UserError(crackedDeviceMessage(v));
  if (!MACHINE_ID_PATTERN.test(v)) throw new UserError('Invalid device ID "' + String(value || '').slice(0, 40) + '". Device IDs look like HW-9C4A2E7B1D8F.');
  return v;
}

export class StudentService {
  constructor(private ctx: Ctx, private maxDevices: () => number) {}

  private row(id: string): StudentRow {
    const r = this.ctx.db.get<StudentRow>(SELECT_STUDENT + ' WHERE id = :id', { id: requireId(id, 'student') });
    if (!r) throw new UserError('Student not found.');
    return r;
  }

  private toView(r: StudentRow): Student {
    const licenses = this.ctx.db.all<{ number: string }>('SELECT number FROM licenses WHERE student_id = :id ORDER BY issued_at', { id: r.id }).map((x) => x.number);
    const devices = Number(this.ctx.db.scalar('SELECT COUNT(*) FROM devices WHERE student_id = :id', { id: r.id }));
    return Object.assign({}, r, { licenses, devices });
  }

  list(search?: string): Student[] {
    const q = String(search || '').trim().toLowerCase();
    const rows = this.ctx.db.all<StudentRow>(SELECT_STUDENT + ' ORDER BY student_no');
    // Two grouped queries instead of two queries per student.
    const licenses: Record<string, string[]> = {};
    this.ctx.db.all<{ s: string; n: string }>('SELECT student_id AS s, number AS n FROM licenses WHERE student_id IS NOT NULL ORDER BY issued_at').forEach((x) => (licenses[x.s] = licenses[x.s] || []).push(x.n));
    const devices: Record<string, number> = {};
    this.ctx.db.all<{ s: string; n: number }>('SELECT student_id AS s, COUNT(*) AS n FROM devices WHERE student_id IS NOT NULL GROUP BY student_id').forEach((x) => (devices[x.s] = Number(x.n)));
    return rows
      .map((r): Student => Object.assign({}, r, { licenses: licenses[r.id] || [], devices: devices[r.id] || 0 }))
      .filter((s) => !q || s.studentNo.toLowerCase().indexOf(q) >= 0 || s.name.toLowerCase().indexOf(q) >= 0 || s.email.toLowerCase().indexOf(q) >= 0 || s.licenses.some((l) => l.toLowerCase().indexOf(q) >= 0));
  }

  get(id: string): Student {
    return this.toView(this.row(id));
  }

  nextStudentNo(): string {
    const max = this.ctx.db.all<{ n: string }>("SELECT student_no AS n FROM students WHERE student_no LIKE 'STU-%'").reduce((m, r) => Math.max(m, Number(r.n.slice(4)) || 0), 0);
    return 'STU-' + String(max + 1).padStart(4, '0');
  }

  private fields(input: Record<string, unknown>, existing?: StudentRow) {
    const studentNo = input.studentNo !== undefined && String(input.studentNo).trim() ? requireText(input.studentNo, 'Student ID', 1, 30) : existing ? existing.studentNo : this.nextStudentNo();
    const email = optionalText(input.email !== undefined ? input.email : existing ? existing.email : '', 'E-mail', 120);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new UserError('The e-mail address is invalid.');
    return {
      studentNo,
      name: requireText(input.name !== undefined ? input.name : existing && existing.name, 'Student name', 1, 80),
      email,
      phone: optionalText(input.phone !== undefined ? input.phone : existing ? existing.phone : '', 'Phone', 40),
      organization: optionalText(input.organization !== undefined ? input.organization : existing ? existing.organization : '', 'Organization', 120),
      status: requireOneOf<'active' | 'inactive'>(input.status !== undefined ? input.status : existing ? existing.status : 'active', ['active', 'inactive'], 'status'),
      notes: optionalText(input.notes !== undefined ? input.notes : existing ? existing.notes : '', 'Notes', 1000)
    };
  }

  create(input: Record<string, unknown>): Student {
    requirePermission(this.ctx, 'students');
    const f = this.fields(input || {});
    if (this.ctx.db.scalar('SELECT 1 FROM students WHERE student_no = :n', { n: f.studentNo })) throw new UserError('Student ID ' + f.studentNo + ' is already in use.');
    const id = newId();
    const now = nowIso();
    this.ctx.db.run(
      'INSERT INTO students (id, student_no, name, email, phone, organization, status, notes, created_at, updated_at) VALUES (:id, :no, :n, :e, :p, :o, :s, :notes, :now, :now)',
      { id, no: f.studentNo, n: f.name, e: f.email, p: f.phone, o: f.organization, s: f.status, notes: f.notes, now }
    );
    audit(this.ctx, 'create', 'student', id, f.studentNo + ' ' + f.name);
    return this.get(id);
  }

  update(id: string, input: Record<string, unknown>): Student {
    requirePermission(this.ctx, 'students');
    const r = this.row(id);
    const f = this.fields(input || {}, r);
    if (f.studentNo !== r.studentNo && this.ctx.db.scalar('SELECT 1 FROM students WHERE student_no = :n', { n: f.studentNo })) throw new UserError('Student ID ' + f.studentNo + ' is already in use.');
    this.ctx.db.run('UPDATE students SET student_no = :no, name = :n, email = :e, phone = :p, organization = :o, status = :s, notes = :notes, updated_at = :now WHERE id = :id', {
      no: f.studentNo,
      n: f.name,
      e: f.email,
      p: f.phone,
      o: f.organization,
      s: f.status,
      notes: f.notes,
      now: nowIso(),
      id
    });
    audit(this.ctx, 'update', 'student', id, f.studentNo);
    return this.get(id);
  }

  setStatus(ids: string[], status: 'active' | 'inactive'): number {
    requirePermission(this.ctx, 'students');
    ids.forEach((id) => this.row(id));
    this.ctx.db.tx(() => ids.forEach((id) => this.ctx.db.run('UPDATE students SET status = :s, updated_at = :now WHERE id = :id', { s: status, now: nowIso(), id })));
    audit(this.ctx, status === 'active' ? 'activate' : 'deactivate', 'student', null, ids.length + ' student(s)');
    return ids.length;
  }

  remove(ids: string[]): number {
    requirePermission(this.ctx, 'students');
    ids.forEach((id) => this.row(id));
    this.ctx.db.tx(() =>
      ids.forEach((id) => {
        this.ctx.db.run('UPDATE licenses SET student_id = NULL WHERE student_id = :id', { id });
        this.ctx.db.run('UPDATE devices SET student_id = NULL WHERE student_id = :id', { id });
        this.ctx.db.run('DELETE FROM students WHERE id = :id', { id });
      })
    );
    audit(this.ctx, 'delete', 'student', null, ids.length + ' student(s)');
    return ids.length;
  }

  /** Imports students from CSV: Student ID, Name, E-mail, Phone, Organization, Status, Notes (header row optional). */
  async importCsv(file?: string): Promise<{ created: number; updated: number; errors: string[] }> {
    requirePermission(this.ctx, 'students');
    if (!file) {
      const files = await this.ctx.dialogs.openFiles({ title: 'Import students (CSV)', filters: [{ name: 'CSV', extensions: ['csv', 'txt'] }], multiple: false });
      if (!files.length) return { created: 0, updated: 0, errors: [] };
      file = files[0];
    }
    if (fs.statSync(file).size > 20 * 1024 * 1024) throw new UserError('The file is too large.');
    const lines = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
    const result = { created: 0, updated: 0, errors: [] as string[] };
    lines.forEach((line, i) => {
      const c = parseCsvLine(line);
      if (i === 0 && /student/i.test(c[0]) && /name/i.test(c[1] || '')) return;
      try {
        const input = { studentNo: c[0], name: c[1], email: c[2] || '', phone: c[3] || '', organization: c[4] || '', status: (c[5] || 'active').toLowerCase(), notes: c[6] || '' };
        const existing = c[0] ? this.ctx.db.get<{ id: string }>('SELECT id FROM students WHERE student_no = :n', { n: c[0] }) : undefined;
        if (existing) {
          this.update(existing.id, input);
          result.updated += 1;
        } else {
          this.create(input);
          result.created += 1;
        }
      } catch (e) {
        result.errors.push('Line ' + (i + 1) + ': ' + (e as Error).message);
      }
    });
    audit(this.ctx, 'import', 'students', null, result.created + ' created, ' + result.updated + ' updated');
    return result;
  }

  async exportCsv(): Promise<string | null> {
    requirePermission(this.ctx, 'students');
    const target = await this.ctx.dialogs.saveFile({ title: 'Export students (CSV)', defaultPath: 'students-' + nowIso().slice(0, 10) + '.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!target) return null;
    const rows = this.list().map((s) => [s.studentNo, s.name, s.email, s.phone, s.organization, s.status, s.notes, s.licenses.join(' '), s.devices, s.createdAt.slice(0, 10)]);
    fs.writeFileSync(target, toCsv(['Student ID', 'Name', 'E-mail', 'Phone', 'Organization', 'Status', 'Notes', 'Licenses', 'Devices', 'Registered'], rows), 'utf8');
    audit(this.ctx, 'export', 'students', null, rows.length + ' rows');
    return target;
  }

  /* ---------------- devices ---------------- */

  devices(search?: string): Device[] {
    const q = String(search || '').trim().toLowerCase();
    return this.ctx.db
      .all<Device>(
        'SELECT d.id, d.device_id AS deviceId, d.student_id AS studentId, s.name AS studentName, d.label, d.status, d.first_seen_at AS firstSeenAt, d.last_seen_at AS lastSeenAt, ' +
          'd.platform, d.sync_name AS syncName, d.last_sync_at AS lastSyncAt, d.keys_at AS keysAt, ' +
          '(SELECT COUNT(*) FROM licenses l WHERE l.bind_id = d.device_id) AS licenses, ' +
          '(SELECT COUNT(*) FROM sync_students x WHERE x.device_id = d.device_id AND x.deleted = 0) AS syncedStudents, ' +
          '(SELECT COUNT(*) FROM sync_results r WHERE r.device_id = d.device_id) AS syncedResults ' +
          'FROM devices d LEFT JOIN students s ON s.id = d.student_id ORDER BY d.last_seen_at DESC'
      )
      .filter(
        (d) =>
          !q ||
          d.deviceId.toLowerCase().indexOf(q) >= 0 ||
          (d.studentName || '').toLowerCase().indexOf(q) >= 0 ||
          d.label.toLowerCase().indexOf(q) >= 0 ||
          (d.syncName || '').toLowerCase().indexOf(q) >= 0
      );
  }

  /** Registers (or refreshes) a device seen in a purchase request or binding. */
  touchDevice(deviceId: string, studentId: string | null): void {
    const id = normalizeDeviceId(deviceId);
    const existing = this.ctx.db.get<{ id: string; studentId: string | null; status: string }>('SELECT id, student_id AS studentId, status FROM devices WHERE device_id = :d', { d: id });
    if (existing && existing.status === 'blocked') throw new UserError('Device ' + id + ' is blocked.');
    if (studentId) {
      const others = Number(this.ctx.db.scalar('SELECT COUNT(*) FROM devices WHERE student_id = :s AND device_id <> :d', { s: studentId, d: id }));
      if ((!existing || existing.studentId !== studentId) && others >= this.maxDevices()) throw new UserError('This student already has ' + others + ' device(s), the maximum set in Settings > Devices.');
    }
    const now = nowIso();
    if (existing)
      this.ctx.db.run('UPDATE devices SET last_seen_at = :now, student_id = COALESCE(:s, student_id) WHERE id = :id', { now, s: studentId, id: existing.id });
    else this.ctx.db.run('INSERT INTO devices (id, device_id, student_id, first_seen_at, last_seen_at) VALUES (:id, :d, :s, :now, :now)', { id: newId(), d: id, s: studentId, now });
  }

  /**
   * Records a device that sent a sync file: platform, name and sync time.
   * Unlike touchDevice, neither the device limit nor the blocked status
   * applies: the report is history, it grants nothing. Returns whether the
   * device is blocked here.
   */
  recordSyncDevice(deviceId: string, platform: string, name: string): { blocked: boolean } {
    const id = normalizeDeviceId(deviceId);
    const now = nowIso();
    const existing = this.ctx.db.get<{ id: string; status: string }>('SELECT id, status FROM devices WHERE device_id = :d', { d: id });
    if (existing) this.ctx.db.run('UPDATE devices SET last_seen_at = :now, last_sync_at = :now, platform = :p, sync_name = :n WHERE id = :id', { now, p: platform, n: name, id: existing.id });
    else
      this.ctx.db.run('INSERT INTO devices (id, device_id, student_id, first_seen_at, last_seen_at, platform, sync_name, last_sync_at) VALUES (:id, :d, NULL, :now, :now, :p, :n, :now)', {
        id: newId(),
        d: id,
        now,
        p: platform,
        n: name
      });
    return { blocked: !!existing && existing.status === 'blocked' };
  }

  /** The registered keys of a device (raw P-256 points), or null when none are known. */
  deviceKeys(deviceId: string): { encKey: Buffer | null; signKey: Buffer | null } | null {
    const r = this.ctx.db.get<{ enc: string | null; sig: string | null }>('SELECT enc_key AS enc, sign_key AS sig FROM devices WHERE device_id = :d', { d: normalizeDeviceId(deviceId) });
    if (!r || (!r.enc && !r.sig)) return null;
    return { encKey: r.enc ? Buffer.from(r.enc, 'base64') : null, signKey: r.sig ? Buffer.from(r.sig, 'base64') : null };
  }

  /**
   * Registers the keys of a device on first use (signed purchase request:
   * both keys; signed sync file: the signing key only). A key that differs
   * from the one already registered is refused: it means Learning Explorer
   * was reinstalled, or another computer claims this device ID. The device
   * row must exist (touchDevice / recordSyncDevice first).
   */
  registerDeviceKeys(deviceId: string, encKey: Buffer | null, signKey: Buffer): void {
    const id = normalizeDeviceId(deviceId);
    const r = this.ctx.db.get<{ enc: string | null; sig: string | null }>('SELECT enc_key AS enc, sign_key AS sig FROM devices WHERE device_id = :d', { d: id });
    if (!r) throw new UserError('Device ' + id + ' is not registered.');
    const enc = encKey ? encKey.toString('base64') : null;
    const sig = signKey.toString('base64');
    if ((r.sig && r.sig !== sig) || (r.enc && enc && r.enc !== enc))
      throw new UserError(
        'Device ' + id + ' now uses different device keys than before. This happens when Learning Explorer was reinstalled, or when another computer claims this device ID. ' +
          'If the student reinstalled Learning Explorer, an administrator can reset the device keys in Students & Devices; then process the purchase request or sync file again.'
      );
    if (r.sig === sig && (r.enc || !enc)) return;
    this.ctx.db.run('UPDATE devices SET enc_key = COALESCE(enc_key, :e), sign_key = :s, keys_at = COALESCE(keys_at, :now) WHERE device_id = :d', { e: enc, s: sig, now: nowIso(), d: id });
    audit(this.ctx, 'register_keys', 'device', id, enc ? 'encryption and signing key' : 'signing key');
  }

  /**
   * Forgets a device's keys (administrators), so the next signed request or
   * sync file from that device ID registers new ones. Licenses already issued
   * for the old keys keep working only on the old installation.
   */
  resetDeviceKeys(id: string): Device {
    requirePermission(this.ctx, 'settings');
    const d = this.ctx.db.get<{ deviceId: string }>('SELECT device_id AS deviceId FROM devices WHERE id = :id', { id: requireId(id, 'device') });
    if (!d) throw new UserError('Device not found.');
    this.ctx.db.run('UPDATE devices SET enc_key = NULL, sign_key = NULL, keys_at = NULL WHERE id = :id', { id });
    audit(this.ctx, 'reset_keys', 'device', d.deviceId);
    return this.devices().filter((x) => x.id === id)[0];
  }

  isBlocked(deviceId: string): boolean {
    return !!this.ctx.db.scalar("SELECT 1 FROM devices WHERE device_id = :d AND status = 'blocked'", { d: deviceId });
  }

  updateDevice(id: string, input: Record<string, unknown>): Device {
    requirePermission(this.ctx, 'students');
    const d = this.ctx.db.get<{ id: string }>('SELECT id FROM devices WHERE id = :id', { id: requireId(id, 'device') });
    if (!d) throw new UserError('Device not found.');
    const status = requireOneOf<'active' | 'blocked'>(input.status, ['active', 'blocked'], 'status');
    const studentId = input.studentId ? requireId(input.studentId, 'student') : null;
    if (studentId) this.row(studentId);
    this.ctx.db.run('UPDATE devices SET label = :l, status = :s, student_id = :st WHERE id = :id', { l: optionalText(input.label, 'Label', 80), s: status, st: studentId, id });
    audit(this.ctx, 'update', 'device', id, status);
    return this.devices().filter((x) => x.id === id)[0];
  }

  removeDevice(id: string): void {
    requirePermission(this.ctx, 'students');
    // Deleting forgets the device keys too, so it needs the same right as resetting them.
    if (this.ctx.db.scalar('SELECT 1 FROM devices WHERE id = :id AND (enc_key IS NOT NULL OR sign_key IS NOT NULL)', { id: requireId(id, 'device') })) requirePermission(this.ctx, 'settings');
    this.ctx.db.run('DELETE FROM devices WHERE id = :id', { id: requireId(id, 'device') });
    audit(this.ctx, 'delete', 'device', id);
  }

  counts(): { total: number; active: number; inactive: number; devices: number } {
    const total = Number(this.ctx.db.scalar('SELECT COUNT(*) FROM students'));
    const active = Number(this.ctx.db.scalar("SELECT COUNT(*) FROM students WHERE status = 'active'"));
    return { total, active, inactive: total - active, devices: Number(this.ctx.db.scalar('SELECT COUNT(*) FROM devices')) };
  }
}
