/** Reports: license statistics, monthly activity and exportable reports (licenses, courses, students, devices, sales). */
import React, { useState } from 'react';
import { BarChart3, BookOpen, CalendarDays, CheckCircle2, Download, FileText, Hourglass, Layers, Printer, Trash2 } from 'lucide-react';
import { CoursePackage, LICENSE_STATUS_LABELS, LicenseStatus, REPORT_TYPE_LABELS, ReportOverview, ReportTable, ReportType } from '../../shared/generator';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatDateTime } from '../lib/format';
import { BarChart, DonutChart } from '../components/charts';
import { Card, PageHeader, Spinner, StatCard } from '../components/ui';

const STATUS_COLORS: Record<string, string> = { activated: '#22c55e', issued: '#f59e0b', deactivated: '#94a3b8', revoked: '#ef4444', expired: '#64748b' };

export function ReportsView() {
  const app = useApp();
  const t = app.t;
  const [o] = useLoad<ReportOverview | null>(() => api.reports.overview(), [app.version], null);
  const [packages] = useLoad<CoursePackage[]>(() => api.packages.list(), [], []);
  const [opts, setOpts] = useState<{ type: ReportType; range: string; packageId: string; status: LicenseStatus | 'all' }>({ type: 'license_summary', range: 'year', packageId: '', status: 'all' });
  const [table, setTable] = useState<ReportTable | null>(null);
  const req = { type: opts.type, range: opts.range, packageId: opts.packageId || null, status: opts.status };

  if (!o) return <Spinner />;
  const s = o.stats;
  const donut = (['activated', 'issued', 'deactivated', 'revoked', 'expired'] as const).map((k) => ({ key: k, label: t(LICENSE_STATUS_LABELS[k]), value: s[k], color: STATUS_COLORS[k] }));
  return (
    <div className="page" data-testid="reports">
      <PageHeader icon={BarChart3} title={t('Reports')} subtitle={t('View statistics and generate reports for licenses, courses, students, and devices')} />
      <div className="stat-grid">
        <StatCard icon={Layers} label={t('Total Licenses')} value={s.total.toLocaleString()} color="blue" />
        <StatCard icon={CheckCircle2} label={t('Activated')} value={s.activated.toLocaleString()} color="green" />
        <StatCard icon={Hourglass} label={t('Remaining')} value={s.remaining.toLocaleString()} color="amber" />
        <StatCard icon={BookOpen} label={t('Total Courses')} value={s.courses.toLocaleString()} color="purple" />
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.1fr)' }}>
        <Card title={t('License Status')}>
          <div className="row" style={{ gap: 28, alignItems: 'center' }}>
            <DonutChart data={donut.filter((d) => d.value > 0).length ? donut.map((d) => ({ label: d.label, value: d.value, color: d.color })) : [{ label: '-', value: 1, color: '#e2e8f0' }]} size={190} centerValue={s.total.toLocaleString()} centerLabel={t('Licenses')} />
            <div className="legend-list grow">
              {donut.map((d) => (
                <div key={d.key} className="legend-row">
                  <span className="dot" style={{ background: d.color }} />
                  <span className="grow">{d.label}</span>
                  <strong>
                    {d.value.toLocaleString()} ({s.total ? Math.round((1000 * d.value) / s.total) / 10 : 0}%)
                  </strong>
                </div>
              ))}
            </div>
          </div>
        </Card>
        <Card title={t('Monthly License Activity')}>
          <BarChart data={o.monthly.map((m) => ({ label: t(m.label), value: m.generated }))} height={200} />
        </Card>
      </div>
      <Card title={t('Generate Report')} icon={FileText}>
        <div className="report-filters">
          <div className="field">
            <label>{t('Report Type')}</label>
            <select className="select" value={opts.type} onChange={(e) => setOpts({ ...opts, type: e.target.value as ReportType })} data-testid="report-type">
              {(Object.keys(REPORT_TYPE_LABELS) as ReportType[]).map((k) => (
                <option key={k} value={k}>
                  {t(REPORT_TYPE_LABELS[k])}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>{t('Time Range')}</label>
            <div className="select-icon">
              <CalendarDays size={16} />
              <select className="select" value={opts.range} onChange={(e) => setOpts({ ...opts, range: e.target.value })}>
                <option value="month">{t('This Month')}</option>
                <option value="quarter">{t('This Quarter')}</option>
                <option value="year">{t('This Year')}</option>
                <option value="last_year">{t('Last Year')}</option>
                <option value="all">{t('All Time')}</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label>{t('Course')}</label>
            <select className="select" value={opts.packageId} onChange={(e) => setOpts({ ...opts, packageId: e.target.value })}>
              <option value="">{t('All Courses')}</option>
              {packages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} (v{p.versionLabel})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>{t('Status')}</label>
            <select className="select" value={opts.status} onChange={(e) => setOpts({ ...opts, status: e.target.value as LicenseStatus | 'all' })}>
              <option value="all">{t('All Status')}</option>
              {(Object.keys(LICENSE_STATUS_LABELS) as LicenseStatus[]).map((k) => (
                <option key={k} value={k}>
                  {t(LICENSE_STATUS_LABELS[k])}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="report-actions">
          <button className="btn primary lg" onClick={() => app.run(() => api.reports.generate(req)).then((r) => r && setTable(r))} data-testid="view-report">
            <BarChart3 size={20} /> {t('View Report')}
          </button>
          <button className="btn soft lg" onClick={() => app.run(() => api.reports.exportCsv(req), 'Exported.')}>
            <Download size={20} /> {t('Export (CSV)')}
          </button>
          <button className="btn soft lg" onClick={() => app.run(() => api.reports.print(req))}>
            <Printer size={20} /> {t('Print')}
          </button>
          <button className="btn danger-soft lg" onClick={() => setTable(null)}>
            <Trash2 size={20} /> {t('Clear')}
          </button>
        </div>
        {table && (
          <div className="mt" data-testid="report-table">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h3 style={{ margin: '6px 0' }}>{t(table.title)}</h3>
              <span className="small muted">
                {formatDateTime(table.generatedAt)} ·{' '}
                <button className="link-btn" onClick={() => app.run(() => api.reports.pdf(req))}>
                  PDF
                </button>
              </span>
            </div>
            {table.rows.length === 0 ? (
              <div className="muted small">{t('No data for the selected filters.')}</div>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    {table.columns.map((c) => (
                      <th key={c}>{t(c)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.slice(0, 500).map((r, i) => (
                    <tr key={i}>
                      {r.map((c, k) => (
                        <td key={k}>{typeof c === 'string' && LICENSE_STATUS_LABELS[c as LicenseStatus] ? t(LICENSE_STATUS_LABELS[c as LicenseStatus]) : c}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
                {table.totals && (
                  <tfoot>
                    <tr>
                      {table.totals.map((c, k) => (
                        <td key={k}>
                          <strong>{c}</strong>
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            )}
            {table.rows.length > 500 && <div className="small muted">{t('Showing the first 500 rows; export the CSV for all {n}.', { n: table.rows.length })}</div>}
          </div>
        )}
      </Card>
    </div>
  );
}
