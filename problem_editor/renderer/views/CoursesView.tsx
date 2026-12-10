import React, { useEffect, useState } from 'react';
import { BookOpen, Copy, Download, FileEdit, FilePlus2, FolderInput, Image as ImageIcon, Info, ListChecks, Package, Search, Trash2, X } from 'lucide-react';
import { COURSE_STATUS_LABELS, Course, CourseStatus, assetUrl } from '../../shared/domain';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatDateTime, relativeTime } from '../lib/format';
import { AssetPicker } from '../components/AssetPicker';
import { Badge, Card, CommitInput, Empty, PageHeader } from '../components/ui';

const STATUS_BADGE: Record<CourseStatus, 'gray' | 'amber' | 'blue' | 'green'> = { draft: 'gray', in_progress: 'amber', ready: 'blue', published: 'green' };
const LANGUAGES: Array<[string, string]> = [
  ['en', 'English'],
  ['zh', 'Chinese']
];

export function CoursesView() {
  const app = useApp();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<CourseStatus | ''>('');
  const [courses, reload] = useLoad(() => api.courses.list(), [app.version], [] as Course[]);
  const [selectedId, setSelectedId] = useState<string | null>(app.courseId);
  const selected = courses.find((c) => c.id === selectedId) || null;
  const [stats, reloadStats] = useLoad(() => (selectedId ? api.courses.stats(selectedId) : Promise.resolve(null)), [selectedId, app.version], null as null | Awaited<ReturnType<typeof api.courses.stats>>);
  const [pickCover, setPickCover] = useState(false);

  // Select the first course when nothing (or a course that no longer exists) is selected.
  useEffect(() => {
    if ((!selectedId || !courses.some((c) => c.id === selectedId)) && courses.length > 0) setSelectedId(courses[0].id);
  }, [courses, selectedId]);

  const filtered = courses.filter(
    (c) =>
      (!status || c.status === status) &&
      (!search.trim() || (c.title + ' ' + c.code + ' ' + c.author + ' ' + c.description).toLowerCase().indexOf(search.trim().toLowerCase()) >= 0)
  );

  const create = async () => {
    const title = await app.prompt({ title: 'New course', label: 'Course title', placeholder: 'e.g. Python Programming Basics', confirmText: 'Create' });
    if (!title) return;
    const c = await app.run(() => api.courses.create({ title, author: app.user.displayName }), 'Course created');
    if (c) {
      setSelectedId(c.id);
      app.setCourseId(c.id);
      app.bump();
    }
  };
  const importCourse = async () => {
    const result = await app.run(() => api.courses.importCourse());
    if (result) {
      app.notify('Imported "' + result.title + '"', 'success');
      setSelectedId(result.courseId);
      app.bump();
    }
  };
  const update = async (patch: Record<string, unknown>) => {
    if (!selected) return;
    const c = await app.run(() => api.courses.update(selected.id, patch));
    if (c) {
      reload();
      if (patch.title !== undefined || patch.status !== undefined) app.bump();
    }
  };
  const remove = async () => {
    if (!selected) return;
    const ok = await app.confirm({
      title: 'Delete course',
      message: 'Delete "' + selected.title + '" with all chapters, sections, materials, questions and assessments?\nBuilt packages stay in their list. This cannot be undone.',
      confirmText: 'Delete course',
      danger: true
    });
    if (!ok) return;
    if (await app.run(() => api.courses.remove(selected.id).then(() => true), 'Course deleted')) {
      const rest = courses.filter((c) => c.id !== selected.id);
      setSelectedId(rest.length ? rest[0].id : null);
      if (app.courseId === selected.id) app.setCourseId(null);
      app.bump();
    }
  };
  const exportProject = async () => {
    if (!selected) return;
    const file = await app.run(() => api.courses.exportProject(selected.id));
    if (file) app.notify('Course project saved to ' + file, 'success');
  };
  const open = (page: 'content' | 'questions' | 'packages') => selected && app.navigate(page, { courseId: selected.id });

  return (
    <div className="page">
      <PageHeader
        icon={BookOpen}
        title="Courses"
        subtitle="Create and manage courses, their information and their publishing status"
        actions={
          <>
            <button className="btn" onClick={importCourse}>
              <FolderInput size={17} /> Import Course
            </button>
            <button className="btn primary" onClick={create}>
              <FilePlus2 size={17} /> New Course
            </button>
          </>
        }
      />
      <div className="split" style={{ gridTemplateColumns: 'minmax(0, 1.5fr) minmax(340px, 1fr)' }}>
        <Card>
          <div className="row mb">
            <div className="search grow">
              <Search size={16} />
              <input className="input" placeholder="Search courses by title, code or author..." value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <select className="select" style={{ width: 180 }} value={status} onChange={(e) => setStatus(e.target.value as CourseStatus | '')}>
              <option value="">All statuses</option>
              {(Object.keys(COURSE_STATUS_LABELS) as CourseStatus[]).map((s) => (
                <option key={s} value={s}>
                  {COURSE_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
          {filtered.length === 0 ? (
            <Empty
              icon={BookOpen}
              title={courses.length === 0 ? 'No courses yet' : 'No courses match the filter'}
              hint={courses.length === 0 ? 'Create a course, then add chapters and sections in the Content Editor.' : undefined}
              action={
                courses.length === 0 && (
                  <button className="btn primary" onClick={create}>
                    <FilePlus2 size={16} /> New Course
                  </button>
                )
              }
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th style={{ width: 60 }} />
                    <th>Course</th>
                    <th>Author</th>
                    <th>Status</th>
                    <th>Version</th>
                    <th>Last modified</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((c) => (
                    <tr
                      key={c.id}
                      className={'clickable' + (c.id === selectedId ? ' selected' : '')}
                      onClick={() => {
                        setSelectedId(c.id);
                        app.setCourseId(c.id);
                      }}
                      onDoubleClick={() => app.navigate('content', { courseId: c.id })}
                    >
                      <td>
                        <div className="file-thumb" style={{ width: 48, height: 36, margin: 0, borderRadius: 6 }}>
                          {c.coverAssetId ? <img src={assetUrl(c.coverAssetId)} alt="" /> : <BookOpen size={18} color="#3b82f6" />}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{c.title}</div>
                        <div className="muted small">{c.code || 'No code'}</div>
                      </td>
                      <td>{c.author || '—'}</td>
                      <td>
                        <Badge color={STATUS_BADGE[c.status]}>{COURSE_STATUS_LABELS[c.status]}</Badge>
                      </td>
                      <td>v{c.versionLabel}</td>
                      <td className="muted">{relativeTime(c.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {selected ? (
          <div className="col" style={{ gap: 16 }}>
            <Card
              title="Course Information"
              icon={Info}
              actions={
                <button className="icon-btn danger" title="Delete course" onClick={remove}>
                  <Trash2 size={17} />
                </button>
              }
            >
              <div className="form-grid">
                <label>Title</label>
                <CommitInput value={selected.title} onCommit={(title) => update({ title })} />
                <label>Course code</label>
                <CommitInput value={selected.code} placeholder="e.g. PY-101" onCommit={(code) => update({ code })} />
                <label>Author</label>
                <CommitInput value={selected.author} onCommit={(author) => update({ author })} />
                <label>Language</label>
                <select className="select" value={selected.language} onChange={(e) => update({ language: e.target.value })}>
                  {LANGUAGES.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                  {/* An imported course may carry another language: keep showing it until it is changed. */}
                  {!LANGUAGES.some(([v]) => v === selected.language) && <option value={selected.language}>{selected.language}</option>}
                </select>
                <label>Status</label>
                <select className="select" value={selected.status} onChange={(e) => update({ status: e.target.value })}>
                  {(Object.keys(COURSE_STATUS_LABELS) as CourseStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {COURSE_STATUS_LABELS[s]}
                    </option>
                  ))}
                </select>
                <label>Next version</label>
                <CommitInput value={selected.versionLabel} onCommit={(versionLabel) => update({ versionLabel })} />
                <label>Cover image</label>
                <div className="row">
                  <div className="file-thumb" style={{ width: 90, height: 60, margin: 0 }}>
                    {selected.coverAssetId ? <img src={assetUrl(selected.coverAssetId)} alt="" /> : <ImageIcon size={20} color="#94a3b8" />}
                  </div>
                  <button className="btn sm" onClick={() => setPickCover(true)}>
                    Choose
                  </button>
                  {selected.coverAssetId && (
                    <button className="icon-btn" title="Remove cover" onClick={() => update({ coverAssetId: null })}>
                      <X size={16} />
                    </button>
                  )}
                </div>
              </div>
              <div className="field mt">
                <label>Description</label>
                <CommitInput multiline rows={3} value={selected.description} onCommit={(description) => update({ description })} />
              </div>
              <div className="field mt">
                <label>Learning objectives (one per line)</label>
                <CommitInput
                  multiline
                  rows={4}
                  value={selected.objectives.join('\n')}
                  onCommit={(v) => update({ objectives: v.split('\n').map((s) => s.trim()).filter((s) => s) })}
                />
              </div>
              <div className="muted small mt">
                Created {formatDateTime(selected.createdAt)} · Modified {formatDateTime(selected.updatedAt)}
                {selected.publishedAt ? ' · Published ' + formatDateTime(selected.publishedAt) : ''}
              </div>
            </Card>
            <Card title="Course Contents" icon={ListChecks} actions={<button className="btn sm ghost" onClick={reloadStats}>Refresh</button>}>
              <div className="grid cols-3" style={{ gap: 10 }}>
                {[
                  ['Chapters', stats ? stats.chapters : 0, '#dbeafe'],
                  ['Sections', stats ? stats.sections : 0, '#dcfce7'],
                  ['Materials', stats ? stats.materials : 0, '#fef3c7'],
                  ['Questions', stats ? stats.questions : 0, '#ede9fe'],
                  ['Assessments', stats ? stats.assessments : 0, '#fce7f3'],
                  ['Packages', stats ? stats.packages : 0, '#ccfbf1']
                ].map(([label, value, bg]) => (
                  <div key={label as string} className="mini-stat" style={{ background: bg as string }}>
                    <div className="v">{value}</div>
                    <div className="l">{label}</div>
                  </div>
                ))}
              </div>
              <div className="grid cols-2 mt" style={{ gap: 10 }}>
                <button className="btn primary" onClick={() => open('content')}>
                  <FileEdit size={16} /> Open in Editor
                </button>
                <button className="btn" onClick={() => open('questions')} disabled={!app.can('questions')}>
                  <ListChecks size={16} /> Questions
                </button>
                <button className="btn accent" onClick={() => open('packages')} disabled={!app.can('packages')}>
                  <Package size={16} /> Build .pau
                </button>
                <button className="btn" onClick={exportProject}>
                  <Download size={16} /> Export Project
                </button>
              </div>
              <div className="muted small mt row">
                <Copy size={14} /> Export Project saves an unencrypted course file for backup or for moving the course to another editor.
              </div>
            </Card>
          </div>
        ) : (
          <Card>
            <Empty icon={Info} title="Select a course" hint="Course information and statistics appear here." />
          </Card>
        )}
      </div>
      {pickCover && <AssetPicker kinds={['image']} title="Choose cover image" onPick={(a) => update({ coverAssetId: a.id })} onClose={() => setPickCover(false)} />}
    </div>
  );
}
