/**
 * Courses (.pau): import the course packages built by the Problem Editor, keep
 * their details (price), and create license QR codes (BMP) for a student's
 * machine ID: one license per selected course.
 */
import React, { useEffect, useState } from 'react';
import { CheckCircle2, Download, Image as ImageIcon, KeyRound, Layers, Package, Pause, Plus, QrCode, Search, ShieldAlert, Trash2, XCircle } from 'lucide-react';
import { CoursePackage } from '../../shared/generator';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatBytes, formatDateTime } from '../lib/format';
import { Badge, Card, Empty, Modal, PageHeader, Pagination, ProgressBar, Spinner } from '../components/ui';

/** Course price, edited in the table: saved when Enter is pressed or the field is left. Empty = no price. */
function PriceInput(props: { value: number | null; currency: string; onSave: (v: number | null) => Promise<boolean> }) {
  const shown = props.value === null ? '' : String(props.value);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = async () => {
    const v = text.trim() === '' ? null : Number(text);
    if (v === props.value) return;
    if (v !== null && (!isFinite(v) || v < 0)) {
      setText(shown);
      return;
    }
    if (!(await props.onSave(v === null ? null : Math.round(v * 100) / 100))) setText(shown);
  };
  return (
    <span className="row" style={{ gap: 4 }}>
      <input
        className="input"
        type="number"
        min={0}
        step="0.01"
        placeholder="-"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        style={{ width: 90, padding: '4px 8px' }}
        data-testid="course-price"
      />
      <span className="small muted">{props.currency}</span>
    </span>
  );
}

export function CoursesView() {
  const app = useApp();
  const t = app.t;
  const [list, reload] = useLoad<CoursePackage[] | null>(() => api.packages.list(), [app.version], null);
  const [storage] = useLoad<{ used: number; quota: number } | null>(() => api.packages.storage(), [app.version], null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [machineId, setMachineId] = useState('');
  // HX-...: the Learning Explorer found it was cracked (services/integrity.ts there).
  const crackedId = /^HX-[0-9A-F]{12}$/i.test(machineId.trim());
  const [issued, setIssued] = useState<{ folder: string; files: Array<{ course: string; number: string; file: string }> } | null>(null);
  const [results, setResults] = useState<Array<{ file: string; ok: boolean; message: string }> | null>(null);
  const pageSize = 10;

  const doImport = async () => {
    const r = await app.run(() => api.packages.import());
    if (r && r.length) {
      setResults(r);
      reload();
      app.bump();
    }
  };

  useEffect(() => {
    if (app.params.tab === 'import' && app.can('courses')) doImport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const all = list || [];
  const q = search.trim().toLowerCase();
  const filtered = all.filter((p) => !q || p.title.toLowerCase().indexOf(q) >= 0 || p.fileName.toLowerCase().indexOf(q) >= 0 || p.code.toLowerCase().indexOf(q) >= 0);
  const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  useEffect(() => {
    if (page > lastPage) setPage(lastPage);
  }, [page, lastPage]);
  const rows = filtered.slice((page - 1) * pageSize, page * pageSize);
  const changed = () => {
    reload();
    app.bump();
  };
  const usable = (p: CoursePackage) => p.status === 'active' && p.hasKey;
  const openQrImage = async () => {
    const text = await app.run(() => api.licenses.readQrImage());
    if (text) setMachineId(text.trim());
  };
  const createQr = async () => {
    const r = await app.run(() => api.licenses.issueForDevice({ packageIds: selected, deviceId: machineId }));
    if (r) {
      setIssued(r);
      app.notify(t('{n} license QR code(s) saved to {path}', { n: r.files.length, path: r.folder }), 'success');
      changed();
    }
  };
  const savePrice = async (p: CoursePackage, price: number | null): Promise<boolean> => {
    const r = await app.run(() => api.packages.update(p.id, { price }), 'Price saved.');
    if (r === undefined) return false;
    reload();
    return true;
  };
  const remove = async (ids: string[]) => {
    if (!ids.length) return;
    const ok = await app.confirm({ title: t('Delete'), message: t('Delete {n} course package(s)? Licenses already issued for them stay in Reports, but no new license QR can be made until the package is imported again.', { n: ids.length }), danger: true, confirmText: t('Delete') });
    if (!ok) return;
    let n = 0;
    for (const id of ids) if ((await app.run(() => api.packages.remove(id))) !== undefined) n += 1;
    if (n) app.notify(t('{n} course package(s) deleted.', { n }), 'success');
    setSelected(selected.filter((x) => ids.indexOf(x) < 0));
    changed();
  };

  return (
    <div className="page" data-testid="courses">
      <PageHeader icon={Package} title={t('Courses (.pau)')} subtitle={t('Manage encrypted course packages for license generation')} />
      <div className="filter-bar">
        {app.can('courses') && (
          <button className="btn primary" onClick={doImport} data-testid="import">
            <Plus size={18} /> {t('Import Package (.pau)')}
          </button>
        )}
        {app.can('courses') && all.length > 0 && (
          <button
            className="btn"
            onClick={() => app.run(() => api.packages.exportCatalog(selected.length ? selected : null)).then((r) => r && app.notify(t('Course list with {n} course(s) saved to {path}. Give it to the students together with the .pau files (same folder).', { n: r.courses, path: r.file }), 'success'))}
            data-testid="export-catalog"
            title={t('Students can only activate licenses from this generator for the courses in the list. Select courses to list only those.')}
          >
            <Download size={18} /> {selected.length ? t('Export course list (.pcs) for {n} selected', { n: selected.length }) : t('Export course list (.pcs)')}
          </button>
        )}
        <div className="search-box" style={{ marginLeft: 'auto', minWidth: 320 }}>
          <Search size={18} />
          <input
            className="input"
            placeholder={t('Search course or package...')}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>
      </div>
      {app.can('licenses') && all.length > 0 && (
        <Card className="mb" data-testid="issue-card">
          <div className="row wrap" style={{ gap: 10, alignItems: 'center' }}>
            <QrCode size={22} color="#2563eb" />
            <strong>{t('License QR for a machine ID')}</strong>
            <input
              className="input mono"
              style={{ width: 260 }}
              placeholder={t('Machine ID (HW-...)')}
              value={machineId}
              onChange={(e) => setMachineId(e.target.value)}
              data-testid="machine-id"
            />
            <button className="btn" onClick={openQrImage} data-testid="machine-qr-image">
              <ImageIcon size={16} /> {t('Open QR image')}
            </button>
            <button className="btn primary" disabled={!selected.length || !machineId.trim() || crackedId} onClick={createQr} data-testid="create-qr">
              <Download size={16} /> {t('Create QR (BMP) for {n} course(s)', { n: selected.length })}
            </button>
          </div>
          {crackedId && (
            <div className="alert error mt" data-testid="cracked-device">
              <ShieldAlert size={18} />
              <div>
                <b>{t('Cracked device')}</b>
                <div className="small">
                  {t('Learning Explorer on this device was modified to open courses without a real license. It reset its students and locked learning. No course or score codes are issued for it.')}
                </div>
              </div>
            </div>
          )}
          <div className="small muted mt-sm">{t('Tick the courses the student bought, enter the machine ID shown in the student\'s Learning Explorer, and save one QR image per course. The student opens or scans the image in Learning Explorer to activate the course.')}</div>
          {issued && (
            <div className="alert success mt small" data-testid="issued">
              <CheckCircle2 size={18} />
              <div>
                {issued.files.map((f) => (
                  <div key={f.file}>
                    {f.course} · <span className="mono">{f.number}</span> · {f.file}
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      )}
      <Card>
        {!list ? (
          <Spinner />
        ) : filtered.length === 0 ? (
            <Empty
              icon={Package}
              title={t(all.length ? 'No course package matches the search.' : 'No course packages')}
              hint={t('Import the .pau packages built by the Problem Editor.')}
              action={
                app.can('courses') && !all.length ? (
                  <button className="btn primary" onClick={doImport}>
                    <Plus size={16} /> {t('Import Package (.pau)')}
                  </button>
                ) : undefined
              }
            />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 36 }}>
                  <input type="checkbox" checked={rows.some(usable) && rows.filter(usable).every((r) => selected.indexOf(r.id) >= 0)} onChange={(e) => setSelected(e.target.checked ? rows.filter(usable).map((r) => r.id) : [])} />
                </th>
                <th>{t('No.')}</th>
                <th>{t('Course Name')}</th>
                <th>{t('Package File')}</th>
                <th>{t('Version')}</th>
                <th>{t('Price')}</th>
                <th>{t('Size')}</th>
                <th>{t('Status')}</th>
                <th>{t('Imported On')}</th>
                <th className="right">{t('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p, i) => (
                <tr key={p.id} className={selected.indexOf(p.id) >= 0 ? 'selected' : ''}>
                  <td>
                    <input type="checkbox" disabled={!usable(p)} checked={selected.indexOf(p.id) >= 0} onChange={(e) => setSelected(e.target.checked ? selected.concat([p.id]) : selected.filter((x) => x !== p.id))} data-testid="select-course" />
                  </td>
                  <td>{(page - 1) * pageSize + i + 1}</td>
                  <td>
                    {p.title}
                    {!p.hasKey && (
                      <span title={t('Missing: import the .paukey file')}>
                        {' '}
                        <KeyRound size={14} color="#dc2626" />
                      </span>
                    )}
                  </td>
                  <td>
                    <span className="row" style={{ gap: 6 }}>
                      <Package size={18} color="#7c3aed" /> {p.fileName}
                    </span>
                  </td>
                  <td>v{p.versionLabel}</td>
                  <td className="nowrap">
                    {app.can('courses') ? (
                      <PriceInput value={p.price} currency={app.settings.defaultCurrency} onSave={(v) => savePrice(p, v)} />
                    ) : p.price === null ? (
                      '-'
                    ) : (
                      p.price + ' ' + app.settings.defaultCurrency
                    )}
                  </td>
                  <td>{formatBytes(p.size)}</td>
                  <td>
                    {p.status === 'active' ? (
                      <Badge color="green">
                        <CheckCircle2 size={14} /> {t('Active')}
                      </Badge>
                    ) : (
                      <Badge color="amber">
                        <Pause size={14} /> {t('Inactive')}
                      </Badge>
                    )}
                  </td>
                  <td>{formatDateTime(p.importedAt)}</td>
                  <td className="right nowrap">
                    {app.can('courses') && (
                      <button className="icon-btn" title={t('Delete')} onClick={() => remove([p.id])} data-testid="delete-course">
                        <Trash2 size={18} color="#dc2626" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {filtered.length > 0 && (
          <div className="row mt" style={{ justifyContent: 'space-between' }}>
            <div className="small">{t('Showing {a} – {b} of {n}', { a: (page - 1) * pageSize + 1, b: Math.min(filtered.length, page * pageSize), n: filtered.length })}</div>
            <Pagination page={page} total={filtered.length} pageSize={pageSize} onPage={setPage} />
          </div>
        )}
      </Card>
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0, 640px)' }}>
        <Card>
          <div className="row" style={{ gap: 14 }}>
            <Layers size={34} color="#2563eb" />
            <div className="grow">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>{t('Package Storage')}</strong>
                {storage && (
                  <span className="small">
                    {formatBytes(storage.used)} / {formatBytes(storage.quota)} ({Math.round((100 * storage.used) / Math.max(1, storage.quota))}%)
                  </span>
                )}
              </div>
              <ProgressBar value={storage ? (100 * storage.used) / Math.max(1, storage.quota) : 0} height={10} />
            </div>
          </div>
        </Card>
      </div>
      {results && (
        <Modal title={t('Import (.pau)')} onClose={() => setResults(null)}>
          {results.map((r) => (
            <div key={r.file} className={'alert ' + (r.ok ? 'success' : 'error') + ' small mb'}>
              {r.ok ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
              <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <strong>{r.file}</strong>
                <div>{t(r.message)}</div>
              </div>
            </div>
          ))}
        </Modal>
      )}
    </div>
  );
}
