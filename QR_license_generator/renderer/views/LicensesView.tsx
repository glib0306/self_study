/**
 * Licenses & Sync: the licensing office's offline control loop.
 *  - Import progress files (.slspsync) that Learning Explorers export in
 *    Settings > Synchronization: device reports, students, results.
 *  - Deactivate, re-activate or revoke issued licenses.
 *  - Export the signed license status file (.slspstatus) that carries those
 *    changes back to the devices when they import it.
 */
import React, { useState } from 'react';
import { Ban, Download, FileUp, PauseCircle, PlayCircle, RefreshCw, Search, ShieldCheck, Users } from 'lucide-react';
import { LicenseRecord, LicenseStatus, LICENSE_STATUS_LABELS, StatusExportResult, SyncImportSummary } from '../../shared/generator';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatDate, formatDateTime } from '../lib/format';
import { Badge, Card, Empty, PageHeader } from '../components/ui';

const STATUS_COLOR: Record<LicenseStatus, 'green' | 'amber' | 'red' | 'blue' | 'gray'> = {
  issued: 'blue',
  activated: 'green',
  deactivated: 'amber',
  revoked: 'red',
  expired: 'gray'
};

const PAGE_SIZE = 50;

export function LicensesView() {
  const app = useApp();
  const t = app.t;
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<LicenseStatus | 'all'>('all');
  const [page, setPage] = useState(1);
  const [imported, setImported] = useState<SyncImportSummary | null>(null);
  const [exported, setExported] = useState<StatusExportResult | null>(null);
  const [data, reload] = useLoad(() => api.licenses.list({ search, status, page, pageSize: PAGE_SIZE }), [search, status, page, app.version], { rows: [], total: 0, page: 1, pageSize: PAGE_SIZE });
  const [synced, reloadSynced] = useLoad(() => (app.can('students') ? api.sync.students() : Promise.resolve([])), [app.version], []);
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));

  const importFiles = async () => {
    const r = await app.run(() => api.sync.importFiles());
    if (r) {
      setImported(r);
      app.notify(t('{n} file(s) imported: {a} change(s) applied, {d} already known, {x} rejected.', { n: r.files, a: r.applied, d: r.duplicates, x: r.rejected }), r.filesFailed || r.rejected ? 'error' : 'success');
      reload();
      reloadSynced();
    }
  };
  const exportStatus = async () => {
    const r = await app.run(() => api.sync.exportStatus());
    if (r) {
      setExported(r);
      app.notify(t('License status saved to {path}. Give it to the students: their Learning Explorer applies it in Settings > Synchronization.', { path: r.file }), 'success');
    }
  };
  const change = async (l: LicenseRecord, action: 'activate' | 'deactivate' | 'revoke') => {
    let reason: string | null = '';
    if (action === 'revoke') {
      reason = await app.prompt({
        title: t('Revoke license'),
        label: t('Reason'),
        message: t('Revoking {course} for {device} cannot be undone. The course locks on that device when it imports the next license status file.', { course: l.courseTitle, device: l.bindId || t('any device') }),
        confirmText: t('Revoke')
      });
      if (reason === null) return;
    }
    const done = await app.run(() => api.licenses.setStatus([l.id], action, reason || ''), action === 'revoke' ? 'License revoked.' : action === 'deactivate' ? 'License deactivated.' : 'License re-activated.');
    if (done !== undefined) reload();
  };

  return (
    <div className="page">
      <PageHeader
        icon={ShieldCheck}
        title={t('Licenses & Sync')}
        subtitle={t('Import student progress, revoke or pause licenses, and send the license status back to the devices')}
        actions={
          <>
            <button className="btn" onClick={importFiles} data-testid="import-sync">
              <FileUp size={18} /> {t('Import progress files (.slspsync)')}
            </button>
            <button className="btn primary" onClick={exportStatus} data-testid="export-status">
              <Download size={18} /> {t('Export license status (.slspstatus)')}
            </button>
          </>
        }
      />

      {(imported || exported) && (
        <div className="split mb" style={{ gridTemplateColumns: '1fr 1fr' }}>
          {imported ? (
            <Card title={t('Last import')} icon={FileUp}>
              <div className="kv" data-testid="sync-summary">
                <div>{t('Files')}</div>
                <div>
                  {imported.files} {imported.filesFailed ? '(' + t('{n} failed', { n: imported.filesFailed }) + ')' : ''}
                </div>
                <div>{t('Devices')}</div>
                <div className="mono small">{imported.devices.join(', ') || '—'}</div>
                <div>{t('Changes applied')}</div>
                <div>{imported.applied}</div>
                <div>{t('Already imported')}</div>
                <div>{imported.duplicates}</div>
                <div>{t('Rejected')}</div>
                <div>{imported.rejected}</div>
                <div>{t('Students / results')}</div>
                <div>
                  {imported.students} / {imported.results}
                </div>
              </div>
              {imported.reasons.length > 0 && (
                <ul className="small muted mt">
                  {imported.reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              )}
            </Card>
          ) : (
            <div />
          )}
          {exported ? (
            <Card title={t('Last status file')} icon={Download}>
              <div className="kv" data-testid="status-summary">
                <div>{t('File')}</div>
                <div className="small" style={{ wordBreak: 'break-all' }}>
                  {exported.file}
                </div>
                <div>{t('Licenses listed')}</div>
                <div>{exported.entries}</div>
                <div>{t('Revoked / deactivated / re-activated')}</div>
                <div>
                  {exported.revoked} / {exported.deactivated} / {exported.reactivated}
                </div>
              </div>
            </Card>
          ) : (
            <div />
          )}
        </div>
      )}

      <Card
        title={t('Issued licenses')}
        icon={ShieldCheck}
        actions={
          <div className="row" style={{ gap: 8 }}>
            <div className="search-box" style={{ minWidth: 260 }}>
              <Search size={16} />
              <input
                placeholder={t('Course, machine ID, student…')}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                data-testid="license-search"
              />
            </div>
            <select
              className="select"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as LicenseStatus | 'all');
                setPage(1);
              }}
              data-testid="license-status-filter"
            >
              <option value="all">{t('All statuses')}</option>
              {(Object.keys(LICENSE_STATUS_LABELS) as LicenseStatus[]).map((s) => (
                <option key={s} value={s}>
                  {t(LICENSE_STATUS_LABELS[s])}
                </option>
              ))}
            </select>
          </div>
        }
      >
        {data.rows.length === 0 ? (
          <Empty title={t('No licenses')} hint={t('Licenses appear here when you create license QR codes on the Courses page.')} />
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>{t('Course')}</th>
                  <th>{t('Machine ID')}</th>
                  <th>{t('Issued')}</th>
                  <th>{t('Expires')}</th>
                  <th>{t('Status')}</th>
                  <th className="right">{t('Actions')}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((l) => (
                  <tr key={l.id} data-testid="license-row" data-status={l.status} data-id={l.id}>
                    <td>
                      {l.courseTitle} <span className="muted small">v{l.versionLabel}</span>
                      {l.studentName && <div className="small muted">{l.studentName}</div>}
                    </td>
                    <td className="mono small">{l.machineBound ? l.bindId || t('not bound yet') : t('any device')}</td>
                    <td className="small">{formatDate(l.issuedAt)}</td>
                    <td className="small">{l.validUntil ? formatDate(l.validUntil) : t('No expiry')}</td>
                    <td>
                      <Badge color={STATUS_COLOR[l.status]}>{t(LICENSE_STATUS_LABELS[l.status])}</Badge>
                      {l.revokeReason && <div className="small muted">{l.revokeReason}</div>}
                    </td>
                    <td className="right" style={{ whiteSpace: 'nowrap' }}>
                      {l.status !== 'revoked' && (
                        <>
                          {l.status === 'deactivated' ? (
                            <button className="btn sm" onClick={() => change(l, 'activate')} title={t('Re-activate')} data-testid="license-activate">
                              <PlayCircle size={14} /> {t('Re-activate')}
                            </button>
                          ) : (
                            <button className="btn sm" onClick={() => change(l, 'deactivate')} title={t('Deactivate')} data-testid="license-deactivate">
                              <PauseCircle size={14} /> {t('Deactivate')}
                            </button>
                          )}{' '}
                          <button className="btn sm danger" onClick={() => change(l, 'revoke')} title={t('Revoke')} data-testid="license-revoke">
                            <Ban size={14} /> {t('Revoke')}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row mt" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('{n} license(s)', { n: data.total })}</span>
              {pages > 1 && (
                <div className="row" style={{ gap: 6 }}>
                  <button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    ‹
                  </button>
                  <span className="small">
                    {page} / {pages}
                  </span>
                  <button className="btn sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                    ›
                  </button>
                </div>
              )}
            </div>
          </>
        )}
        <div className="small muted mt">
          {t('Changes take effect on a device when it imports the license status file. Deactivated licenses can be re-activated; revoked licenses cannot.')}
        </div>
      </Card>

      {app.can('students') && (
        <Card
          title={t('Synchronized students')}
          icon={Users}
          className="mt"
          actions={
            <button className="btn sm" onClick={reloadSynced} title={t('Refresh')}>
              <RefreshCw size={14} />
            </button>
          }
        >
          {synced.length === 0 ? (
            <Empty title={t('No progress imported yet')} hint={t('Students export a progress file in Learning Explorer (Settings > Synchronization) and give it to you.')} />
          ) : (
            <table className="table" data-testid="synced-students">
              <thead>
                <tr>
                  <th>{t('Student')}</th>
                  <th>{t('Machine ID')}</th>
                  <th className="right">{t('Sections completed')}</th>
                  <th className="right">{t('Results')}</th>
                  <th className="right">{t('Learning score')}</th>
                  <th>{t('Last synchronized')}</th>
                </tr>
              </thead>
              <tbody>
                {synced.map((s) => (
                  <tr key={s.id}>
                    <td>
                      {s.displayName} <span className="muted small">{s.username}</span>
                    </td>
                    <td className="mono small">
                      {s.deviceId} <span className="muted">{s.platform}</span>
                    </td>
                    <td className="right">{s.sectionsCompleted}</td>
                    <td className="right">{s.results}</td>
                    <td className="right">{s.learningScore === null ? '—' : s.learningScore}</td>
                    <td className="small">{formatDateTime(s.lastSyncedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
    </div>
  );
}
