/** Students & Devices: student accounts and the learning devices licenses are bound to. */
import React, { useEffect, useState } from 'react';
import { CheckCircle2, Download, Eye, Monitor, Pause, Pencil, Plus, RefreshCw, Search, Smartphone, Trash2, Upload, Users, Ban } from 'lucide-react';
import { Device, Student, SyncedStudent, SyncImportSummary } from '../../shared/generator';
import { api } from '../lib/api';
import { AppContextValue, useApp, useLoad } from '../lib/app';
import { formatDateTime } from '../lib/format';
import { Badge, Card, Empty, Modal, PageHeader, Pagination, Spinner, StatCard } from '../components/ui';

function StudentForm(props: { student: Student | null; onClose: () => void; onSaved: () => void }) {
  const app = useApp();
  const t = app.t;
  const s = props.student;
  const [form, setForm] = useState({ studentNo: s ? s.studentNo : '', name: s ? s.name : '', email: s ? s.email : '', phone: s ? s.phone : '', organization: s ? s.organization : '', status: s ? s.status : 'active', notes: s ? s.notes : '' });
  useEffect(() => {
    if (!s) api.students.nextNo().then((no) => setForm((f) => ({ ...f, studentNo: f.studentNo || no })));
  }, [s]);
  const save = async () => {
    const r = await app.run(() => (s ? api.students.update(s.id, form) : api.students.create(form)), 'Saved.');
    if (r) props.onSaved();
  };
  return (
    <Modal
      title={t(s ? 'Edit Student' : 'Add Student')}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            {t('Cancel')}
          </button>
          <button className="btn primary" onClick={save} data-testid="save-student">
            {t('Save')}
          </button>
        </>
      }
    >
      <div className="form-grid" onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && save()}>
        <label>{t('Student ID')}</label>
        <input className="input" value={form.studentNo} onChange={(e) => setForm({ ...form, studentNo: e.target.value })} />
        <label>{t('Student Name')}</label>
        <input className="input" autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} data-testid="student-name" />
        <label>{t('E-mail')}</label>
        <input className="input" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <label>{t('Phone')}</label>
        <input className="input" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        <label>{t('Organization')}</label>
        <input className="input" value={form.organization} onChange={(e) => setForm({ ...form, organization: e.target.value })} />
        <label>{t('Status')}</label>
        <select className="select" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as 'active' | 'inactive' })}>
          <option value="active">{t('Active')}</option>
          <option value="inactive">{t('Inactive')}</option>
        </select>
        <label>{t('Notes')}</label>
        <textarea className="textarea" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </div>
    </Modal>
  );
}

function DeviceForm(props: { device: Device; onClose: () => void; onSaved: () => void }) {
  const app = useApp();
  const t = app.t;
  const d = props.device;
  // All students (the page list may be filtered by the search).
  const [students] = useLoad<Student[]>(() => api.students.list(), [], []);
  const [form, setForm] = useState({ label: d.label, status: d.status, studentId: d.studentId || '' });
  return (
    <Modal
      title={t('Device') + ' ' + d.deviceId}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            {t('Cancel')}
          </button>
          <button
            className="btn primary"
            onClick={async () => {
              if (await app.run(() => api.students.updateDevice(d.id, { ...form, studentId: form.studentId || null }), 'Saved.')) props.onSaved();
            }}
          >
            {t('Save')}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label>{t('Label')}</label>
        <input className="input" value={form.label} placeholder={t('e.g. Classroom PC 3')} onChange={(e) => setForm({ ...form, label: e.target.value })} />
        <label>{t('Student')}</label>
        <select className="select" value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })}>
          <option value="">{t('(no student)')}</option>
          {students.map((s) => (
            <option key={s.id} value={s.id}>
              {s.studentNo} – {s.name}
            </option>
          ))}
        </select>
        <label>{t('Status')}</label>
        <select className="select" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as 'active' | 'blocked' })}>
          <option value="active">{t('Active')}</option>
          <option value="blocked">{t('Blocked (no new licenses)')}</option>
        </select>
        <label>{t('Device keys')}</label>
        <div className="col" style={{ gap: 6 }}>
          <div className="small">{d.keysAt ? t('Registered {d}', { d: formatDateTime(d.keysAt) }) : t('Not registered yet (no signed purchase request or sync file received)')}</div>
          {d.keysAt && app.can('settings') && (
            <div>
              <button
                className="btn sm danger"
                data-testid="reset-device-keys"
                onClick={async () => {
                  const ok = await app.confirm({
                    title: t('Reset device keys'),
                    message: t(
                      'Only do this when the student reinstalled Learning Explorer on this device. The next signed purchase request or sync file with this device ID registers new keys; until then no license can be re-issued for it. Licenses issued before keep working only on the old installation.'
                    ),
                    danger: true,
                    confirmText: t('Reset device keys')
                  });
                  if (ok && (await app.run(() => api.students.resetDeviceKeys(d.id), 'Device keys reset.'))) props.onSaved();
                }}
              >
                {t('Reset device keys')}
              </button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Toast text for the result of a sync file import. */
export function syncSummaryText(t: AppContextValue['t'], r: SyncImportSummary): string {
  const lines = [
    t('{f} file(s): {a} change(s) applied, {d} already imported, {i} superseded, {r} rejected.', { f: r.files, a: r.applied, d: r.duplicates, i: r.ignored, r: r.rejected }),
    t('{s} student profile(s), {n} result(s) from {v} device(s).', { s: r.students, n: r.results, v: r.devices.length })
  ];
  if (r.filesFailed) lines.push(t('{n} file(s) could not be imported.', { n: r.filesFailed }));
  if (r.blockedDevices.length) lines.push(t('Blocked device(s): {d}. Their reports were recorded; blocking does not change them.', { d: r.blockedDevices.join(', ') }));
  if (r.reasons.length) lines.push(r.reasons.slice(0, 5).join('\n') + (r.reasons.length > 5 ? '\n…' : ''));
  return lines.join('\n');
}

/** Imports .slspsync files (multi-select) and shows the summary. */
export async function importSyncFiles(app: AppContextValue): Promise<boolean> {
  const r = await app.run(() => api.sync.importFiles());
  if (!r) return false;
  app.notify(syncSummaryText(app.t, r), r.filesFailed || r.rejected ? 'error' : 'success');
  return true;
}

export function StudentsView() {
  const app = useApp();
  const t = app.t;
  const [tab, setTab] = useState<'students' | 'synced' | 'devices'>('students');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [students, reload] = useLoad<Student[] | null>(() => api.students.list(query), [query, app.version], null);
  const [devices, reloadDevices] = useLoad<Device[] | null>(() => api.students.devices(query), [query, app.version], null);
  const [synced, reloadSynced] = useLoad<SyncedStudent[] | null>(() => (tab === 'synced' ? api.sync.students(query) : Promise.resolve([])), [query, tab, app.version], null);
  const [counts] = useLoad<{ total: number; active: number; inactive: number; devices: number } | null>(() => api.students.counts(), [app.version], null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<Student | null | 'new'>(null);
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [viewing, setViewing] = useState<Student | null>(null);
  const pageSize = 10;

  useEffect(() => {
    const h = setTimeout(() => {
      setQuery(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(h);
  }, [search]);
  useEffect(() => setSelected([]), [tab, query]);

  const changed = () => {
    reload();
    reloadDevices();
    reloadSynced();
    app.bump();
  };
  const sList = students || [];
  const dList = devices || [];
  const yList = synced || [];
  const rows = tab === 'students' ? sList.slice((page - 1) * pageSize, page * pageSize) : [];
  const dRows = tab === 'devices' ? dList.slice((page - 1) * pageSize, page * pageSize) : [];
  const yRows = tab === 'synced' ? yList.slice((page - 1) * pageSize, page * pageSize) : [];
  const total = tab === 'students' ? sList.length : tab === 'synced' ? yList.length : dList.length;
  const importSync = async () => {
    if (await importSyncFiles(app)) changed();
  };
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  useEffect(() => {
    if (page > lastPage) setPage(lastPage);
  }, [page, lastPage]);
  const one = selected.length === 1 ? sList.find((s) => s.id === selected[0]) || null : null;

  const removeStudents = async (ids: string[]) => {
    if (!ids.length) return;
    const ok = await app.confirm({ title: t('Delete'), message: t('Delete {n} student(s)? Their licenses are kept but no longer assigned.', { n: ids.length }), danger: true, confirmText: t('Delete') });
    if (ok && (await app.run(() => api.students.remove(ids), 'Deleted.')) !== undefined) {
      setSelected([]);
      changed();
    }
  };

  return (
    <div className="page" data-testid="students">
      <PageHeader icon={Users} title={t('Students & Devices')} subtitle={t('Manage student accounts and authorized learning devices')} />
      {counts && (
        <div className="stat-grid">
          <StatCard icon={Users} label={t('Total Students')} value={counts.total.toLocaleString()} color="blue" />
          <StatCard icon={CheckCircle2} label={t('Active Students')} value={counts.active.toLocaleString()} color="green" />
          <StatCard icon={Pause} label={t('Inactive Students')} value={counts.inactive.toLocaleString()} color="amber" />
          <StatCard icon={Monitor} label={t('Total Devices')} value={counts.devices.toLocaleString()} color="purple" />
        </div>
      )}
      <div className="filter-bar">
        <button
          className={'btn ' + (tab === 'students' ? 'primary' : 'soft')}
          onClick={() => {
            setTab('students');
            setPage(1);
          }}
        >
          <Users size={18} /> {t('Students')}
        </button>
        <button
          className={'btn ' + (tab === 'synced' ? 'primary' : 'soft')}
          onClick={() => {
            setTab('synced');
            setPage(1);
          }}
          data-testid="synced-tab"
        >
          <Smartphone size={18} /> {t('Synced from devices')}
        </button>
        <button
          className={'btn ' + (tab === 'devices' ? 'primary' : 'soft')}
          onClick={() => {
            setTab('devices');
            setPage(1);
          }}
          data-testid="devices-tab"
        >
          <Monitor size={18} /> {t('Devices')}
        </button>
        <div className="search-box" style={{ marginLeft: 'auto', minWidth: 380 }}>
          <Search size={18} />
          <input className="input" placeholder={t('Search by student ID, name, or license...')} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      {tab === 'students' && (
        <div className="filter-bar">
          <button className="btn primary" onClick={() => setEditing('new')} data-testid="add-student">
            <Plus size={18} /> {t('Add Student')}
          </button>
          <button className="btn soft" disabled={!one} onClick={() => one && setEditing(one)}>
            <Pencil size={18} /> {t('Edit')}
          </button>
          <button
            className="btn soft"
            disabled={!selected.length}
            onClick={async () => {
              const status = one && one.status === 'inactive' ? 'active' : 'inactive';
              if ((await app.run(() => api.students.setStatus(selected, status))) !== undefined) changed();
            }}
          >
            {one && one.status === 'inactive' ? <CheckCircle2 size={18} /> : <Pause size={18} />} {t(one && one.status === 'inactive' ? 'Activate' : 'Deactivate')}
          </button>
          <button className="btn danger-soft" disabled={!selected.length} onClick={() => removeStudents(selected)}>
            <Trash2 size={18} /> {t('Delete')}
          </button>
          <button
            className="btn soft"
            onClick={async () => {
              const r = await app.run(() => api.students.importCsv());
              if (r && (r.created || r.updated || r.errors.length)) {
                app.notify(
                  t('{c} created, {u} updated', { c: r.created, u: r.updated }) +
                    (r.errors.length ? '\n' + t('{n} line(s) skipped:', { n: r.errors.length }) + '\n' + r.errors.slice(0, 5).join('\n') + (r.errors.length > 5 ? '\n…' : '') : ''),
                  r.errors.length ? 'error' : 'success'
                );
                changed();
              }
            }}
          >
            <Upload size={18} /> {t('Import (CSV)')}
          </button>
          <button className="btn soft" onClick={() => app.run(() => api.students.exportCsv(), 'Exported.')}>
            <Download size={18} /> {t('Export (CSV)')}
          </button>
        </div>
      )}
      {tab !== 'students' && app.can('licenses') && (
        <div className="filter-bar">
          <button className="btn primary" onClick={importSync} data-testid="import-sync">
            <RefreshCw size={18} /> {t('Import sync files...')}
          </button>
          <span className="small muted">{t('Learning Explorers save their changes as .slspsync files. Each change is applied once; importing a file again changes nothing.')}</span>
        </div>
      )}
      <Card>
        {!students || !devices || (tab === 'synced' && !synced) ? (
          <Spinner />
        ) : total === 0 ? (
          tab === 'synced' ? (
            <Empty icon={Smartphone} title={t('No synced students yet')} hint={t('Import the sync files of the Learning Explorers to see their student profiles, progress and results.')} />
          ) : (
            <Empty icon={tab === 'students' ? Users : Monitor} title={t(tab === 'students' ? 'No students yet' : 'No devices yet')} hint={t(tab === 'students' ? 'Add students or import them from a CSV file.' : 'Devices are added when licenses are bound to them or when their sync files are imported.')} />
          )
        ) : tab === 'synced' ? (
          <table className="table" data-testid="synced-table">
            <thead>
              <tr>
                <th>{t('No.')}</th>
                <th>{t('Student Name')}</th>
                <th>{t('Username')}</th>
                <th>{t('Device ID')}</th>
                <th>{t('Platform')}</th>
                <th>{t('Sections completed')}</th>
                <th>{t('Results')}</th>
                <th>{t('Learning score')}</th>
                <th>{t('Last Sync')}</th>
              </tr>
            </thead>
            <tbody>
              {yRows.map((s, i) => (
                <tr key={s.id}>
                  <td>{(page - 1) * pageSize + i + 1}</td>
                  <td>
                    {s.displayName || '-'} {s.deleted && <Badge color="gray">{t('Deleted on device')}</Badge>}
                  </td>
                  <td className="mono small">{s.username || '-'}</td>
                  <td className="mono">{s.deviceId}</td>
                  <td>{s.platform ? t(s.platform === 'android' ? 'Android' : 'Windows') : '-'}</td>
                  <td>{s.sectionsCompleted}</td>
                  <td>{s.results}</td>
                  <td>{s.learningScore === null ? '-' : s.learningScore}</td>
                  <td>{formatDateTime(s.lastSyncedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : tab === 'students' ? (
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 36 }}>
                  <input type="checkbox" checked={rows.length > 0 && rows.every((r) => selected.indexOf(r.id) >= 0)} onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])} />
                </th>
                <th>{t('No.')}</th>
                <th>{t('Student ID')}</th>
                <th>{t('Student Name')}</th>
                <th>{t('Assigned License')}</th>
                <th>{t('Device(s)')}</th>
                <th>{t('Status')}</th>
                <th>{t('Registered On')}</th>
                <th className="right">{t('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s, i) => (
                <tr key={s.id} className={selected.indexOf(s.id) >= 0 ? 'selected' : ''}>
                  <td>
                    <input type="checkbox" checked={selected.indexOf(s.id) >= 0} onChange={(e) => setSelected(e.target.checked ? selected.concat([s.id]) : selected.filter((x) => x !== s.id))} />
                  </td>
                  <td>{(page - 1) * pageSize + i + 1}</td>
                  <td className="mono">{s.studentNo}</td>
                  <td>{s.name}</td>
                  <td className="mono small">
                    {s.licenses[0] || '-'}
                    {s.licenses.length > 1 ? ' +' + (s.licenses.length - 1) : ''}
                  </td>
                  <td>{s.devices}</td>
                  <td>
                    {s.status === 'active' ? (
                      <Badge color="green">
                        <CheckCircle2 size={14} /> {t('Active')}
                      </Badge>
                    ) : (
                      <Badge color="amber">
                        <Pause size={14} /> {t('Inactive')}
                      </Badge>
                    )}
                  </td>
                  <td>{formatDateTime(s.createdAt)}</td>
                  <td className="right nowrap">
                    <button className="icon-btn" title={t('View')} onClick={() => setViewing(s)}>
                      <Eye size={18} color="#2563eb" />
                    </button>
                    <button className="icon-btn" title={t('Edit')} onClick={() => setEditing(s)}>
                      <Pencil size={18} color="#2563eb" />
                    </button>
                    <button
                      className="icon-btn"
                      title={t('Devices')}
                      onClick={() => {
                        setTab('devices');
                        setSearch(s.name);
                      }}
                    >
                      <Monitor size={18} color="#2563eb" />
                    </button>
                    <button className="icon-btn" title={t('Delete')} onClick={() => removeStudents([s.id])}>
                      <Trash2 size={18} color="#dc2626" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('No.')}</th>
                <th>{t('Device ID')}</th>
                <th>{t('Label')}</th>
                <th>{t('Student')}</th>
                <th>{t('Licenses')}</th>
                <th>{t('Platform')}</th>
                <th>{t('Synced students / results')}</th>
                <th>{t('Status')}</th>
                <th>{t('Last Sync')}</th>
                <th>{t('Last Seen')}</th>
                <th className="right">{t('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {dRows.map((d, i) => (
                <tr key={d.id}>
                  <td>{(page - 1) * pageSize + i + 1}</td>
                  <td className="mono">{d.deviceId}</td>
                  <td>{d.label || d.syncName || '-'}</td>
                  <td>{d.studentName || '-'}</td>
                  <td>{d.licenses}</td>
                  <td>{d.platform ? t(d.platform === 'android' ? 'Android' : 'Windows') : '-'}</td>
                  <td>{d.lastSyncAt ? d.syncedStudents + ' / ' + d.syncedResults : '-'}</td>
                  <td>
                    {d.status === 'active' ? (
                      <Badge color="green">{t('Active')}</Badge>
                    ) : (
                      <Badge color="red">
                        <Ban size={14} /> {t('Blocked')}
                      </Badge>
                    )}
                  </td>
                  <td>{d.lastSyncAt ? formatDateTime(d.lastSyncAt) : t('Never')}</td>
                  <td>{formatDateTime(d.lastSeenAt)}</td>
                  <td className="right nowrap">
                    <button className="icon-btn" title={t('Edit')} onClick={() => setEditingDevice(d)}>
                      <Pencil size={18} color="#2563eb" />
                    </button>
                    <button
                      className="icon-btn"
                      title={t('Delete')}
                      onClick={async () => {
                        if (await app.confirm({ title: t('Delete'), message: t('Remove device {d} from the list?', { d: d.deviceId }), danger: true, confirmText: t('Delete') }))
                          if ((await app.run(() => api.students.removeDevice(d.id))) !== undefined) changed();
                      }}
                    >
                      <Trash2 size={18} color="#dc2626" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {total > 0 && (
          <div className="row mt" style={{ justifyContent: 'space-between' }}>
            <div className="small">{t('Showing {a} – {b} of {n}', { a: (page - 1) * pageSize + 1, b: Math.min(total, page * pageSize), n: total.toLocaleString() })}</div>
            <Pagination page={page} total={total} pageSize={pageSize} onPage={setPage} />
          </div>
        )}
      </Card>
      {editing && (
        <StudentForm
          student={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            changed();
          }}
        />
      )}
      {editingDevice && (
        <DeviceForm
          device={editingDevice}
          onClose={() => setEditingDevice(null)}
          onSaved={() => {
            setEditingDevice(null);
            changed();
          }}
        />
      )}
      {viewing && (
        <Modal title={viewing.studentNo + ' – ' + viewing.name} onClose={() => setViewing(null)}>
          <div className="kv wide">
            <div>{t('E-mail')}</div>
            <div>{viewing.email || '-'}</div>
            <div>{t('Phone')}</div>
            <div>{viewing.phone || '-'}</div>
            <div>{t('Organization')}</div>
            <div>{viewing.organization || '-'}</div>
            <div>{t('Licenses')}</div>
            <div className="mono small">{viewing.licenses.join(', ') || '-'}</div>
            <div>{t('Device(s)')}</div>
            <div>{viewing.devices}</div>
            <div>{t('Notes')}</div>
            <div>{viewing.notes || '-'}</div>
          </div>
        </Modal>
      )}
    </div>
  );
}
