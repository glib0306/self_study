/** Dashboard, statistics and reports (SRS 9: Reports, Sales management). */
import * as fs from 'fs';
import { ActivityItem, DashboardData, LicenseStatus, REPORT_TYPE_LABELS, ReportOptions, ReportOverview, ReportTable, ReportType } from '../../shared/generator';
import { localDate, localDateTime, nowIso, requireOneOf, UserError } from '../util/common';
import { audit, Ctx, requirePermission } from './context';
import { KeyService } from './keys';
import { effectiveStatus, LicenseService } from './licenses';
import { toCsv } from './students';
import { SyncService } from './sync';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface ReportRow {
  number: string;
  title: string;
  versionLabel: string;
  packageId: string;
  kind: string;
  machineBound: number;
  bindId: string | null;
  studentNo: string | null;
  studentName: string | null;
  status: 'issued' | 'activated' | 'deactivated' | 'revoked';
  validUntil: string | null;
  issuedAt: string;
  activatedAt: string | null;
  buyerName: string;
  price: number | null;
  currency: string;
}

export class ReportService {
  constructor(private ctx: Ctx, private licenses: LicenseService, private keys: KeyService, private sync: SyncService) {}

  activities(limit = 8): ActivityItem[] {
    return this.ctx.db.all<ActivityItem>(
      'SELECT at, operation, course_title AS courseTitle, license_number AS licenseNumber, username, detail FROM activities ORDER BY id DESC LIMIT :n',
      { n: Math.max(1, Math.min(500, limit)) }
    );
  }

  dashboard(): DashboardData {
    return {
      stats: this.licenses.stats(),
      activities: this.activities(8),
      issuer: this.keys.status(),
      packages: Number(this.ctx.db.scalar('SELECT COUNT(*) FROM packages WHERE deleted_at IS NULL')),
      students: Number(this.ctx.db.scalar('SELECT COUNT(*) FROM students'))
    };
  }

  overview(): ReportOverview {
    const now = new Date();
    const monthly: ReportOverview['monthly'] = [];
    for (let i = 11; i >= 0; i -= 1) {
      // Calendar months in this computer's time zone.
      const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
      const p = { a: start.toISOString(), b: end.toISOString() };
      monthly.push({
        label: MONTHS[start.getMonth()],
        generated: Number(this.ctx.db.scalar('SELECT COUNT(*) FROM licenses WHERE issued_at >= :a AND issued_at < :b', p)),
        activated: Number(this.ctx.db.scalar('SELECT COUNT(*) FROM licenses WHERE activated_at >= :a AND activated_at < :b', p))
      });
    }
    return { stats: this.licenses.stats(), monthly };
  }

  private since(range: string): string | null {
    const now = new Date();
    if (range === 'month') return new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
    if (range === 'quarter') return new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1).toISOString();
    if (range === 'year') return new Date(now.getFullYear(), 0, 1).toISOString();
    if (range === 'last_year') return new Date(now.getFullYear() - 1, 0, 1).toISOString();
    return null;
  }

  private until(range: string): string | null {
    const now = new Date();
    return range === 'last_year' ? new Date(now.getFullYear(), 0, 1).toISOString() : null;
  }

  private rows(o: ReportOptions): ReportRow[] {
    const parts: string[] = [];
    const params: Record<string, string> = {};
    const since = this.since(o.range);
    const until = this.until(o.range);
    if (since) {
      parts.push('l.issued_at >= :since');
      params.since = since;
    }
    if (until) {
      parts.push('l.issued_at < :until');
      params.until = until;
    }
    if (o.packageId) {
      parts.push('l.package_id = :p');
      params.p = o.packageId;
    }
    const rows = this.ctx.db.all<ReportRow>(
      'SELECT l.number, p.title, p.version_label AS versionLabel, l.package_id AS packageId, l.kind, l.machine_bound AS machineBound, l.bind_id AS bindId, s.student_no AS studentNo, s.name AS studentName, ' +
        'l.status, l.valid_until AS validUntil, l.issued_at AS issuedAt, l.activated_at AS activatedAt, l.buyer_name AS buyerName, l.price, l.currency ' +
        'FROM licenses l JOIN packages p ON p.id = l.package_id LEFT JOIN students s ON s.id = l.student_id' +
        (parts.length ? ' WHERE ' + parts.join(' AND ') : '') +
        ' ORDER BY l.issued_at DESC',
      params
    );
    return o.status === 'all' ? rows : rows.filter((r) => effectiveStatus(r.status, r.validUntil) === o.status);
  }

  generate(raw: unknown): ReportTable {
    requirePermission(this.ctx, 'reports');
    const r = (raw || {}) as Record<string, unknown>;
    const o: ReportOptions = {
      type: requireOneOf<ReportType>(r.type, ['license_summary', 'course_licenses', 'student_licenses', 'devices', 'sales', 'score_sales', 'activity', 'synced_results', 'synced_progress'], 'report type'),
      range: requireOneOf<string>(r.range || 'all', ['all', 'month', 'quarter', 'year', 'last_year'], 'time range'),
      packageId: r.packageId ? String(r.packageId) : null,
      status: requireOneOf<LicenseStatus | 'all'>(r.status || 'all', ['all', 'issued', 'activated', 'deactivated', 'revoked', 'expired'], 'status')
    };
    const title = REPORT_TYPE_LABELS[o.type];
    const table = (columns: string[], rows: Array<Array<string | number>>, totals: Array<string | number> | null = null): ReportTable => ({ title, columns, rows, totals, generatedAt: nowIso() });
    // Learning data from imported sync files (the license status filter does not apply).
    if (o.type === 'synced_results' || o.type === 'synced_progress') {
      const t = o.type === 'synced_results' ? this.sync.resultsReport(o, this.since(o.range), this.until(o.range)) : this.sync.progressReport(o, this.since(o.range), this.until(o.range));
      return table(t.columns, t.rows);
    }
    if (o.type === 'score_sales') {
      const since = this.since(o.range);
      const until = this.until(o.range);
      const where = [since ? 'issued_at >= :s' : '', until ? 'issued_at < :u' : ''].filter((x) => x);
      const params: Record<string, string> = {};
      if (since) params.s = since;
      if (until) params.u = until;
      const codes = this.ctx.db.all<{ deviceId: string; username: string | null; points: number; price: number | null; currency: string; issuedAt: string }>(
        'SELECT device_id AS deviceId, username, points, price, currency, issued_at AS issuedAt FROM score_codes' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY issued_at DESC',
        params
      );
      const sums: Record<string, number> = {};
      codes.forEach((c) => c.price !== null && (sums[c.currency] = (sums[c.currency] || 0) + Number(c.price)));
      return table(
        ['Date', 'Machine ID', 'Student', 'Points', 'Currency', 'Amount'],
        codes.map((c) => [localDateTime(c.issuedAt), c.deviceId, c.username || '', c.points, c.currency, c.price === null ? '' : Math.round(Number(c.price) * 100) / 100]),
        ['Total', codes.length + ' code(s)', '', codes.reduce((s, c) => s + c.points, 0), Object.keys(sums).join(' / '), Object.keys(sums).map((k) => Math.round(sums[k] * 100) / 100).join(' / ')]
      );
    }
    const data = this.rows(o);
    const statuses: LicenseStatus[] = ['activated', 'issued', 'deactivated', 'revoked', 'expired'];
    switch (o.type) {
      case 'license_summary': {
        const by: Record<string, number> = {};
        data.forEach((x) => {
          const s = effectiveStatus(x.status, x.validUntil);
          by[s] = (by[s] || 0) + 1;
        });
        const total = data.length;
        return table(
          ['Status', 'Licenses', 'Share'],
          statuses.map((s) => [s, by[s] || 0, total ? Math.round((1000 * (by[s] || 0)) / total) / 10 + '%' : '0%']),
          ['Total', total, total ? '100%' : '0%']
        );
      }
      case 'course_licenses': {
        const by: Record<string, { title: string; v: string; counts: Record<string, number>; total: number }> = {};
        data.forEach((x) => {
          const k = x.packageId;
          if (!by[k]) by[k] = { title: x.title, v: x.versionLabel, counts: {}, total: 0 };
          const s = effectiveStatus(x.status, x.validUntil);
          by[k].counts[s] = (by[k].counts[s] || 0) + 1;
          by[k].total += 1;
        });
        const rows = Object.keys(by).map((k) => [by[k].title, by[k].v].concat(statuses.map((s) => String(by[k].counts[s] || 0)), [String(by[k].total)]));
        return table(['Course', 'Version', 'Activated', 'Issued', 'Deactivated', 'Revoked', 'Expired', 'Total'], rows, ['Total', '', ...statuses.map((s) => data.filter((x) => effectiveStatus(x.status, x.validUntil) === s).length), data.length]);
      }
      case 'student_licenses':
        return table(
          ['Student ID', 'Student', 'License Number', 'Course', 'Device', 'Status', 'Expiry Date'],
          data.filter((x) => x.studentNo).map((x) => [x.studentNo || '', x.studentName || '', x.number, x.title, x.bindId || (x.machineBound ? 'Unbound' : 'Any device'), effectiveStatus(x.status, x.validUntil), x.validUntil ? localDate(x.validUntil) : 'Permanent'])
        );
      case 'devices': {
        const by: Record<string, { student: string; n: number; courses: Set<string>; last: string }> = {};
        data.filter((x) => x.bindId).forEach((x) => {
          const k = x.bindId as string;
          if (!by[k]) by[k] = { student: x.studentName || '', n: 0, courses: new Set<string>(), last: '' };
          by[k].n += 1;
          by[k].courses.add(x.title);
          if ((x.activatedAt || '') > by[k].last) by[k].last = x.activatedAt || '';
        });
        return table(['Device ID', 'Student', 'Licenses', 'Courses', 'Last Activation'], Object.keys(by).map((k) => [k, by[k].student, by[k].n, Array.from(by[k].courses).join(', '), by[k].last ? localDateTime(by[k].last) : '']));
      }
      case 'sales': {
        // One row per month, course and machine ID (the student's device the license is bound to).
        const by: Record<string, { course: string; month: string; machine: string; currency: string; n: number; amount: number }> = {};
        data.filter((x) => x.status !== 'revoked').forEach((x) => {
          const month = localDate(x.issuedAt).slice(0, 7);
          const machine = x.bindId || (x.machineBound ? 'Not bound' : 'Any device');
          const k = month + '|' + x.title + '|' + machine + '|' + x.currency;
          if (!by[k]) by[k] = { course: x.title, month, machine, currency: x.currency, n: 0, amount: 0 };
          by[k].n += 1;
          by[k].amount += x.price === null ? 0 : Number(x.price);
        });
        const rows = Object.keys(by).sort().map((k) => [by[k].month, by[k].course, by[k].machine, by[k].n, by[k].currency, Math.round(by[k].amount * 100) / 100]);
        const sums: Record<string, number> = {};
        Object.keys(by).forEach((k) => (sums[by[k].currency] = (sums[by[k].currency] || 0) + by[k].amount));
        return table(['Month', 'Course', 'Machine ID', 'Licenses sold', 'Currency', 'Amount'], rows, ['Total', '', '', rows.reduce((s, r) => s + Number(r[3]), 0), Object.keys(sums).join(' / '), Object.keys(sums).map((c) => Math.round(sums[c] * 100) / 100).join(' / ')]);
      }
      case 'activity': {
        const since = this.since(o.range);
        const until = this.until(o.range);
        const where = [since ? 'at >= :s' : '', until ? 'at < :u' : ''].filter((x) => x);
        const params: Record<string, string> = {};
        if (since) params.s = since;
        if (until) params.u = until;
        const acts = this.ctx.db.all<ActivityItem>(
          'SELECT at, operation, course_title AS courseTitle, license_number AS licenseNumber, username, detail FROM activities' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT 5000',
          params
        );
        return table(['Time', 'Operation', 'Course', 'License No.', 'User', 'Detail'], acts.map((a) => [localDateTime(a.at), a.operation, a.courseTitle, a.licenseNumber, a.username, a.detail]));
      }
      default:
        throw new UserError('Unknown report.');
    }
  }

  async exportCsv(raw: unknown): Promise<string | null> {
    const t = this.generate(raw);
    const target = await this.ctx.dialogs.saveFile({
      title: 'Export report (CSV)',
      defaultPath: t.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + nowIso().slice(0, 10) + '.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    });
    if (!target) return null;
    fs.writeFileSync(target, toCsv(t.columns, t.totals ? t.rows.concat([t.totals]) : t.rows), 'utf8');
    audit(this.ctx, 'export', 'report', null, t.title + ' (' + t.rows.length + ' rows)');
    return target;
  }

  /** Printable HTML of a report. */
  html(raw: unknown, organization: string): string {
    const t = this.generate(raw);
    const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
    const row = (r: Array<string | number>, tag: string) => '<tr>' + r.map((c) => '<' + tag + '>' + esc(c) + '</' + tag + '>').join('') + '</tr>';
    return (
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(t.title) + '</title><style>body{font-family:Segoe UI,Arial,sans-serif;margin:14mm;color:#0f172a}' +
      'h1{font-size:16pt;margin:0}p{color:#475569;margin:2mm 0 5mm}table{border-collapse:collapse;width:100%;font-size:9pt}th,td{border:1px solid #cbd5e1;padding:2mm;text-align:left}th{background:#eff6ff}' +
      'tfoot td{font-weight:700;background:#f8fafc}</style></head><body><h1>' + esc(t.title) + '</h1><p>' + esc(organization) + ' · ' + esc(localDateTime(t.generatedAt)) + '</p><table><thead>' +
      row(t.columns, 'th') + '</thead><tbody>' + t.rows.map((r) => row(r, 'td')).join('') + '</tbody>' + (t.totals ? '<tfoot>' + row(t.totals, 'td') + '</tfoot>' : '') + '</table></body></html>'
    );
  }
}
