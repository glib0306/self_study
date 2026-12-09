import React, { useEffect, useMemo, useState } from 'react';
import { Copy, Download, Eye, FileEdit, FolderTree, Info, ListChecks, Package, Plus, Search, Trash2, Upload } from 'lucide-react';
import {
  AssessmentCategory,
  Course,
  CourseNode,
  DIFFICULTY_LABELS,
  Difficulty,
  Question,
  QUESTION_TYPES,
  QuestionType,
  questionTypeLabel
} from '../../shared/domain';
import { validateQuestion } from '../../shared/validation';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatDateTime } from '../lib/format';
import { CourseTree, TreeSel } from '../components/CourseTree';
import { QuestionDialog } from '../components/questions/QuestionDialog';
import { QuestionPreview } from '../components/questions/QuestionPlayer';
import { Badge, Card, CourseSelect, Empty, Modal, PageHeader, Pagination } from '../components/ui';

export const TYPE_COLORS: Record<QuestionType, string> = {
  fill_blank: '#3b82f6',
  matching: '#14b8a6',
  multiple_choice: '#8b5cf6',
  single_choice: '#22c55e',
  figure_selection: '#f59e0b',
  audio_listening: '#ec4899',
  jigsaw: '#ef4444'
};

export function TypeChip(props: { type: QuestionType }) {
  const t = QUESTION_TYPES.find((x) => x.type === props.type);
  return (
    <span className="type-chip" style={{ background: TYPE_COLORS[props.type] }} title={t ? t.label : props.type}>
      {t ? t.short : '?'}
    </span>
  );
}

const DIFF_BADGE: Record<Difficulty, 'green' | 'amber' | 'red'> = { easy: 'green', medium: 'amber', hard: 'red' };
const PAGE_SIZE = 12;

export function QuestionBankView() {
  const app = useApp();
  const [courses] = useLoad(() => api.courses.list(), [app.version], [] as Course[]);
  const [tree, reloadTree] = useLoad(() => api.courses.tree(), [app.version], [] as CourseNode[]);
  const [categories] = useLoad(() => api.categories.list(), [app.version], [] as AssessmentCategory[]);
  const [courseId, setCourseId] = useState<string | null>(app.params.courseId || app.courseId);
  const [folder, setFolder] = useState<TreeSel | null>(app.params.sectionId ? { kind: 'section', id: app.params.sectionId } : null);
  const [type, setType] = useState<QuestionType | ''>('');
  const [categoryId, setCategoryId] = useState('');
  const [difficulty, setDifficulty] = useState<Difficulty | ''>('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(app.params.questionId || null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [previewing, setPreviewing] = useState<Question | null>(null);

  useEffect(() => {
    if ((!courseId || !courses.some((c) => c.id === courseId)) && courses.length > 0) setCourseId(courses[0].id);
  }, [courses, courseId]);

  const filter = useMemo(() => {
    const f: Record<string, unknown> = { courseId };
    if (folder && folder.kind === 'chapter') f.chapterId = folder.id;
    if (folder && folder.kind === 'section') f.sectionId = folder.id;
    if (categoryId) f.categoryId = categoryId;
    if (difficulty) f.difficulty = difficulty;
    if (search.trim()) f.search = search.trim();
    return f;
  }, [courseId, folder, categoryId, difficulty, search]);

  const [all, reload] = useLoad(() => (courseId ? api.questions.list(filter) : Promise.resolve([] as Question[])), [JSON.stringify(filter), app.version], [] as Question[]);
  const list = type ? all.filter((q) => q.type === type) : all;
  const pageItems = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const selected = all.find((q) => q.id === selectedId) || null;
  useEffect(() => {
    setPage(1);
    // Hidden ticked questions must not be deleted or exported after the filter changed.
    setChecked(new Set());
  }, [JSON.stringify(filter), type]); // eslint-disable-line react-hooks/exhaustive-deps
  // Stay on an existing page after deleting the last questions of the last page.
  useEffect(() => {
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    if (page > pages) setPage(pages);
  }, [list.length, page]);
  useEffect(() => {
    if ((!selectedId || !all.some((q) => q.id === selectedId)) && list.length > 0) setSelectedId(list[0].id);
  }, [all, type]); // eslint-disable-line react-hooks/exhaustive-deps

  const courseTree = tree.filter((c) => c.id === courseId);
  const sectionTitles = useMemo(() => {
    const m = new Map<string, string>();
    tree.forEach((c) => c.chapters.forEach((ch) => ch.sections.forEach((s) => m.set(s.id, s.title))));
    return m;
  }, [tree]);
  const sectionCounts = useMemo(() => {
    const m = new Map<string, number>();
    courseTree.forEach((c) => c.chapters.forEach((ch) => ch.sections.forEach((s) => m.set(s.id, s.questionCount))));
    return m;
  }, [courseTree]);
  const catName = (id: string | null) => (id ? (categories.find((c) => c.id === id) || { name: '—' }).name : '—');
  const typeCounts = useMemo(() => {
    const m: Record<string, number> = {};
    all.forEach((q) => (m[q.type] = (m[q.type] || 0) + 1));
    return m;
  }, [all]);

  const changed = () => {
    reload();
    reloadTree();
  };
  const duplicate = async (q: Question) => {
    const d = await app.run(() => api.questions.duplicate(q.id), 'Question duplicated');
    if (d) {
      setSelectedId(d.id);
      changed();
    }
  };
  const remove = async (ids: string[]) => {
    if (ids.length === 0) return;
    const ok = await app.confirm({
      title: 'Delete questions',
      message: 'Delete ' + (ids.length === 1 ? 'this question' : ids.length + ' questions') + '? They are also removed from assessments.',
      confirmText: 'Delete',
      danger: true
    });
    if (!ok) return;
    await app.run(async () => {
      for (const id of ids) await api.questions.remove(id);
    }, 'Deleted');
    setChecked(new Set());
    if (selectedId && ids.indexOf(selectedId) >= 0) setSelectedId(null);
    changed();
  };
  const exportQuestions = async () => {
    const ids = checked.size > 0 ? Array.from(checked) : list.map((q) => q.id);
    if (ids.length === 0) return app.notify('There are no questions to export.', 'error');
    const file = await app.run(() => api.questions.exportFile(ids));
    if (file) app.notify(ids.length + ' questions exported to ' + file, 'success');
  };
  const importQuestions = async () => {
    const sectionId = folder && folder.kind === 'section' ? folder.id : null;
    if (!sectionId) return app.notify('Select the section (in Question Folders) that should receive the imported questions.', 'error');
    const n = await app.run(() => api.questions.importFile(sectionId));
    if (n) {
      app.notify(n + ' questions imported', 'success');
      changed();
    }
  };
  const toggleCheck = (id: string, v: boolean) => {
    const next = new Set(checked);
    if (v) next.add(id);
    else next.delete(id);
    setChecked(next);
  };

  return (
    <div className="page">
      <PageHeader
        icon={ListChecks}
        title="Question Bank"
        subtitle="Create and manage examination questions of seven types, linked to curriculum sections"
        actions={
          <>
            <button className="btn" onClick={importQuestions}>
              <Upload size={17} /> Import
            </button>
            <button className="btn" onClick={exportQuestions}>
              <Download size={17} /> Export{checked.size > 0 ? ' (' + checked.size + ')' : ''}
            </button>
            <button className="btn primary" onClick={() => setCreating(true)} disabled={!courseId}>
              <Plus size={17} /> New Question
            </button>
            {app.can('packages') && (
              <button className="btn accent" disabled={!courseId} onClick={() => app.navigate('packages', { courseId })}>
                <Package size={17} /> Build .pau
              </button>
            )}
          </>
        }
      />
      <div className="split" style={{ gridTemplateColumns: '250px minmax(0, 1fr) 310px' }}>
        <Card title="Question Folders" icon={FolderTree} style={{ padding: '14px 10px' }}>
          <CourseSelect
            courses={courses}
            value={courseId}
            onChange={(id) => {
              setCourseId(id);
              app.setCourseId(id);
              setFolder(null);
            }}
            style={{ marginBottom: 10 }}
          />
          <div className={'tree-row' + (!folder || folder.kind === 'course' ? ' selected' : '')} onClick={() => setFolder(null)}>
            <ListChecks size={16} className="course-icon" />
            <span className="label">All questions</span>
            <span className="count">{courseTree.length ? courseTree[0].chapters.reduce((n, ch) => n + ch.sections.reduce((m, s) => m + s.questionCount, 0), 0) : 0}</span>
          </div>
          <div style={{ maxHeight: 'calc(100vh - 290px)', overflow: 'auto' }}>
            {courseTree.length > 0 && courseTree[0].chapters.length > 0 ? (
              <CourseTree
                tree={courseTree}
                selected={folder}
                onSelect={(sel) => setFolder(sel.kind === 'course' ? null : sel)}
                onChanged={changed}
                sectionBadge={(id) => <span className="count">{sectionCounts.get(id) || 0}</span>}
              />
            ) : (
              <div className="muted small" style={{ padding: 8 }}>
                Add chapters and sections in the Content Editor first; questions belong to sections.
              </div>
            )}
          </div>
        </Card>

        <Card>
          <div className="row mb">
            <div className="search grow">
              <Search size={16} />
              <input className="input" placeholder="Search questions by title, description or tag..." value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <select className="select" style={{ width: 170 }} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">All categories</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select className="select" style={{ width: 140 }} value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty | '')}>
              <option value="">All levels</option>
              {(Object.keys(DIFFICULTY_LABELS) as Difficulty[]).map((d) => (
                <option key={d} value={d}>
                  {DIFFICULTY_LABELS[d]}
                </option>
              ))}
            </select>
          </div>
          <div className="underline-tabs" style={{ flexWrap: 'nowrap', overflowX: 'auto', gap: 0 }}>
            <button className={'tab' + (type === '' ? ' active' : '')} style={{ padding: '8px 10px', whiteSpace: 'nowrap' }} onClick={() => setType('')}>
              All <span className="muted">{all.length}</span>
            </button>
            {QUESTION_TYPES.map((t) => (
              <button
                key={t.type}
                className={'tab' + (type === t.type ? ' active' : '')}
                style={{ padding: '8px 9px', whiteSpace: 'nowrap', fontSize: 13.5 }}
                title={t.label}
                onClick={() => setType(t.type)}
              >
                <span className="type-chip" style={{ background: TYPE_COLORS[t.type], minWidth: 26, padding: '1px 5px', fontSize: 11 }}>
                  {t.short}
                </span>
                {t.label.split(' ')[0]} <span className="muted">{typeCounts[t.type] || 0}</span>
              </button>
            ))}
          </div>
          {list.length === 0 ? (
            <Empty
              icon={ListChecks}
              title={all.length === 0 ? 'No questions here yet' : 'No questions match the filter'}
              action={
                <button className="btn primary" onClick={() => setCreating(true)} disabled={!courseId}>
                  <Plus size={16} /> New Question
                </button>
              }
            />
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>
                        <input
                          type="checkbox"
                          className="tree-check"
                          checked={pageItems.length > 0 && pageItems.every((q) => checked.has(q.id))}
                          onChange={(e) => {
                            const next = new Set(checked);
                            pageItems.forEach((q) => (e.target.checked ? next.add(q.id) : next.delete(q.id)));
                            setChecked(next);
                          }}
                        />
                      </th>
                      <th style={{ width: 50 }}>Type</th>
                      <th>Question</th>
                      <th>Category</th>
                      <th>Level</th>
                      <th className="right">Weight</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageItems.map((q) => {
                      const errors = validateQuestion(q);
                      return (
                        <tr
                          key={q.id}
                          className={'clickable' + (q.id === selectedId ? ' selected' : '')}
                          onClick={() => setSelectedId(q.id)}
                          onDoubleClick={() => setEditing(q.id)}
                        >
                          <td onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" className="tree-check" checked={checked.has(q.id)} onChange={(e) => toggleCheck(q.id, e.target.checked)} />
                          </td>
                          <td>
                            <TypeChip type={q.type} />
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }} className="ellipsis">
                              {q.title} {errors.length > 0 && <Badge color="amber">Incomplete</Badge>}
                            </div>
                            <div className="muted small ellipsis">{sectionTitles.get(q.sectionId) || ''}</div>
                          </td>
                          <td className="small">{catName(q.categoryId)}</td>
                          <td>
                            <Badge color={DIFF_BADGE[q.difficulty]}>{DIFFICULTY_LABELS[q.difficulty]}</Badge>
                          </td>
                          <td className="right">{q.weight}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="row mt">
                <span className="muted small">
                  Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, list.length)} of {list.length}
                </span>
                <span className="grow" />
                {checked.size > 0 && (
                  <button className="btn sm danger" onClick={() => remove(Array.from(checked))}>
                    <Trash2 size={14} /> Delete {checked.size} selected
                  </button>
                )}
              </div>
              <Pagination page={page} total={list.length} pageSize={PAGE_SIZE} onPage={setPage} />
            </>
          )}
        </Card>

        <Card title="Question Details" icon={Info}>
          {!selected ? (
            <Empty title="No question selected" hint="Select a question to see its details. Double-click to edit." />
          ) : (
            <div className="col" style={{ gap: 12 }}>
              <div className="row">
                <TypeChip type={selected.type} />
                <b className="grow">{questionTypeLabel(selected.type)}</b>
                <Badge color={DIFF_BADGE[selected.difficulty]}>{DIFFICULTY_LABELS[selected.difficulty]}</Badge>
              </div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>{selected.title}</div>
              {selected.description && <div className="muted">{selected.description}</div>}
              <div className="kv">
                <div>Section</div>
                <div>{sectionTitles.get(selected.sectionId) || '—'}</div>
                <div>Category</div>
                <div>{catName(selected.categoryId)}</div>
                <div>Weight</div>
                <div>{selected.weight}</div>
                <div>Scoring</div>
                <div>{selected.scoringMode === 'partial' ? 'Partial credit' : 'All or nothing'}</div>
                <div>Related</div>
                <div>{selected.relatedSectionIds.map((id) => sectionTitles.get(id) || '?').join(', ') || '—'}</div>
                <div>Tags</div>
                <div>{selected.tags.length ? selected.tags.map((t) => <span key={t} className="tag" style={{ marginRight: 4 }}>{t}</span>) : '—'}</div>
                <div>Modified</div>
                <div>{formatDateTime(selected.updatedAt)}</div>
              </div>
              {validateQuestion(selected).map((e) => (
                <div key={e} className="alert warn small">
                  {e}
                </div>
              ))}
              <div className="grid cols-2" style={{ gap: 8 }}>
                <button className="btn primary" onClick={() => setEditing(selected.id)}>
                  <FileEdit size={16} /> Edit
                </button>
                <button className="btn" onClick={() => setPreviewing(selected)}>
                  <Eye size={16} /> Preview
                </button>
                <button className="btn" onClick={() => duplicate(selected)}>
                  <Copy size={16} /> Duplicate
                </button>
                <button className="btn danger" onClick={() => remove([selected.id])}>
                  <Trash2 size={16} /> Delete
                </button>
              </div>
            </div>
          )}
        </Card>
      </div>

      {creating && courseId && (
        <NewQuestionDialog
          courseId={courseId}
          defaultSectionId={folder && folder.kind === 'section' ? folder.id : null}
          onClose={() => setCreating(false)}
          onCreated={(q) => {
            setCreating(false);
            setSelectedId(q.id);
            changed();
            setEditing(q.id);
          }}
        />
      )}
      {editing && (
        <QuestionDialog
          questionId={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            reload();
            app.bump();
          }}
        />
      )}
      {previewing && (
        <Modal title={'Student preview: ' + previewing.title} size="wide" onClose={() => setPreviewing(null)}>
          <QuestionPreview question={previewing} />
        </Modal>
      )}
    </div>
  );
}

function NewQuestionDialog(props: { courseId: string; defaultSectionId: string | null; onClose: () => void; onCreated: (q: Question) => void }) {
  const app = useApp();
  const [sections] = useLoad(() => api.sections.listForCourse(props.courseId), [props.courseId], [] as Array<{ id: string; title: string; chapterTitle: string }>);
  const [sectionId, setSectionId] = useState(props.defaultSectionId || '');
  const [type, setType] = useState<QuestionType>('single_choice');
  const [title, setTitle] = useState('');
  useEffect(() => {
    if (!sectionId && sections.length > 0) setSectionId(sections[0].id);
  }, [sections, sectionId]);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    const q = await app.run(() => api.questions.create(sectionId, type, title.trim() || undefined));
    setBusy(false);
    if (q) props.onCreated(q);
  };
  return (
    <Modal
      title="New question"
      size="wide"
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!sectionId || busy} onClick={create}>
            Create & edit
          </button>
        </>
      }
    >
      {sections.length === 0 ? (
        <div className="alert warn">This course has no sections. Add chapters and sections in the Content Editor first.</div>
      ) : (
        <div className="col" style={{ gap: 14 }}>
          <div className="section-label" style={{ margin: 0 }}>
            Question type
          </div>
          <div className="grid cols-4" style={{ gap: 10 }}>
            {QUESTION_TYPES.map((t) => (
              <label key={t.type} className={'radio-card' + (type === t.type ? ' active' : '')}>
                <input type="radio" name="qtype" checked={type === t.type} onChange={() => setType(t.type)} />
                <div className="row" style={{ gap: 8 }}>
                  <TypeChip type={t.type} />
                  <b>{t.label}</b>
                </div>
              </label>
            ))}
          </div>
          <div className="grid cols-2">
            <div className="field">
              <label>Curriculum section</label>
              <select className="select" value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.chapterTitle} › {s.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Title (optional)</label>
              <input
                className="input"
                value={title}
                placeholder={questionTypeLabel(type) + ' question'}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && sectionId && !busy && create()}
              />
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
