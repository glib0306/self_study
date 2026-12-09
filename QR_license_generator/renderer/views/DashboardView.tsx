/** Dashboard: license statistics, quick actions, recent license activities and setup status. */
import React from 'react';
import { BarChart3, CheckCircle2, Hourglass, Layers, ListChecks, PackagePlus, QrCode, RefreshCw, ScanLine, ShieldAlert, ShieldCheck, Smartphone, BookOpen, Ban, PauseCircle, UserCircle2 } from 'lucide-react';
import { DashboardData } from '../../shared/generator';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatDateTime } from '../lib/format';
import { Card, Empty, Spinner, StatCard } from '../components/ui';

export function operationIcon(op: string) {
  if (/^Activated on device/.test(op)) return <Smartphone size={18} color="#16a34a" />;
  if (/^Deactivated on device/.test(op)) return <Smartphone size={18} color="#d97706" />;
  if (/^Sync File/.test(op)) return <RefreshCw size={18} color="#0891b2" />;
  if (/^Export License Status/.test(op)) return <ShieldCheck size={18} color="#2563eb" />;
  if (/^Generate/.test(op)) return <QrCode size={18} color="#2563eb" />;
  if (/^(Activate|Rebind) License/.test(op)) return <CheckCircle2 size={18} color="#16a34a" />;
  if (/^Verify/.test(op)) return <ScanLine size={18} color="#16a34a" />;
  if (/^Revoke/.test(op)) return <Ban size={18} color="#dc2626" />;
  if (/^Deactivate/.test(op)) return <PauseCircle size={18} color="#d97706" />;
  return <PackagePlus size={18} color="#7c3aed" />;
}

export function DashboardView() {
  const app = useApp();
  const t = app.t;
  const [d] = useLoad<DashboardData | null>(() => api.dashboard.data(), [app.version], null);
  if (!d) return <Spinner />;
  const linked = d.issuer.certificate && d.issuer.certificate.state === 'valid';
  const quick = [
    { label: 'Generate License (QR)', icon: QrCode, cls: 'tile-blue', go: () => app.navigate('generate'), ok: app.can('licenses') },
    { label: 'Import Course Package (.pau)', icon: PackagePlus, cls: 'tile-purple', go: () => app.navigate('courses', { tab: 'import' }), ok: app.can('courses') },
    { label: 'Manage Licenses', icon: ListChecks, cls: 'tile-teal', go: () => app.navigate('licenses'), ok: app.can('licenses') },
    { label: 'View Reports', icon: BarChart3, cls: 'tile-amber', go: () => app.navigate('reports'), ok: app.can('reports') }
  ].filter((q) => q.ok);
  return (
    <div className="page" data-testid="dashboard">
      <div className="page-header">
        <div className="page-icon">
          <QrCode size={30} />
        </div>
        <div className="grow">
          <h1>{t('QR License Number Generator')}</h1>
          <div className="subtitle">{t('License Management for Learning Explorer (Windows & Android)')}</div>
        </div>
        <div className="user-chip">
          <UserCircle2 size={30} />
          <span>{app.user.displayName}</span>
        </div>
      </div>
      {!linked && (
        <div className="alert warn mb" data-testid="setup-hint">
          <ShieldAlert size={20} />
          <div>
            <strong>{t(d.issuer.certificate ? 'The generator certificate is not valid' : 'Link this generator with the Problem Editor')}</strong>
            <ol className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              <li>{t('Settings > License: save the link request (.slspreq).')}</li>
              <li>{t('Problem Editor > Settings > Licensing: Link generator... and save the certificate (.slspcert).')}</li>
              <li>{t('Settings > License: import the certificate. Then build course packages in the "license server" mode and import them with their .paukey files.')}</li>
            </ol>
          </div>
        </div>
      )}
      <div className="stat-grid">
        <StatCard icon={Layers} label={t('Total Licenses')} value={d.stats.total.toLocaleString()} color="blue" />
        <StatCard icon={CheckCircle2} label={t('Activated')} value={d.stats.activated.toLocaleString()} color="green" />
        <StatCard icon={Hourglass} label={t('Remaining')} value={d.stats.remaining.toLocaleString()} color="amber" />
        <StatCard icon={BookOpen} label={t('Courses')} value={d.stats.courses.toLocaleString()} color="purple" />
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 0.9fr) minmax(0, 1.25fr)' }}>
        <Card title={t('Quick Actions')}>
          <div className="quick-grid">
            {quick.map((q) => {
              const Icon = q.icon;
              return (
                <button key={q.label} className={'quick-tile ' + q.cls} onClick={q.go}>
                  <Icon size={44} />
                  <span>{t(q.label)}</span>
                </button>
              );
            })}
          </div>
        </Card>
        <Card title={t('Recent License Activities')}>
          {d.activities.length === 0 ? (
            <Empty title={t('No activity yet')} hint={t('Generated, activated and verified licenses appear here.')} />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{t('Time')}</th>
                  <th>{t('Operation')}</th>
                  <th>{t('Course')}</th>
                  <th>{t('License No.')}</th>
                </tr>
              </thead>
              <tbody>
                {d.activities.map((a, i) => (
                  <tr key={i}>
                    <td className="nowrap">{formatDateTime(a.at)}</td>
                    <td>
                      <span className="row" style={{ gap: 8 }}>
                        {operationIcon(a.operation)} {t(a.operation)}
                      </span>
                    </td>
                    <td>{a.courseTitle}</td>
                    <td className="mono small">{a.licenseNumber}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}
