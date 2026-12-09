/** Courses (.pau): import and manage the encrypted course packages licenses are generated for. */
import React, { useEffect, useState } from 'react';
import { Archive, BookOpen, CheckCircle2, Eye, Info, KeyRound, Layers, Package, Pause, Pencil, Play, Plus, QrCode, Search, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { CoursePackage, IssuerStatus } from '../../shared/generator';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatBytes, formatDateTime } from '../lib/format';
import { Badge, Card, Empty, Modal, PageHeader, Pagination, ProgressBar, Spinner, StatCard } from '../components/ui';

function PackageModal(props: { id: string; onClose: () => void; onChanged: () => void }) {
  const app = useApp();
  const t = app.t;
  const [p, reload] = useLoad<CoursePackage | null>(() => api.packages.get(props.id), [props.id], null);
  const [notes, setNotes] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  if (!p)
    return (
      <Modal title={t('Package Info')} onClose={props.onClose}>
        <Spinner />
      </Modal>
    );
  const save = async () => {
    if ((await app.run(() => api.packages.update(p.id, { notes: notes === null ? p.notes : notes, code: code === null ? p.code : code }), 'Saved.')) !== undefined) {
      reload();
      props.onChanged();
    }
  };
  return (
    <Modal title={p.title} onClose={props.onClose} size="wide">
      <div className="kv wide">
        <div>{t('Course Name')}</div>
        <div>{p.title}</div>
        <div>{t('Course code')}</div>
        <div>
          {app.can('courses') ? <input className="input" style={{ maxWidth: 200 }} value={code === null ? p.code : code} onChange={(e) => setCode(e.target.value)} /> : p.code || '-'}
        </div>
        <div>{t('Version')}</div>
        <div>v{p.versionLabel}</div>
        <div>{t('Package File')}</div>
        <div>{p.fileName}</div>
        <div>{t('Size')}</div>
        <div>{formatBytes(p.size)}</div>
        <div>{t('Status')}</div>
        <div>{p.status === 'active' ? <Badge color="green">{t('Active')}</Badge> : <Badge color="amber">{t('Inactive')}</Badge>}</div>
        <div>{t('Content key')}</div>
        <div>{p.hasKey ? <Badge color="green">{t('Imported (.paukey)')}</Badge> : <Badge color="red">{t('Missing: import the .paukey file')}</Badge>}</div>
        <div>{t('Licenses')}</div>
        <div>{p.licenses}</div>
        <div>{t('Package ID')}</div>
        <div className="mono small">{p.id}</div>
        <div>{t('Course ID')}</div>
        <div className="mono small">{p.courseId}</div>
        <div>{t('Publisher fingerprint')}</div>
        <div className="mono small" style={{ wordBreak: 'break-all' }}>
          {p.publisherFingerprint}
        </div>
        <div>{t('Imported On')}</div>
        <div>{formatDateTime(p.importedAt)}</div>
        <div>{t('Notes')}</div>
        <div>{app.can('courses') ? <textarea className="textarea" rows={2} value={notes === null ? p.notes : notes} onChange={(e) => setNotes(e.target.value)} /> : p.notes || '-'}</div>
      </div>
      <div className="row wrap mt" style={{ gap: 8 }}>
        {app.can('courses') && (
          <button className="btn primary" onClick={save}>
            {t('Save')}
          </button>
        )}
        {app.can('courses') && (
          <button className="btn" onClick={() => app.run(() => api.packages.verify(p.id)).then((m) => m && app.notify(t(m), 'success'))}>
            <ShieldCheck size={16} /> {t('Verify')}
          </button>
        )}
        {!p.hasKey && app.can('courses') && (
          <button
            className="btn"
            onClick={async () => {
              if (await app.run(() => api.packages.importKey(p.id), 'Key imported.')) {
                reload();
                props.onChanged();
              }
            }}
          >
            <KeyRound size={16} /> {t('Import key (.paukey)')}
          </button>
        )}
        {p.hasKey && p.status === 'active' && app.can('licenses') && (
          <button
            className="btn"
            onClick={() => {
              props.onClose();
              app.navigate('generate', { packageId: p.id });
            }}
          >
            <QrCode size={16} /> {t('Generate License (QR)')}
          </button>
        )}
      </div>
    </Modal>
  );
}

export function CoursesView() {
  const app = useApp();
  const t = app.t;
  const [list, reload] = useLoad<CoursePackage[] | null>(() => api.packages.list(), [app.version], null);
  const [storage] = useLoad<{ used: number; quota: number } | null>(() => api.packages.storage(), [app.version], null);
  const [issuer] = useLoad<IssuerStatus | null>(() => api.keys.status(), [app.version], null);
  const linked = !issuer || (!!issuer.certificate && issuer.certificate.state === 'valid');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [viewing, setViewing] = useState<string | null>(null);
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
  const one = selected.length === 1 ? all.find((p) => p.id === selected[0]) || null : null;
  const totalSize = all.reduce((s, p) => s + p.size, 0);
  const changed = () => {
    reload();
    app.bump();
  };
  const setStatus = async (status: 'active' | 'inactive') => {
    let n = 0;
    for (const id of selected) if (await app.run(() => api.packages.update(id, { status }))) n += 1;
    if (n) app.notify(t(status === 'active' ? '{n} package(s) activated.' : '{n} package(s) deactivated.', { n }), 'success');
    changed();
  };
  const remove = async (ids: string[]) => {
    if (!ids.length) return;
    const ok = await app.confirm({ title: t('Delete'), message: t('Delete {n} course package(s)? Packages that have licenses cannot be deleted; deactivate them instead.', { n: ids.length }), danger: true, confirmText: t('Delete') });
    if (!ok) return;
    let n = 0;
    for (const id of ids) if ((await app.run(() => api.packages.remove(id))) !== undefined) n += 1;
    if (n) app.notify(t('{n} course package(s) deleted.', { n }), 'success');
    setSelected([]);
    changed();
  };

  return (
    <div className="page" data-testid="courses">
      <PageHeader icon={Package} title={t('Courses (.pau)')} subtitle={t('Manage encrypted course packages for license generation')} />
      <div className="stat-grid">
        <StatCard icon={BookOpen} label={t('Total Packages')} value={all.length} color="blue" />
        <StatCard icon={CheckCircle2} label={t('Active')} value={all.filter((p) => p.status === 'active').length} color="green" />
        <StatCard icon={Archive} label={t('Inactive')} value={all.filter((p) => p.status === 'inactive').length} color="amber" />
        <StatCard icon={Layers} label={t('Total Size')} value={formatBytes(totalSize)} color="purple" />
      </div>
      <div className="filter-bar">
        {app.can('courses') && (
          <button className="btn primary" onClick={doImport} data-testid="import">
            <Plus size={18} /> {t('Import Package (.pau)')}
          </button>
        )}
        <button className="btn soft" disabled={!one} onClick={() => one && setViewing(one.id)}>
          <Info size={18} /> {t('Package Info')}
        </button>
        {app.can('courses') && (
          <>
            <button className="btn soft" disabled={!one} onClick={() => one && setViewing(one.id)}>
              <Pencil size={18} /> {t('Edit')}
            </button>
            {one && one.status === 'inactive' ? (
              <button className="btn soft" onClick={() => setStatus('active')}>
                <Play size={18} /> {t('Activate')}
              </button>
            ) : (
              <button className="btn soft" disabled={!selected.length} onClick={() => setStatus('inactive')}>
                <Pause size={18} /> {t('Deactivate')}
              </button>
            )}
            <button className="btn danger-soft" disabled={!selected.length} onClick={() => remove(selected)}>
              <Trash2 size={18} /> {t('Delete')}
            </button>
          </>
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
      <Card>
        {!list ? (
          <Spinner />
        ) : filtered.length === 0 ? (
          !linked && all.length === 0 ? (
            <Empty
              icon={KeyRound}
              title={t('Link this generator with the Problem Editor')}
              hint={t('Packages can be imported once the generator is linked: save the link request and import the certificate on Settings > License.')}
              action={
                app.can('settings') ? (
                  <button className="btn primary" onClick={() => app.navigate('settings', { tab: 'license' })}>
                    {t('Open Settings')}
                  </button>
                ) : undefined
              }
            />
          ) : (
            <Empty
              icon={Package}
              title={t(all.length ? 'No course package matches the search.' : 'No course packages')}
              hint={t('Import the .pau packages built by the Problem Editor in the "license server" mode, together with their .paukey files.')}
              action={
                app.can('courses') && !all.length ? (
                  <button className="btn primary" onClick={doImport}>
                    <Plus size={16} /> {t('Import Package (.pau)')}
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
                  <input type="checkbox" checked={rows.length > 0 && rows.every((r) => selected.indexOf(r.id) >= 0)} onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])} />
                </th>
                <th>{t('No.')}</th>
                <th>{t('Course Name')}</th>
                <th>{t('Package File')}</th>
                <th>{t('Version')}</th>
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
                    <input type="checkbox" checked={selected.indexOf(p.id) >= 0} onChange={(e) => setSelected(e.target.checked ? selected.concat([p.id]) : selected.filter((x) => x !== p.id))} />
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
                    <button className="icon-btn" title={t('View')} onClick={() => setViewing(p.id)}>
                      <Eye size={18} color="#2563eb" />
                    </button>
                    {app.can('courses') && (
                      <>
                        <button className="icon-btn" title={t('Edit')} onClick={() => setViewing(p.id)}>
                          <Pencil size={18} color="#2563eb" />
                        </button>
                        <button className="icon-btn" title={t('Delete')} onClick={() => remove([p.id])}>
                          <Trash2 size={18} color="#dc2626" />
                        </button>
                      </>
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
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)' }}>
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
        <div className="alert info">
          <Info size={20} />
          <div>
            <strong>{t('Note')}:</strong>
            <div className="small">{t('Only encrypted course packages (.pau) are supported.')}</div>
            <div className="small">{t('These packages are used for license generation and offline learning (Windows & Android).')}</div>
          </div>
        </div>
      </div>
      {viewing && <PackageModal id={viewing} onClose={() => setViewing(null)} onChanged={changed} />}
      {results && (
        <Modal title={t('Import (.pau)')} onClose={() => setResults(null)}>
          {results.map((r) => (
            <div key={r.file} className={'alert ' + (r.ok ? 'success' : 'error') + ' small mb'}>
              {r.ok ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
              <div>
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
