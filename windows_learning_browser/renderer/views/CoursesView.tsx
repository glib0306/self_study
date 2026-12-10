/** Course library (SRS 6.4: import course packages, view authorized courses). */
import React, { useEffect, useState } from 'react';
import { BookOpen, Download, FileUp, ListChecks, Info, LayoutGrid, List, Lock, PlayCircle, QrCode, RefreshCw, RotateCcw, Search, ShieldAlert, Trash2 } from 'lucide-react';
import { CourseSummary, ImportOutcome } from '../../shared/browser';
import { api } from '../lib/api';
import { Translate, useApp, useLoad } from '../lib/app';
import { formatBytes, formatDate, round1 } from '../lib/format';
import { Badge, Card, CourseIcon, Empty, PageHeader, ProgressBar } from '../components/ui';

type Filter = 'all' | 'in_progress' | 'completed' | 'not_started';

export function fingerprintGroups(fp: string): string {
  return (fp.slice(0, 32).toUpperCase().match(/.{1,4}/g) || []).join(' ');
}

export function StatusBadge(props: { course: CourseSummary; t: Translate }) {
  const c = props.course;
  const t = props.t;
  if (!c.publisherTrusted) return <Badge color="red">{t('Publisher not trusted')}</Badge>;
  if (c.license && c.license.serverStatus && c.license.state === 'revoked') return <Badge color="red">{t('Revoked by the administrator')}</Badge>;
  if (c.license && c.license.state === 'deactivated') return <Badge color="red">{t('Deactivated by the administrator')}</Badge>;
  if (!c.authorized) return <Badge color="amber">{c.license ? t('License ' + c.license.state) : t('Not licensed')}</Badge>;
  if (c.status === 'completed') return <Badge color="green">{t('Completed')}</Badge>;
  if (c.status === 'in_progress') return <Badge color="blue">{t('In Progress')}</Badge>;
  return <Badge color="gray">{t('Not Started')}</Badge>;
}

/** Imports packages and walks the student through trusting a new publisher. */
export async function importPackages(app: ReturnType<typeof useApp>): Promise<ImportOutcome[]> {
  const t = app.t;
  const outcomes = (await app.run(() => api.library.importDialog())) || [];
  for (const o of outcomes) {
    if (o.untrustedPublisher) {
      const ok = await app.confirm({
        title: t('Trust this course publisher?'),
        message:
          t('"{title}" is signed by a publisher this computer does not know yet.', { title: o.title }) +
          '\n\n' +
          t('Publisher fingerprint') +
          ':\n' +
          fingerprintGroups(o.untrustedPublisher.fingerprint) +
          '\n\n' +
          t('Compare it with the fingerprint your teacher gave you. Trust it only if they are identical.'),
        confirmText: t('Trust publisher')
      });
      if (ok) await app.run(() => api.library.trustPublisher(o.courseId), t('Publisher trusted.'));
    }
    app.notify(t(o.replaced ? 'Updated "{title}".' : 'Imported "{title}".', { title: o.title }), 'success');
  }
  if (outcomes.length) app.bump();
  return outcomes;
}

type CatalogRow = Awaited<ReturnType<typeof api.library.catalog>>[number];

/**
 * Courses of the course list (.pcs) from the QR License Number Generator:
 * the student ticks the courses they need and installs them from the .pau
 * files beside the course list.
 */
function CatalogPanel(props: { rows: CatalogRow[]; onChanged: () => void }) {
  const app = useApp();
  const t = app.t;
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const installable = props.rows.filter((r) => r.installed !== 'this');
  const toggle = (id: string) => {
    const n = new Set(picked);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setPicked(n);
  };
  const install = async () => {
    setBusy(true);
    const out = await app.run(() => api.library.installFromCatalog(Array.from(picked)));
    setBusy(false);
    if (!out) return;
    const ok = out.filter((r) => r.ok).length;
    const failed = out.filter((r) => !r.ok);
    if (ok) app.notify(t('{n} course(s) installed.', { n: ok }), 'success');
    failed.forEach((r) => app.notify((r.title ? r.title + ': ' : '') + r.message, 'error'));
    setPicked(new Set());
    props.onChanged();
  };
  const all = installable.length > 0 && installable.every((r) => picked.has(r.packageId));
  return (
    <Card
      title={t('Course list')}
      icon={ListChecks}
      actions={
        <button className="btn primary sm" disabled={busy || picked.size === 0} onClick={install} data-testid="catalog-install">
          <Download size={14} /> {busy ? t('Installing…') : t('Install selected ({n})', { n: picked.size })}
        </button>
      }
    >
      <div className="table-wrap" data-testid="catalog">
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 32 }}>
                <input type="checkbox" checked={all} disabled={!installable.length} onChange={() => setPicked(all ? new Set() : new Set(installable.map((r) => r.packageId)))} />
              </th>
              <th>{t('Course')}</th>
              <th>{t('Version')}</th>
              <th>{t('Size')}</th>
              <th>{t('Price')}</th>
              <th>{t('Status')}</th>
            </tr>
          </thead>
          <tbody>
            {props.rows.map((r) => (
              <tr key={r.packageId} className="clickable" onClick={() => r.installed !== 'this' && toggle(r.packageId)} data-package={r.packageId}>
                <td>
                  <input type="checkbox" checked={picked.has(r.packageId)} disabled={r.installed === 'this'} onChange={() => toggle(r.packageId)} onClick={(e) => e.stopPropagation()} />
                </td>
                <td>
                  <b>{r.title}</b>
                  <div className="small muted">{r.code}</div>
                </td>
                <td>v{r.versionLabel}</td>
                <td>{formatBytes(r.size)}</td>
                <td>{r.price === null ? '—' : r.price + ' ' + r.currency}</td>
                <td>
                  {r.installed === 'this' ? (
                    <Badge color="green">{t('Installed')}</Badge>
                  ) : r.installed === 'other' ? (
                    <Badge color="amber">{t('Other version installed')}</Badge>
                  ) : (
                    <Badge color="gray">{t('Not installed')}</Badge>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="small muted mt-sm">{t('From {name}. Keep the .pau files in the same folder as the .pcs file.', { name: props.rows[0] ? props.rows[0].issuerName : '' })}</div>
    </Card>
  );
}

function CourseCard(props: { c: CourseSummary; selected: boolean; onSelect: () => void; onOpen: () => void; list: boolean; t: Translate }) {
  const c = props.c;
  const t = props.t;
  const action = !c.authorized ? t('Activate') : c.status === 'completed' ? t('Review') : c.status === 'in_progress' ? t('Continue') : t('Start');
  const Icon = !c.authorized ? Lock : c.status === 'completed' ? RotateCcw : PlayCircle;
  return (
    <div className={'course-card' + (props.selected ? ' selected' : '') + (props.list ? ' list' : '')} onClick={props.onSelect} data-course={c.courseId}>
      <CourseIcon title={c.title} hue={c.hue} size={props.list ? 44 : 56} />
      <div className="course-card-body">
        <div className="course-card-title ellipsis" title={c.title}>
          {c.title}
        </div>
        <div className="small muted">
          {c.counts ? t('{c} chapters · {s} sections', { c: c.counts.chapters, s: c.counts.sections }) : t('Open once to see its contents')} · v{c.versionLabel}
        </div>
        <div className="mt-sm">
          <ProgressBar value={c.progressPercent} label />
        </div>
      </div>
      <div className="course-card-foot">
        <StatusBadge course={c} t={t} />
        <button
          className={'btn sm ' + (c.authorized ? 'primary' : '')}
          onClick={(e) => {
            e.stopPropagation();
            props.onOpen();
          }}
        >
          <Icon size={14} /> {action}
        </button>
      </div>
    </div>
  );
}

export function CoursesView() {
  const app = useApp();
  const t = app.t;
  const [courses, reload] = useLoad<CourseSummary[]>(() => api.library.list(), [app.version], []);
  const [catalog, reloadCatalog] = useLoad<CatalogRow[]>(() => api.library.catalog(), [app.version], []);
  const importCatalog = async () => {
    const r = await app.run(() => api.library.importCatalog());
    if (!r) return;
    app.notify(t('Course list of {name} imported: {n} course(s). Tick the courses you need and install them.', { name: r.issuerName, n: r.courses }), 'success');
    reloadCatalog();
    app.bump();
  };
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [list, setList] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(app.params.courseId || null);

  const counts: Record<Filter, number> = {
    all: courses.length,
    in_progress: courses.filter((c) => c.status === 'in_progress').length,
    completed: courses.filter((c) => c.status === 'completed').length,
    not_started: courses.filter((c) => c.status === 'not_started').length
  };
  const q = query.trim().toLowerCase();
  const shown = courses.filter((c) => (filter === 'all' || c.status === filter) && (!q || c.title.toLowerCase().indexOf(q) >= 0 || c.code.toLowerCase().indexOf(q) >= 0));
  // The information panel (and its Verify / Remove buttons) always refers to a course that is visible in the list.
  const sel = shown.find((c) => c.courseId === selectedId) || null;

  useEffect(() => {
    if (shown.length && !shown.some((c) => c.courseId === selectedId)) setSelectedId(shown[0].courseId);
  }, [courses, filter, query, selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (c: CourseSummary) => {
    if (!c.publisherTrusted) return trust(c);
    if (c.license && c.license.serverStatus && (c.license.state === 'revoked' || c.license.state === 'deactivated')) return app.navigate('license', { tab: 'status' });
    if (!c.authorized) return app.navigate('license', { courseId: c.courseId, tab: 'activate' });
    app.navigate('learning', { courseId: c.courseId, sectionId: c.status === 'completed' ? null : c.lastSectionId });
  };

  const trust = async (c: CourseSummary) => {
    const ok = await app.confirm({
      title: t('Trust this course publisher?'),
      message: t('Publisher fingerprint') + ':\n' + fingerprintGroups(c.publisherFingerprint) + '\n\n' + t('Compare it with the fingerprint your teacher gave you. Trust it only if they are identical.'),
      confirmText: t('Trust publisher')
    });
    if (ok && (await app.run(() => api.library.trustPublisher(c.courseId), t('Publisher trusted.'))) !== undefined) app.bump();
  };

  const remove = async (c: CourseSummary) => {
    const ok = await app.confirm({
      title: t('Remove course'),
      message: t('Remove "{title}" from this computer? Its package file and license are deleted; your notes and results are kept.', { title: c.title }),
      confirmText: t('Remove'),
      danger: true
    });
    if (ok && (await app.run(() => api.library.remove(c.courseId), t('Course removed.'))) !== undefined) app.bump();
  };

  const tabs: Array<{ id: Filter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'in_progress', label: 'In Progress' },
    { id: 'completed', label: 'Completed' },
    { id: 'not_started', label: 'Not Started' }
  ];

  return (
    <div className="page" data-testid="courses">
      <PageHeader
        icon={BookOpen}
        title={t('My Courses')}
        subtitle={t('Courses imported on this computer')}
        actions={
          <>
            <button className="btn primary" onClick={importCatalog} data-testid="import-catalog">
              <ListChecks size={16} /> {t('Import course list (.pcs)')}
            </button>
            <button className="btn" onClick={() => importPackages(app)} data-testid="import">
              <FileUp size={16} /> {t('Import (.pau)')}
            </button>
            <button className="btn" onClick={reload}>
              <RefreshCw size={16} /> {t('Refresh')}
            </button>
            <button className="btn danger" disabled={!sel} onClick={() => sel && remove(sel)}>
              <Trash2 size={16} /> {t('Remove')}
            </button>
          </>
        }
      />
      {catalog.length > 0 && (
        <div className="mb">
          <CatalogPanel
            rows={catalog}
            onChanged={() => {
              reloadCatalog();
              app.bump();
            }}
          />
        </div>
      )}
      <div className="split" style={{ gridTemplateColumns: 'minmax(0, 1fr) 320px' }}>
        <div className="card">
          <div className="row wrap mb">
            <div className="pill-tabs">
              {tabs.map((x) => (
                <button key={x.id} className={'pill' + (filter === x.id ? ' active' : '')} onClick={() => setFilter(x.id)}>
                  {t(x.label)} <span className="pill-count">{counts[x.id]}</span>
                </button>
              ))}
            </div>
            <div className="grow" />
            <div className="search" style={{ width: 240 }}>
              <Search size={16} />
              <input className="input" placeholder={t('Search courses...')} value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <div className="seg">
              <button className={!list ? 'on' : ''} onClick={() => setList(false)} title={t('Grid')}>
                <LayoutGrid size={16} />
              </button>
              <button className={list ? 'on' : ''} onClick={() => setList(true)} title={t('List')}>
                <List size={16} />
              </button>
            </div>
          </div>
          {shown.length === 0 ? (
            <Empty
              icon={BookOpen}
              title={courses.length ? t('No course matches') : t('No courses imported')}
              hint={courses.length ? undefined : t('Import a .pau package from your teacher, a USB stick or the Downloads page.')}
              action={
                !courses.length ? (
                  <button className="btn primary" onClick={() => importPackages(app)}>
                    <FileUp size={16} /> {t('Import (.pau)')}
                  </button>
                ) : (
                  <button
                    className="btn"
                    onClick={() => {
                      setQuery('');
                      setFilter('all');
                    }}
                  >
                    {t('Show all courses')}
                  </button>
                )
              }
            />
          ) : (
            <div className={list ? 'course-list' : 'course-grid'}>
              {shown.map((c) => (
                <CourseCard key={c.courseId} c={c} list={list} t={t} selected={c.courseId === selectedId} onSelect={() => setSelectedId(c.courseId)} onOpen={() => open(c)} />
              ))}
            </div>
          )}
        </div>
        <Card title={t('Course Information')} icon={Info}>
          {!sel ? (
            <Empty title={t('Select a course')} />
          ) : (
            <div className="col" data-testid="course-info">
              <div className="row">
                <CourseIcon title={sel.title} hue={sel.hue} size={48} />
                <div className="grow">
                  <div style={{ fontWeight: 700 }}>{sel.title}</div>
                  <div className="small muted">{sel.author || sel.code}</div>
                </div>
              </div>
              {sel.description && <div className="small muted">{sel.description}</div>}
              {!sel.publisherTrusted && (
                <div className="alert error">
                  <ShieldAlert size={18} />
                  <div className="grow">
                    {t('The publisher of this course is not trusted yet.')}
                    <button className="btn sm mt" onClick={() => trust(sel)}>
                      {t('Check fingerprint')}
                    </button>
                  </div>
                </div>
              )}
              <div className="kv">
                <div>{t('Version')}</div>
                <div>v{sel.versionLabel}</div>
                <div>{t('Size')}</div>
                <div>{formatBytes(sel.size)}</div>
                <div>{t('Type')}</div>
                <div>{t('Encrypted (.pau)')}</div>
                <div>{t('Imported')}</div>
                <div>{formatDate(sel.importedAt)}</div>
                <div>{t('License')}</div>
                <div>
                  {sel.license ? (
                    <Badge color={sel.license.state === 'active' ? 'green' : sel.license.serverStatus && (sel.license.state === 'revoked' || sel.license.state === 'deactivated') ? 'red' : 'amber'}>
                      {t(sel.license.state === 'active' ? 'Authorized' : sel.license.stateReason)}
                    </Badge>
                  ) : (
                    <Badge color="amber">{t('Not licensed')}</Badge>
                  )}
                  {sel.license && sel.license.state !== 'active' && sel.license.serverReason && <div className="small muted">{sel.license.serverReason}</div>}
                </div>
                <div>{t('Progress')}</div>
                <div>{sel.progressPercent}%</div>
                <div>{t('Chapters')}</div>
                <div>{sel.counts ? sel.chaptersCompleted + ' / ' + sel.counts.chapters : '-'}</div>
                <div>{t('Sections')}</div>
                <div>{sel.counts ? sel.sectionsCompleted + ' / ' + sel.counts.sections : '-'}</div>
                <div>{t('Assessments')}</div>
                <div>{sel.assessmentsTaken}</div>
                <div>{t('Average score')}</div>
                <div>{sel.averagePercent == null ? '-' : round1(sel.averagePercent) + '%'}</div>
              </div>
              {sel.authorized ? (
                <button className="btn primary block" onClick={() => open(sel)} data-testid="course-continue">
                  <PlayCircle size={16} /> {t('Continue Learning')}
                </button>
              ) : (
                <button className="btn primary block" onClick={() => app.navigate('license', { courseId: sel.courseId, tab: 'activate' })}>
                  <QrCode size={16} /> {t('Activate license')}
                </button>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
