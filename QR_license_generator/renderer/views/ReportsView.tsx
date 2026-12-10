/** Reports: sales of course licenses and of score codes, by time range (CSV export). */
import React, { useEffect, useState } from 'react';
import { Award, BarChart3, BookOpen, CalendarDays, Download } from 'lucide-react';
import { CoursePackage, ReportTable } from '../../shared/generator';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { Card, PageHeader, Spinner } from '../components/ui';

type Kind = 'sales' | 'score_sales';

export function ReportsView() {
  const app = useApp();
  const t = app.t;
  const [packages] = useLoad<CoursePackage[]>(() => api.packages.list(), [], []);
  const [kind, setKind] = useState<Kind>('sales');
  const [range, setRange] = useState('all');
  const [packageId, setPackageId] = useState('');
  const [table, setTable] = useState<ReportTable | null>(null);
  const req = { type: kind, range, packageId: kind === 'sales' ? packageId || null : null, status: 'all' };

  useEffect(() => {
    setTable(null);
    app.run(() => api.reports.generate(req)).then((r) => r && setTable(r));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, range, packageId, app.version]);

  return (
    <div className="page" data-testid="reports">
      <PageHeader icon={BarChart3} title={t('Reports')} subtitle={t('Sales of course licenses and score codes')} />
      <div className="filter-bar">
        <button className={'btn ' + (kind === 'sales' ? 'primary' : 'soft')} onClick={() => setKind('sales')} data-testid="report-sales">
          <BookOpen size={18} /> {t('Course sales')}
        </button>
        <button className={'btn ' + (kind === 'score_sales' ? 'primary' : 'soft')} onClick={() => setKind('score_sales')} data-testid="report-score-sales">
          <Award size={18} /> {t('Score code sales')}
        </button>
        <div className="select-icon" style={{ marginLeft: 'auto' }}>
          <CalendarDays size={16} />
          <select className="select" value={range} onChange={(e) => setRange(e.target.value)}>
            <option value="month">{t('This Month')}</option>
            <option value="quarter">{t('This Quarter')}</option>
            <option value="year">{t('This Year')}</option>
            <option value="last_year">{t('Last Year')}</option>
            <option value="all">{t('All Time')}</option>
          </select>
        </div>
        {kind === 'sales' && (
          <select className="select" style={{ maxWidth: 320 }} value={packageId} onChange={(e) => setPackageId(e.target.value)}>
            <option value="">{t('All Courses')}</option>
            {packages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} (v{p.versionLabel})
              </option>
            ))}
          </select>
        )}
        <button className="btn soft" onClick={() => app.run(() => api.reports.exportCsv(req), 'Exported.')}>
          <Download size={18} /> {t('Export (CSV)')}
        </button>
      </div>
      <Card>
        {!table ? (
          <Spinner />
        ) : (
          <div data-testid="report-table">
            {table.rows.length === 0 ? (
              <div className="muted small">{t('No sales in this time range.')}</div>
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
                        <td key={k}>{c}</td>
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
