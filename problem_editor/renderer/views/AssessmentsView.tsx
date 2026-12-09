import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, BarChart3, CheckCircle2, ClipboardList, Copy, Play, Plus, Scale, Search, Settings2, Trash2, X, XCircle } from 'lucide-react';
import {
  ASSESSMENT_TYPE_LABELS,
  Assessment,
  AssessmentCategory,
  AssessmentType,
  CategoryWeight,
  Course,
  DIFFICULTY_LABELS,
  Question,
  QUESTION_TYPES,
  ScoringMethod
} from '../../shared/domain';
import { AssessmentResult, QuestionResponse, scoreAssessment } from '../../shared/scoring';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { relativeTime } from '../lib/format';
import { BarChart, DonutChart, Legend, PALETTE } from '../components/charts';
import { emptyResponse, QuestionPlayer } from '../components/questions/QuestionPlayer';
import { Badge, Card, Check, CommitInput, CourseSelect, Empty, Modal, PageHeader } from '../components/ui';
import { TypeChip } from './QuestionBankView';

const METHODS: Array<{ id: ScoringMethod; label: string; hint: string }> = [
  { id: 'weight', label: 'Weight-based', hint: 'Score = earned weight ÷ total weight of the questions.' },
  { id: 'category', label: 'Category-based', hint: 'Each assessment category contributes its configured percentage.' },
  { id: 'comprehensive', label: 'Comprehensive', hint: 'Average of the weight-based and the category-based score.' }
];

export function AssessmentsView() {
  const app = useApp();
  const [courses] = useLoad(() => api.courses.list(), [app.version], [] as Course[]);
  const [courseId, setCourseId] = useState<string | null>(app.params.courseId || app.courseId);
  const [assessments, reload, , setAssessments] = useLoad(() => (courseId ? api.assessments.list(courseId) : Promise.resolve([] as Assessment[])), [courseId, app.version], [] as Assessment[]);
  const [questions] = useLoad(() => (courseId ? api.questions.list({ courseId }) : Promise.resolve([] as Question[])), [courseId, app.version], [] as Question[]);
  const [categories] = useLoad(() => api.categories.list(), [app.version], [] as AssessmentCategory[]);
  const [sections] = useLoad(() => (courseId ? api.sections.listForCourse(courseId) : Promise.resolve([])), [courseId, app.version], [] as Array<{ id: string; title: string; chapterTitle: string }>);
  const [selectedId, setSelectedId] = useState<string | null>(app.params.assessmentId || null);
  const [search, setSearch] = useState('');
  const [testing, setTesting] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    if ((!courseId || !courses.some((c) => c.id === courseId)) && courses.length > 0) setCourseId(courses[0].id);
  }, [courses, courseId]);
  useEffect(() => {
    if ((!selectedId || !assessments.some((a) => a.id === selectedId)) && assessments.length > 0) setSelectedId(assessments[0].id);
  }, [assessments, selectedId]);

  const a = assessments.find((x) => x.id === selectedId) || null;
  const qById = useMemo(() => new Map(questions.map((q) => [q.id, q])), [questions]);
  const sectionTitle = useMemo(() => new Map(sections.map((s) => [s.id, s.title])), [sections]);
  const chosen = a ? a.questionIds.map((id) => qById.get(id)).filter((q): q is Question => !!q) : [];
  const available = questions.filter(
    (q) => a && a.questionIds.indexOf(q.id) < 0 && (!search.trim() || (q.title + ' ' + (sectionTitle.get(q.sectionId) || '')).toLowerCase().indexOf(search.trim().toLowerCase()) >= 0)
  );
  const totalWeight = chosen.reduce((s, q) => s + q.weight, 0);

  const update = async (patch: Partial<Assessment>) => {
    if (!a) return;
    const id = a.id;
    seq.current += 1;
    const mine = seq.current;
    // Show the change at once, so quick successive clicks (add, remove, reorder) build on each
    // other instead of on the list from before the previous click; the server copy replaces it.
    setAssessments(assessments.map((x) => (x.id === id ? Object.assign({}, x, patch) : x)));
    const next = await app.run(() => api.assessments.update(id, patch as Record<string, unknown>));
    if (!next) reload();
    // Only the reply to the newest change is taken over; older replies would undo later clicks.
    else if (mine === seq.current) setAssessments((cur) => cur.map((x) => (x.id === id ? next : x)));
  };
  const create = async () => {
    if (!courseId) return;
    const title = await app.prompt({ title: 'New assessment', label: 'Title', placeholder: 'e.g. Chapter 1 Quiz', confirmText: 'Create' });
    if (!title) return;
    const created = await app.run(() => api.assessments.create(courseId, title), 'Assessment created');
    if (created) {
      setSelectedId(created.id);
      reload();
      app.bump();
    }
  };
  const duplicate = async () => {
    if (!a) return;
    const d = await app.run(() => api.assessments.duplicate(a.id), 'Assessment duplicated');
    if (d) {
      setSelectedId(d.id);
      reload();
    }
  };
  const remove = async () => {
    if (!a) return;
    if (!(await app.confirm({ title: 'Delete assessment', message: 'Delete "' + a.title + '"? The questions stay in the question bank.', confirmText: 'Delete', danger: true }))) return;
    if (await app.run(() => api.assessments.remove(a.id).then(() => true), 'Deleted')) {
      setSelectedId(null);
      reload();
      app.bump();
    }
  };
  const setQuestions = (ids: string[]) => update({ questionIds: ids });
  // i is a position in the visible list, which skips ids of questions that are not loaded.
  const move = (i: number, d: number) => {
    if (!a) return;
    const j = i + d;
    if (j < 0 || j >= chosen.length) return;
    const ids = a.questionIds.slice();
    const pi = ids.indexOf(chosen[i].id);
    const pj = ids.indexOf(chosen[j].id);
    ids[pi] = chosen[j].id;
    ids[pj] = chosen[i].id;
    setQuestions(ids);
  };

  const weights: CategoryWeight[] = a
    ? categories.map((c) => a.categoryWeights.find((w) => w.categoryId === c.id) || { categoryId: c.id, enabled: false, weight: 0 })
    : [];
  const weightSum = weights.filter((w) => w.enabled).reduce((s, w) => s + w.weight, 0);
  const setWeight = (categoryId: string, patch: Partial<CategoryWeight>) =>
    update({ categoryWeights: weights.map((w) => (w.categoryId === categoryId ? Object.assign({}, w, patch) : w)) });
  const balance = () => {
    const enabled = weights.filter((w) => w.enabled);
    if (enabled.length === 0) return;
    const each = Math.floor(100 / enabled.length);
    let rest = 100 - each * enabled.length;
    update({
      categoryWeights: weights.map((w) => {
        if (!w.enabled) return w;
        const extra = rest > 0 ? 1 : 0;
        rest -= extra;
        return Object.assign({}, w, { weight: each + extra });
      })
    });
  };

  const catData = categories
    .map((c, i) => ({ label: c.name, value: chosen.filter((q) => q.categoryId === c.id).reduce((s, q) => s + q.weight, 0), color: PALETTE[i % PALETTE.length] }))
    .filter((d) => d.value > 0);
  const uncategorized = chosen.filter((q) => !q.categoryId).reduce((s, q) => s + q.weight, 0);
  if (uncategorized > 0) catData.push({ label: 'Uncategorized', value: uncategorized, color: '#94a3b8' });
  const typeData = QUESTION_TYPES.map((t) => ({ label: t.short, value: chosen.filter((q) => q.type === t.type).length }));

  return (
    <div className="page">
      <PageHeader
        icon={BarChart3}
        title="Assessments"
        subtitle="Compose examinations from the question bank and configure how they are scored"
        actions={
          <>
            <CourseSelect
              courses={courses}
              value={courseId}
              onChange={(id) => {
                setCourseId(id);
                app.setCourseId(id);
                setSelectedId(null);
              }}
              style={{ width: 230 }}
            />
            <button className="btn" disabled={!a || chosen.length === 0} onClick={() => setTesting(true)}>
              <Play size={17} /> Test Run
            </button>
            <button className="btn primary" onClick={create} disabled={!courseId}>
              <Plus size={17} /> New Assessment
            </button>
          </>
        }
      />
      <div className="split" style={{ gridTemplateColumns: '280px minmax(0, 1fr) 320px' }}>
        <Card title="Assessments" icon={ClipboardList}>
          {assessments.length === 0 ? (
            <Empty title="No assessments" hint="Create a quiz, unit test or exam for this course." />
          ) : (
            <div className="col" style={{ gap: 8 }}>
              {assessments.map((x) => (
                <div
                  key={x.id}
                  className={'radio-card' + (x.id === selectedId ? ' active' : '')}
                  style={{ flexDirection: 'column', gap: 4 }}
                  onClick={() => setSelectedId(x.id)}
                >
                  <div className="row" style={{ width: '100%' }}>
                    <b className="grow ellipsis">{x.title}</b>
                    <Badge color={x.status === 'published' ? 'green' : 'gray'}>{x.status === 'published' ? 'Published' : 'Draft'}</Badge>
                  </div>
                  <div className="muted small">
                    {ASSESSMENT_TYPE_LABELS[x.type]} · {x.questionIds.length} questions · {x.durationMinutes ? x.durationMinutes + ' min' : 'no limit'}
                  </div>
                  <div className="muted small">Modified {relativeTime(x.updatedAt)}</div>
                </div>
              ))}
            </div>
          )}
        </Card>

        {!a ? (
          <Card>
            <Empty icon={ClipboardList} title="Select or create an assessment" />
          </Card>
        ) : (
          <div className="col" style={{ gap: 16, minWidth: 0 }}>
            <Card
              title="Assessment Settings"
              icon={Settings2}
              actions={
                <>
                  <button className="icon-btn" title="Duplicate" onClick={duplicate}>
                    <Copy size={17} />
                  </button>
                  <button className="icon-btn danger" title="Delete" onClick={remove}>
                    <Trash2 size={17} />
                  </button>
                </>
              }
            >
              <div className="grid cols-3" style={{ gap: 12 }}>
                <div className="field" style={{ gridColumn: 'span 2' }}>
                  <label>Title</label>
                  <CommitInput value={a.title} onCommit={(title) => title.trim() && update({ title })} />
                </div>
                <div className="field">
                  <label>Type</label>
                  <select className="select" value={a.type} onChange={(e) => update({ type: e.target.value as AssessmentType })}>
                    {(Object.keys(ASSESSMENT_TYPE_LABELS) as AssessmentType[]).map((t) => (
                      <option key={t} value={t}>
                        {ASSESSMENT_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label title="0 = no time limit">Duration (minutes)</label>
                  <CommitInput type="number" value={String(a.durationMinutes)} onCommit={(v) => update({ durationMinutes: Number(v) || 0 })} />
                </div>
                <div className="field">
                  <label>Total score</label>
                  <CommitInput type="number" value={String(a.totalScore)} onCommit={(v) => update({ totalScore: Number(v) })} />
                </div>
                <div className="field">
                  <label>Passing score</label>
                  <CommitInput type="number" value={String(a.passingScore)} onCommit={(v) => update({ passingScore: Number(v) })} />
                </div>
              </div>
              <div className="row mt">
                <Check checked={a.shuffleQuestions} onChange={(v) => update({ shuffleQuestions: v })} label="Shuffle question order for each student" />
                <span className="grow" />
                <span className="muted small">Status</span>
                <select className="select" style={{ width: 140 }} value={a.status} onChange={(e) => update({ status: e.target.value as Assessment['status'] })}>
                  <option value="draft">Draft</option>
                  <option value="published">Published</option>
                </select>
              </div>
            </Card>

            <Card title={'Questions (' + chosen.length + ')'} icon={ClipboardList}>
              <div className="split" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' }}>
                <div>
                  <div className="section-label" style={{ marginTop: 0 }}>
                    Question bank ({available.length})
                  </div>
                  <div className="search mb">
                    <Search size={16} />
                    <input className="input" placeholder="Search..." value={search} onChange={(e) => setSearch(e.target.value)} />
                  </div>
                  <div style={{ maxHeight: 340, overflow: 'auto' }}>
                    {available.map((q) => (
                      <div key={q.id} className="tree-row" onDoubleClick={() => setQuestions(a.questionIds.concat([q.id]))}>
                        <TypeChip type={q.type} />
                        <span className="label">
                          {q.title}
                          <div className="muted small ellipsis">{sectionTitle.get(q.sectionId)}</div>
                        </span>
                        <button className="icon-btn" title="Add" onClick={() => setQuestions(a.questionIds.concat([q.id]))}>
                          <Plus size={16} />
                        </button>
                      </div>
                    ))}
                    {available.length === 0 && <div className="muted small">No more questions. Add questions in the Question Bank.</div>}
                  </div>
                  {available.length > 0 && (
                    <button className="btn sm mt" onClick={() => setQuestions(a.questionIds.concat(available.map((q) => q.id)))}>
                      Add all shown
                    </button>
                  )}
                </div>
                <div>
                  <div className="section-label" style={{ marginTop: 0 }}>
                    In this assessment · total weight {totalWeight}
                  </div>
                  <div style={{ maxHeight: 390, overflow: 'auto' }}>
                    {chosen.map((q, i) => (
                      <div key={q.id} className="tree-row">
                        <span className="muted small" style={{ width: 20 }}>
                          {i + 1}.
                        </span>
                        <TypeChip type={q.type} />
                        <span className="label">
                          {q.title}
                          <div className="muted small">
                            {DIFFICULTY_LABELS[q.difficulty]} · weight {q.weight}
                          </div>
                        </span>
                        <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)}>
                          <ArrowUp size={15} />
                        </button>
                        <button className="icon-btn" disabled={i === chosen.length - 1} onClick={() => move(i, 1)}>
                          <ArrowDown size={15} />
                        </button>
                        <button className="icon-btn danger" onClick={() => setQuestions(a.questionIds.filter((id) => id !== q.id))}>
                          <X size={15} />
                        </button>
                      </div>
                    ))}
                    {chosen.length === 0 && <Empty title="No questions selected" hint="Add questions from the bank on the left." />}
                  </div>
                </div>
              </div>
            </Card>
          </div>
        )}

        {a && (
          <div className="col" style={{ gap: 16 }}>
            <Card title="Scoring Method" icon={Scale}>
              <div className="col" style={{ gap: 8 }}>
                {METHODS.map((m) => (
                  <label key={m.id} className={'radio-card' + (a.scoringMethod === m.id ? ' active' : '')}>
                    <input type="radio" name="method" checked={a.scoringMethod === m.id} onChange={() => update({ scoringMethod: m.id })} />
                    <div>
                      <b>{m.label}</b>
                      <div className="muted small">{m.hint}</div>
                    </div>
                  </label>
                ))}
              </div>
              {a.scoringMethod !== 'weight' && (
                <>
                  <div className="row mt">
                    <div className="section-label grow" style={{ margin: 0 }}>
                      Category weights
                    </div>
                    <button className="btn sm ghost" onClick={balance}>
                      Balance
                    </button>
                  </div>
                  {weights.map((w) => {
                    const c = categories.find((x) => x.id === w.categoryId);
                    return (
                      <div key={w.categoryId} className="row" style={{ padding: '4px 0' }}>
                        <input type="checkbox" className="tree-check" checked={w.enabled} onChange={(e) => setWeight(w.categoryId, { enabled: e.target.checked })} />
                        <span className="grow small">{c ? c.name : '?'}</span>
                        <input
                          className="input"
                          style={{ width: 70, padding: '5px 8px' }}
                          type="number"
                          min={0}
                          max={100}
                          disabled={!w.enabled}
                          defaultValue={w.weight}
                          key={a.id + w.categoryId + w.weight}
                          onBlur={(e) => Number(e.target.value) !== w.weight && setWeight(w.categoryId, { weight: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })}
                        />
                        <span className="muted small">%</span>
                      </div>
                    );
                  })}
                  <div className={'alert small mt ' + (weightSum === 100 ? 'ok' : 'warn')}>
                    {weightSum === 100 ? <CheckCircle2 size={15} /> : <XCircle size={15} />} Enabled weights sum to {weightSum}%{weightSum === 100 ? '' : ' (should be 100%; scores are re-normalised)'}
                  </div>
                </>
              )}
            </Card>
            <Card title="Composition" icon={BarChart3}>
              {chosen.length === 0 ? (
                <div className="muted small">Add questions to see the composition.</div>
              ) : (
                <>
                  <div className="row" style={{ gap: 14 }}>
                    <DonutChart data={catData} size={120} centerValue={totalWeight} centerLabel="weight" />
                    <Legend data={catData.map((d) => ({ label: d.label, value: Math.round((d.value / totalWeight) * 100) + '%', color: d.color }))} />
                  </div>
                  <div className="section-label mt">Question types</div>
                  <BarChart data={typeData} height={120} colors={PALETTE} />
                </>
              )}
            </Card>
          </div>
        )}
      </div>
      {testing && a && (
        <TestRun assessment={a} questions={chosen} categories={categories} sectionTitles={sectionTitle} onClose={() => setTesting(false)} />
      )}
    </div>
  );
}

/** Lets the author take the assessment as a student and see the scored result (SRS 5). */
function TestRun(props: { assessment: Assessment; questions: Question[]; categories: AssessmentCategory[]; sectionTitles: Map<string, string>; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [responses, setResponses] = useState<Record<string, QuestionResponse>>(() => {
    const r: Record<string, QuestionResponse> = {};
    props.questions.forEach((q) => (r[q.id] = emptyResponse(q)));
    return r;
  });
  const [result, setResult] = useState<AssessmentResult | null>(null);
  const q = props.questions[index];
  const submit = () => {
    const titles: Record<string, string> = {};
    props.sectionTitles.forEach((v, k) => (titles[k] = v));
    setResult(scoreAssessment(props.assessment, props.questions, responses, props.categories, titles));
  };
  return (
    <Modal
      title={'Test run: ' + props.assessment.title}
      size="wide"
      onClose={props.onClose}
      footer={
        result ? (
          <button className="btn primary" onClick={props.onClose}>
            Close
          </button>
        ) : (
          <>
            <span className="grow muted small">
              Question {index + 1} of {props.questions.length}
            </span>
            <button className="btn" disabled={index === 0} onClick={() => setIndex(index - 1)}>
              Previous
            </button>
            {index < props.questions.length - 1 ? (
              <button className="btn primary" onClick={() => setIndex(index + 1)}>
                Next
              </button>
            ) : (
              <button className="btn accent" onClick={submit}>
                Submit
              </button>
            )}
          </>
        )
      }
    >
      {result ? (
        <div className="col" style={{ gap: 14 }}>
          <div className={'result-banner ' + (result.passed ? 'alert ok' : 'alert error')}>
            {result.passed ? <CheckCircle2 size={22} /> : <XCircle size={22} />}
            Score {result.scaledScore} / {result.totalScore} ({result.methodPercent}%) — {result.passed ? 'Passed' : 'Not passed'} (passing score {result.passingScore})
          </div>
          <div className="grid cols-2">
            <div>
              <div className="section-label">By category</div>
              {result.byCategory.map((c) => (
                <div key={c.id} className="row small" style={{ padding: '3px 0' }}>
                  <span className="grow">{c.name}</span>
                  <Badge color={c.level === 'strong' ? 'green' : c.level === 'weak' ? 'red' : 'amber'}>{Math.round(c.percent)}%</Badge>
                </div>
              ))}
            </div>
            <div>
              <div className="section-label">By section</div>
              {result.bySection.map((c) => (
                <div key={c.id} className="row small" style={{ padding: '3px 0' }}>
                  <span className="grow">{c.name}</span>
                  <Badge color={c.level === 'strong' ? 'green' : c.level === 'weak' ? 'red' : 'amber'}>{Math.round(c.percent)}%</Badge>
                </div>
              ))}
            </div>
          </div>
          {result.strongAreas.length > 0 && <div className="alert ok small">Strong areas: {result.strongAreas.join(', ')}</div>}
          {result.weakAreas.length > 0 && <div className="alert warn small">Weak areas: {result.weakAreas.join(', ')}</div>}
          {result.sectionsToReview.length > 0 && <div className="alert info small">Sections to review: {result.sectionsToReview.join(', ')}</div>}
        </div>
      ) : q ? (
        <div>
          <div className="progress mb">
            <div style={{ width: ((index + 1) / props.questions.length) * 100 + '%' }} />
          </div>
          <QuestionPlayer key={q.id} question={q} response={responses[q.id]} onResponse={(r) => setResponses((cur) => Object.assign({}, cur, { [q.id]: r }))} showStem />
        </div>
      ) : null}
    </Modal>
  );
}
