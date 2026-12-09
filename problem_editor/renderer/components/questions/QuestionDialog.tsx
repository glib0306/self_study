import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Save } from 'lucide-react';
import { AssessmentCategory, DIFFICULTY_LABELS, Difficulty, Question, questionTypeLabel } from '../../../shared/domain';
import { validateQuestion } from '../../../shared/validation';
import { api } from '../../lib/api';
import { useApp, useLoad } from '../../lib/app';
import { RichEditor } from '../editor/RichEditor';
import { Modal, TagInput } from '../ui';
import { QuestionSpecEditor } from './QuestionEditor';
import { QuestionPreview } from './QuestionPlayer';

/** Full question editor: content, configuration, scoring and curriculum links (SRS 4.2). */
export function QuestionDialog(props: { questionId: string; onClose: () => void; onSaved: (q: Question) => void }) {
  const app = useApp();
  const [q, setQ] = useState<Question | null>(null);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<'edit' | 'preview'>('edit');
  const [saving, setSaving] = useState(false);
  const [categories] = useLoad(() => api.categories.list(), [], [] as AssessmentCategory[]);
  const [sections, setSections] = useState<Array<{ id: string; title: string; chapterTitle: string }>>([]);

  useEffect(() => {
    app.run(async () => {
      const loaded = await api.questions.get(props.questionId);
      setQ(loaded);
      const tree = await api.courses.tree();
      const course = tree.find((c) => c.chapters.some((ch) => ch.sections.some((s) => s.id === loaded.sectionId)));
      if (course) setSections(await api.sections.listForCourse(course.id));
    });
  }, [props.questionId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!q) return null;
  // Functional update: several editors (text, tags on blur, spec) may report before a re-render.
  const update = (patch: Partial<Question>) => {
    setQ((cur) => (cur ? Object.assign({}, cur, patch) : cur));
    setDirty(true);
  };
  const errors = validateQuestion(q);
  const save = async (close: boolean) => {
    if (saving) return;
    setSaving(true);
    const saved = await app.run(
      () =>
        api.questions.update(q.id, {
          title: q.title,
          description: q.description,
          content: q.content,
          weight: q.weight,
          categoryId: q.categoryId,
          difficulty: q.difficulty,
          scoringMode: q.scoringMode,
          relatedSectionIds: q.relatedSectionIds,
          tags: q.tags,
          spec: q.spec
        }),
      'Question saved'
    );
    setSaving(false);
    if (saved) {
      setQ(saved);
      setDirty(false);
      props.onSaved(saved);
      if (close) props.onClose();
    }
  };
  const close = async () => {
    if (dirty && !(await app.confirm({ title: 'Unsaved changes', message: 'Discard your changes to this question?', confirmText: 'Discard', danger: true }))) return;
    props.onClose();
  };

  return (
    <Modal
      title={
        <span className="row">
          Edit question <span className="badge blue">{questionTypeLabel(q.type)}</span>
        </span>
      }
      size="xwide"
      onClose={close}
      footer={
        <>
          <div className="row grow">
            {errors.length === 0 ? (
              <span className="badge green">
                <CheckCircle2 size={14} /> Ready
              </span>
            ) : (
              <span className="badge amber" title={errors.join('\n')}>
                <AlertTriangle size={14} /> {errors[0]}
                {errors.length > 1 ? ' (+' + (errors.length - 1) + ')' : ''}
              </span>
            )}
          </div>
          <button className="btn" onClick={close}>
            Close
          </button>
          <button className="btn primary" onClick={() => save(false)} disabled={!dirty || saving}>
            <Save size={16} /> Save
          </button>
          <button className="btn accent" onClick={() => save(true)} disabled={saving}>
            Save & close
          </button>
        </>
      }
    >
      <div className="underline-tabs">
        <button className={'tab' + (tab === 'edit' ? ' active' : '')} onClick={() => setTab('edit')}>
          Edit
        </button>
        <button className={'tab' + (tab === 'preview' ? ' active' : '')} onClick={() => setTab('preview')}>
          Student preview
        </button>
      </div>
      {tab === 'preview' ? (
        <QuestionPreview question={q} />
      ) : (
        <div className="split" style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(280px, 1fr)' }}>
          <div className="col" style={{ gap: 14 }}>
            <div className="field">
              <label>Question title</label>
              <input className="input" value={q.title} onChange={(e) => update({ title: e.target.value })} />
            </div>
            <div className="field">
              <label>Question description (instruction shown to the student)</label>
              <textarea className="textarea" rows={2} value={q.description} onChange={(e) => update({ description: e.target.value })} />
            </div>
            <div className="field">
              <label>Question content (code, formulas, images)</label>
              <RichEditor value={q.content} onChange={(content) => update({ content })} compact docKey={q.id} placeholder="Optional: code, formulas, images..." />
            </div>
            <div className="card" style={{ background: 'var(--bg)' }}>
              <QuestionSpecEditor spec={q.spec} onChange={(spec) => update({ spec })} />
            </div>
          </div>
          <div className="col" style={{ gap: 14 }}>
            <div className="field">
              <label>Score weight</label>
              <input className="input" type="number" min={0.5} step={0.5} max={1000} value={q.weight} onChange={(e) => update({ weight: Number(e.target.value) })} />
            </div>
            <div className="field">
              <label>Scoring</label>
              <select className="select" value={q.scoringMode} onChange={(e) => update({ scoringMode: e.target.value as Question['scoringMode'] })}>
                <option value="all_or_nothing">All or nothing</option>
                <option value="partial">Partial credit</option>
              </select>
            </div>
            <div className="field">
              <label>Assessment category</label>
              <select className="select" value={q.categoryId || ''} onChange={(e) => update({ categoryId: e.target.value || null })}>
                <option value="">None</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Difficulty level</label>
              <select className="select" value={q.difficulty} onChange={(e) => update({ difficulty: e.target.value as Difficulty })}>
                {(Object.keys(DIFFICULTY_LABELS) as Difficulty[]).map((d) => (
                  <option key={d} value={d}>
                    {DIFFICULTY_LABELS[d]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Related curriculum sections</label>
              <div className="card" style={{ padding: 8, maxHeight: 200, overflow: 'auto' }}>
                {sections.map((s) => (
                  <label key={s.id} className="check small">
                    <input
                      type="checkbox"
                      checked={q.relatedSectionIds.indexOf(s.id) >= 0}
                      disabled={s.id === q.sectionId}
                      onChange={(e) =>
                        update({ relatedSectionIds: e.target.checked ? q.relatedSectionIds.concat([s.id]) : q.relatedSectionIds.filter((x) => x !== s.id) })
                      }
                    />
                    <span>
                      <span className="muted">{s.chapterTitle} › </span>
                      {s.title}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="field">
              <label>Tags</label>
              <TagInput tags={q.tags} onChange={(tags) => update({ tags })} />
            </div>
            {errors.length > 0 && (
              <div className="alert warn">
                <AlertTriangle size={16} />
                <div>
                  {errors.map((e) => (
                    <div key={e}>{e}</div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
