/** Manage Licenses: search, view, bind, edit, activate, deactivate, revoke, export and print licenses. */
import React, { useEffect, useState } from 'react';
import { BookOpen, CalendarDays, CheckCircle2, Download, Eye, Hourglass, Layers, Monitor, Pause, Pencil, Printer, QrCode, Search, ShieldCheck, Smartphone, Trash2, X, XCircle, Ban, PauseCircle } from 'lucide-react';
import { CoursePackage, LICENSE_KIND_LABELS, LICENSE_STATUS_LABELS, LicenseDetail, LicenseFilter, LicensePage, LicenseRecord, LicenseStats, LicenseStatus, Student } from '../../shared/generator';
import { api } from '../lib/api';
import { AppContextValue, useApp, useLoad } from '../lib/app';
import { formatDate, formatDateTime, localDateInput } from '../lib/format';
import { Badge, Card, CopyButton, Empty, Modal, PageHeader, Pagination, Spinner, StatCard } from '../components/ui';

/** Filters of Manage Licenses, kept while the application runs (restored when coming back to the page). */
let remembered: LicenseFilter = { search: '', packageId: null, status: 'all', period: 'all', page: 1, pageSize: 10 };

export function StatusBadge(props: { status: LicenseStatus; t: (s: string) => string }) {
  const t = props.t;
  const s = props.status;
  const color = s === 'activated' ? 'green' : s === 'issued' ? 'amber' : s === 'revoked' ? 'red' : 'gray';
  const Icon = s === 'activated' ? CheckCircle2 : s === 'issued' ? Hourglass : s === 'revoked' ? Ban : s === 'deactivated' ? PauseCircle : CalendarDays;
  return (
    <Badge color={color}>
      <Icon size={14} /> {t(LICENSE_STATUS_LABELS[s])}
    </Badge>
  );
}

/** Exports the signed license status file (.slspstatus) for the Learning Explorers. */
export async function exportStatusFile(app: AppContextValue): Promise<void> {
  const t = app.t;
  const r = await app.run(() => api.sync.exportStatus());
  if (!r) return;
  app.notify(
    t('License status file saved: {r} revoked, {d} deactivated, {a} active again.', { r: r.revoked, d: r.deactivated, a: r.reactivated }) +
      (r.outOfScope ? '\n' + t('{n} license(s) of courses outside the generator certificate were left out.', { n: r.outOfScope }) : '') +
      '\n' + t("Give the file to the students' devices. In Learning Explorer: Settings > Synchronization > Import license status file."),
    'success'
  );
}

function LicenseModal(props: { id: string; onClose: () => void; onChanged: () => void }) {
  const app = useApp();
  const t = app.t;
  const [d, reload] = useLoad<LicenseDetail | null>(() => api.licenses.detail(props.id), [props.id], null);
  const [students] = useLoad<Student[]>(() => api.students.list(), [], []);
  const [device, setDevice] = useState('');
  const [studentId, setStudentId] = useState('');
  useEffect(() => {
    if (d) setStudentId(d.studentId || '');
  }, [d]);
  if (!d)
    return (
      <Modal title={t('License')} onClose={props.onClose}>
        <Spinner />
      </Modal>
    );
  const canBind = d.machineBound && (d.status === 'issued' || d.status === 'activated');
  const bindNow = async (rebind: boolean) => {
    const r = await app.run(() => api.licenses.bind(d.id, device, studentId || null, rebind), rebind ? 'New QR code issued for the device.' : 'License bound and QR code issued.');
    if (r) {
      setDevice('');
      reload();
      props.onChanged();
    }
  };
  return (
    <Modal title={t('License') + ' ' + d.number} onClose={props.onClose} size="wide">
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) 320px', alignItems: 'start' }}>
        <div>
          <div className="kv wide">
            <div>{t('License Number')}</div>
            <div className="mono" style={{ fontWeight: 700 }}>
              {d.number} <CopyButton text={d.number} title={t('Copy license number')} />
            </div>
            <div>{t('Course')}</div>
            <div>
              {d.courseTitle} (v{d.versionLabel})
            </div>
            <div>{t('Type')}</div>
            <div>{t(LICENSE_KIND_LABELS[d.kind])}</div>
            <div>{t('Status')}</div>
            <div>
              <StatusBadge status={d.status} t={t} />
            </div>
            <div>{t('Device')}</div>
            <div className="mono">{d.machineBound ? d.bindId || t('Unbound') : t('Any device')}</div>
            <div>{t('Student')}</div>
            <div>{d.studentName ? d.studentNo + ' – ' + d.studentName : '-'}</div>
            <div>{t('Expiry Date')}</div>
            <div>{d.validUntil ? formatDate(d.validUntil) : t('Permanent')}</div>
            <div>{t('Issued')}</div>
            <div>{formatDateTime(d.issuedAt)}</div>
            <div>{t('Activated')}</div>
            <div>{formatDateTime(d.activatedAt)}</div>
            {d.buyerName && (
              <>
                <div>{t('Buyer')}</div>
                <div>{d.buyerName}</div>
              </>
            )}
            {d.price !== null && (
              <>
                <div>{t('Price')}</div>
                <div>
                  {d.price} {d.currency}
                </div>
              </>
            )}
            {d.revokeReason && (
              <>
                <div>{t('Reason')}</div>
                <div>{d.revokeReason}</div>
              </>
            )}
            <div>{t('Reported by devices')}</div>
            <div data-testid="license-usage">
              {d.usage.length === 0 ? (
                <span className="muted">{t('No device has reported this license in a sync file yet.')}</span>
              ) : (
                d.usage.map((u) => (
                  <div key={u.deviceId} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <Smartphone size={15} />
                    <span className="mono">{u.deviceId}</span>
                    {u.deviceName && <span className="small muted">{u.deviceName}</span>}
                    {u.active ? <Badge color="green">{t('Activated on device')}</Badge> : <Badge color="gray">{t('Removed from device')}</Badge>}
                    <span className="small muted">{formatDateTime(u.active ? u.activatedAt : u.deactivatedAt)}</span>
                  </div>
                ))
              )}
              {d.usage.some((u) => u.active) && (d.status === 'revoked' || d.status === 'deactivated') && (
                <div className="small" style={{ color: '#b45309', marginTop: 4 }}>
                  {t('Still active on a device: export a license status file and give it to that device.')}
                </div>
              )}
            </div>
          </div>
          {canBind && (
            <div className="bind-box">
              <div className="section-label">{d.bindId ? t('Move to another device (re-bind)') : t('Bind to the student device')}</div>
              <textarea
                className="textarea mono small"
                rows={2}
                placeholder={t('The purchase request code (SLSP-REQ2...) from the student device. A device ID alone is not accepted.')}
                value={device}
                onChange={(e) => setDevice(e.target.value.trim())}
                data-testid="bind-device"
              />
              <div className="row mt" style={{ gap: 8 }}>
                <select className="select" value={studentId} onChange={(e) => setStudentId(e.target.value)} style={{ maxWidth: 260 }}>
                  <option value="">{t('(no student)')}</option>
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.studentNo} – {s.name}
                    </option>
                  ))}
                </select>
                <button
                  className="btn primary"
                  disabled={!device}
                  onClick={async () => {
                    if (d.bindId) {
                      const ok = await app.confirm({
                        title: t('Re-bind license'),
                        message: t('A new QR code is issued for the new device. The old QR code keeps working on the old device until it expires, because offline devices cannot be informed.'),
                        confirmText: t('Re-bind')
                      });
                      if (!ok) return;
                    }
                    bindNow(!!d.bindId);
                  }}
                  data-testid="bind-btn"
                >
                  <Monitor size={16} /> {t(d.bindId ? 'Re-bind' : 'Bind and issue QR')}
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="qr-panel">
          {d.qrDataUrl ? (
            <>
              <img src={d.qrDataUrl} alt="QR" data-testid="license-qr" />
              <div className="small muted">
                {t(d.needsNumber ? 'Older license: the student also enters the license number once when activating it.' : 'Scanning this QR code activates the license; the student does not type the license number.')}
              </div>
              <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
                <button className="btn" onClick={() => app.run(() => api.licenses.print([d.id]), 'Sent to the printer.')}>
                  <Printer size={16} /> {t('Print')}
                </button>
                <button className="btn" onClick={() => app.run(() => api.licenses.pdf([d.id]), 'PDF saved.')}>
                  <Download size={16} /> PDF
                </button>
              </div>
            </>
          ) : (
            <div className="qr-placeholder">
              <QrCode size={64} />
              <div className="small muted">{t(d.machineBound && !d.bindId ? 'The QR code is created when the license is bound to a device.' : 'No QR code (license not active).')}</div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

function EditModal(props: { license: LicenseRecord; onClose: () => void; onSaved: () => void }) {
  const app = useApp();
  const t = app.t;
  const l = props.license;
  const [students] = useLoad<Student[]>(() => api.students.list(), [], []);
  const [form, setForm] = useState({
    studentId: l.studentId || '',
    validUntil: l.validUntil ? localDateInput(l.validUntil) : '',
    buyerName: l.buyerName,
    price: l.price === null ? '' : String(l.price),
    currency: l.currency,
    notes: l.notes
  });
  const save = async () => {
    const r = await app.run(
      () =>
        api.licenses.update(l.id, {
          studentId: form.studentId || null,
          validUntil: form.validUntil || null,
          buyerName: form.buyerName,
          price: form.price === '' ? null : Number(form.price),
          currency: form.currency,
          notes: form.notes
        }),
      'License saved.'
    );
    if (r) props.onSaved();
  };
  return (
    <Modal
      title={t('Edit License') + ' ' + l.number}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            {t('Cancel')}
          </button>
          <button className="btn primary" onClick={save}>
            {t('Save')}
          </button>
        </>
      }
    >
      <div className="form-grid" onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && save()}>
        <label>{t('Student')}</label>
        <select className="select" value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })}>
          <option value="">{t('(no student)')}</option>
          {students.map((s) => (
            <option key={s.id} value={s.id}>
              {s.studentNo} – {s.name}
            </option>
          ))}
        </select>
        <label>{t('Expiry Date')}</label>
        <input className="input" type="date" value={form.validUntil} onChange={(e) => setForm({ ...form, validUntil: e.target.value })} />
        <label>{t('Buyer')}</label>
        <input className="input" value={form.buyerName} onChange={(e) => setForm({ ...form, buyerName: e.target.value })} />
        <label>{t('Price')}</label>
        <div className="row" style={{ gap: 8 }}>
          <input className="input" type="number" min={0} step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          <input className="input" style={{ maxWidth: 100 }} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} />
        </div>
        <label>{t('Notes')}</label>
        <textarea className="textarea" rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </div>
      {l.hasToken && <div className="small muted mt">{t('Changing the expiry date issues a new QR code; the student must activate it again.')}</div>}
    </Modal>
  );
}

export function LicensesView() {
  const app = useApp();
  const t = app.t;
  const [filter, setFilter] = useState<LicenseFilter>(remembered);
  const [search, setSearch] = useState(remembered.search || '');
  const [data, reload] = useLoad<LicensePage | null>(() => api.licenses.list(filter), [filter, app.version], null);
  const [stats] = useLoad<LicenseStats | null>(() => api.licenses.stats(null), [app.version], null);
  const [packages] = useLoad<CoursePackage[]>(() => api.packages.list(), [], []);
  const [selected, setSelected] = useState<string[]>([]);
  const [viewing, setViewing] = useState<string | null>(app.params.licenseId || null);
  const [editing, setEditing] = useState<LicenseRecord | null>(null);

  useEffect(() => {
    const h = setTimeout(() => setFilter((f) => (f.search === search ? f : { ...f, search, page: 1 })), 300);
    return () => clearTimeout(h);
  }, [search]);
  useEffect(() => {
    remembered = filter;
    setSelected([]);
  }, [filter]);

  const rows = data ? data.rows : [];
  const one = selected.length === 1 ? rows.find((r) => r.id === selected[0]) || null : null;
  const changed = () => {
    reload();
    app.bump();
  };
  const act = async (action: 'activate' | 'deactivate' | 'revoke', ids: string[] = selected) => {
    if (!ids.length) return;
    const single = ids.length === 1 ? rows.find((r) => r.id === ids[0]) || null : null;
    if (action === 'activate' && single && single.machineBound && !single.bindId) {
      setViewing(single.id);
      return;
    }
    let reason: string | null = '';
    if (action === 'revoke') {
      reason = await app.prompt({
        title: t('Revoke License'),
        label: t('Reason'),
        message: t('Revocation is permanent. Devices keep a license they already activated until they receive a license status file from this generator.'),
        confirmText: t('Revoke')
      });
      if (reason === null) return;
    }
    const n = await app.run(() => api.licenses.setStatus(ids, action, reason));
    if (n !== undefined) {
      app.notify(t('{n} license(s) updated.', { n }), 'success');
      changed();
      // Devices learn about revocations only through the status file (no server).
      if (n > 0 && action !== 'activate') {
        const ok = await app.confirm({
          title: t('Block the course on the devices'),
          message: t("Export a license status file and give it to the students' devices so the course is blocked there."),
          confirmText: t('Export Status File')
        });
        if (ok) await exportStatusFile(app);
      }
    }
  };
  const remove = async () => {
    if (!selected.length) return;
    const ok = await app.confirm({ title: t('Delete'), message: t('Delete {n} license record(s)? This cannot be undone.', { n: selected.length }), danger: true, confirmText: t('Delete') });
    if (!ok) return;
    const n = await app.run(() => api.licenses.remove(selected));
    if (n !== undefined) {
      setSelected([]);
      app.notify(t('{n} license(s) deleted.', { n }), 'success');
      changed();
    }
  };
  const print = async (ids: string[]) => {
    const r = await app.run(() => api.licenses.print(ids));
    if (r) app.notify(t('{n} license card(s) sent to the printer.', { n: r.count }) + (r.skipped ? ' ' + t('{n} skipped (no QR code yet, or not active).', { n: r.skipped }) : ''), r.skipped ? 'info' : 'success');
  };
  const allOnPage = rows.length > 0 && rows.every((r) => selected.indexOf(r.id) >= 0);

  return (
    <div className="page" data-testid="licenses">
      <PageHeader icon={Layers} title={t('Manage Licenses')} subtitle={t('View, search, edit, activate, deactivate, or revoke generated licenses')} />
      {stats && (
        <div className="stat-grid">
          <StatCard icon={Layers} label={t('Total Licenses')} value={stats.total.toLocaleString()} color="blue" />
          <StatCard icon={CheckCircle2} label={t('Activated')} value={stats.activated.toLocaleString()} color="green" />
          <StatCard icon={Hourglass} label={t('Remaining')} value={stats.remaining.toLocaleString()} color="amber" />
          <StatCard icon={BookOpen} label={t('Courses')} value={stats.courses.toLocaleString()} color="purple" />
        </div>
      )}
      <div className="filter-bar">
        <div className="search-box grow">
          <Search size={18} />
          <input className="input" placeholder={t('Search by license number, course, or student...')} value={search} onChange={(e) => setSearch(e.target.value)} data-testid="search" />
        </div>
        <select className="select" value={filter.packageId || ''} onChange={(e) => setFilter({ ...filter, packageId: e.target.value || null, page: 1 })}>
          <option value="">{t('All Courses')}</option>
          {packages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title} (v{p.versionLabel})
            </option>
          ))}
        </select>
        <select className="select" value={filter.status || 'all'} onChange={(e) => setFilter({ ...filter, status: e.target.value as LicenseFilter['status'], page: 1 })}>
          <option value="all">{t('All Status')}</option>
          {(Object.keys(LICENSE_STATUS_LABELS) as LicenseStatus[]).map((s) => (
            <option key={s} value={s}>
              {t(LICENSE_STATUS_LABELS[s])}
            </option>
          ))}
        </select>
        <select className="select" value={filter.period || 'all'} onChange={(e) => setFilter({ ...filter, period: e.target.value, page: 1 })}>
          <option value="all">{t('All Time')}</option>
          <option value="today">{t('Today')}</option>
          <option value="7d">{t('Last 7 days')}</option>
          <option value="30d">{t('Last 30 days')}</option>
          <option value="year">{t('Last 12 months')}</option>
        </select>
      </div>
      <Card>
        {!data ? (
          <Spinner />
        ) : rows.length === 0 ? (
          filter.search || filter.packageId || (filter.status && filter.status !== 'all') || (filter.period && filter.period !== 'all') ? (
            <Empty
              icon={Search}
              title={t('No licenses found')}
              hint={t('No license matches the search and filters.')}
              action={
                <button
                  className="btn"
                  onClick={() => {
                    setSearch('');
                    setFilter({ ...filter, search: '', packageId: null, status: 'all', period: 'all', page: 1 });
                  }}
                >
                  {t('Clear filters')}
                </button>
              }
            />
          ) : (
            <Empty
              icon={QrCode}
              title={t('No licenses found')}
              hint={t('Generate licenses on the Generate License page.')}
              action={
                app.can('licenses') ? (
                  <button className="btn primary" onClick={() => app.navigate('generate')}>
                    <QrCode size={16} /> {t('Generate License (QR)')}
                  </button>
                ) : undefined
              }
            />
          )
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 36 }}>
                  <input type="checkbox" checked={allOnPage} onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])} />
                </th>
                <th>{t('No.')}</th>
                <th>{t('License Number')}</th>
                <th>{t('Course')}</th>
                <th>{t('Type')}</th>
                <th>{t('Device')}</th>
                <th>{t('Status')}</th>
                <th>{t('Expiry Date')}</th>
                <th className="right">{t('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id} className={selected.indexOf(r.id) >= 0 ? 'selected' : ''}>
                  <td>
                    <input type="checkbox" checked={selected.indexOf(r.id) >= 0} onChange={(e) => setSelected(e.target.checked ? selected.concat([r.id]) : selected.filter((x) => x !== r.id))} />
                  </td>
                  <td>{(data.page - 1) * data.pageSize + i + 1}</td>
                  <td className="mono nowrap" style={{ fontWeight: 600 }}>
                    {r.number} <CopyButton text={r.number} title={t('Copy license number')} />
                  </td>
                  <td>{r.courseTitle}</td>
                  <td>{t(LICENSE_KIND_LABELS[r.kind].replace(' (Student)', ''))}</td>
                  <td>
                    <span className="row" style={{ gap: 6 }} title={r.bindId || ''}>
                      <Monitor size={18} color={r.bindId || !r.machineBound ? '#1e3a8a' : '#94a3b8'} /> {t(!r.machineBound ? 'Any device' : r.bindId ? 'Bound' : 'Unbound')}
                    </span>
                  </td>
                  <td>
                    <StatusBadge status={r.status} t={t} />
                  </td>
                  <td>{r.validUntil ? formatDate(r.validUntil) : t('Permanent')}</td>
                  <td className="right nowrap">
                    <button className="icon-btn" title={t('View')} onClick={() => setViewing(r.id)}>
                      <Eye size={18} color="#2563eb" />
                    </button>
                    <button className="icon-btn" title={t('Edit')} onClick={() => setEditing(r)}>
                      <Pencil size={18} color="#2563eb" />
                    </button>
                    <button
                      className="icon-btn"
                      title={t('Revoke')}
                      disabled={r.status === 'revoked'}
                      onClick={() => act('revoke', [r.id])}
                    >
                      <XCircle size={18} color="#dc2626" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data && data.total > 0 && (
          <div className="row mt" style={{ justifyContent: 'space-between' }}>
            <div className="small">
              {t('Showing {a} – {b} of {n}', { a: (data.page - 1) * data.pageSize + 1, b: Math.min(data.total, data.page * data.pageSize), n: data.total.toLocaleString() })}
              {selected.length > 0 && ' · ' + t('{n} selected', { n: selected.length })}
            </div>
            <Pagination page={data.page} total={data.total} pageSize={data.pageSize} onPage={(p) => setFilter({ ...filter, page: p })} />
          </div>
        )}
      </Card>
      <div className="row wrap action-bar">
        <button className="btn success lg" disabled={!selected.length} onClick={() => act('activate')}>
          <CheckCircle2 size={18} /> {t('Activate')}
        </button>
        <button className="btn warning lg" disabled={!selected.length} onClick={() => act('deactivate')}>
          <Pause size={18} /> {t('Deactivate')}
        </button>
        <button className="btn danger lg" disabled={!selected.length} onClick={() => act('revoke')}>
          <X size={18} /> {t('Revoke')}
        </button>
        <button className="btn primary lg" disabled={!one} onClick={() => one && setEditing(one)}>
          <Pencil size={18} /> {t('Edit')}
        </button>
        <button className="btn lg" disabled={!one} onClick={() => one && setViewing(one.id)}>
          <QrCode size={18} /> {t('View QR')}
        </button>
        <button className="btn lg" onClick={() => app.run(() => (selected.length ? api.licenses.exportCsv(selected) : api.licenses.exportFilterCsv(filter)), 'Exported.')}>
          <Download size={18} /> {t('Export (CSV)')}
        </button>
        <button className="btn lg" disabled={!selected.length} onClick={() => print(selected)}>
          <Printer size={18} /> {t('Print QR Codes')}
        </button>
        <button className="btn lg" onClick={() => exportStatusFile(app)} title={t('Signed list of revoked, deactivated and re-activated licenses for the Learning Explorers')} data-testid="export-status">
          <ShieldCheck size={18} /> {t('Export Status File')}
        </button>
        <button className="btn danger-soft lg" disabled={!selected.length} onClick={remove}>
          <Trash2 size={18} /> {t('Delete')}
        </button>
      </div>
      {viewing && <LicenseModal id={viewing} onClose={() => setViewing(null)} onChanged={changed} />}
      {editing && (
        <EditModal
          license={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            changed();
          }}
        />
      )}
    </div>
  );
}
