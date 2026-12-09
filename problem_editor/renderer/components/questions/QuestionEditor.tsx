/** Type-specific configuration editors for the seven question types (SRS 4.1, 4.2). */
import React, { useRef, useState } from 'react';
import { Image as ImageIcon, Music, Plus, Trash2, X } from 'lucide-react';
import {
  Asset,
  assetUrl,
  AudioListeningSpec,
  ChoiceOption,
  FigureRegion,
  FigureSelectionSpec,
  FillBlankSpec,
  JigsawSpec,
  MatchingSpec,
  MultipleChoiceSpec,
  QuestionSpec,
  SingleChoiceSpec
} from '../../../shared/domain';
import { blankIdsInTemplate } from '../../../shared/validation';
import { newId } from '../../lib/api';
import { AssetPicker } from '../AssetPicker';
import { TagInput } from '../ui';

type SpecProps<T> = { spec: T; onChange: (spec: T) => void };

const LETTERS = 'ABCDEFGHIJKLMNOPQRST';

function AssetField(props: { label: string; assetId: string | null; kinds: Asset['kind'][]; onChange: (id: string | null) => void; audio?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="field">
      <label>{props.label}</label>
      <div className="row">
        <button className="btn sm" onClick={() => setOpen(true)}>
          {props.audio ? <Music size={15} /> : <ImageIcon size={15} />} {props.assetId ? 'Change' : 'Choose'}
        </button>
        {props.assetId && (
          <button className="btn sm ghost" onClick={() => props.onChange(null)}>
            <X size={15} /> Remove
          </button>
        )}
      </div>
      {props.assetId && props.audio && <audio controls src={assetUrl(props.assetId)} style={{ width: '100%', marginTop: 6 }} />}
      {open && <AssetPicker kinds={props.kinds} onPick={(a) => props.onChange(a.id)} onClose={() => setOpen(false)} />}
    </div>
  );
}

function OptionsEditor(props: { options: ChoiceOption[]; correct: string[]; multiple: boolean; onChange: (options: ChoiceOption[], correct: string[]) => void }) {
  const [pickFor, setPickFor] = useState<string | null>(null);
  const update = (id: string, patch: Partial<ChoiceOption>) => props.onChange(props.options.map((o) => (o.id === id ? Object.assign({}, o, patch) : o)), props.correct);
  const toggle = (id: string) => {
    if (props.multiple) props.onChange(props.options, props.correct.indexOf(id) >= 0 ? props.correct.filter((c) => c !== id) : props.correct.concat([id]));
    else props.onChange(props.options, [id]);
  };
  return (
    <div>
      <div className="section-label">Answer options — mark the correct {props.multiple ? 'answers' : 'answer'}</div>
      {props.options.map((o, i) => (
        <div key={o.id} className={'option-row' + (props.correct.indexOf(o.id) >= 0 ? ' correct' : '')} style={{ cursor: 'default' }}>
          <input
            type={props.multiple ? 'checkbox' : 'radio'}
            checked={props.correct.indexOf(o.id) >= 0}
            onChange={() => toggle(o.id)}
            title="Correct answer"
            style={{ width: 18, height: 18, accentColor: '#16a34a' }}
          />
          <strong style={{ width: 18 }}>{LETTERS[i]}.</strong>
          <input className="input" value={o.text} placeholder="Option text" onChange={(e) => update(o.id, { text: e.target.value })} />
          {o.imageAssetId && <img src={assetUrl(o.imageAssetId)} alt="" style={{ height: 34, borderRadius: 4 }} />}
          <button className="icon-btn" title="Option image" onClick={() => setPickFor(o.id)}>
            <ImageIcon size={16} />
          </button>
          {o.imageAssetId && (
            <button className="icon-btn" title="Remove image" onClick={() => update(o.id, { imageAssetId: null })}>
              <X size={16} />
            </button>
          )}
          <button
            className="icon-btn danger"
            title="Delete option"
            disabled={props.options.length <= 2}
            onClick={() => props.onChange(props.options.filter((x) => x.id !== o.id), props.correct.filter((c) => c !== o.id))}
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      <button
        className="btn sm"
        disabled={props.options.length >= 20}
        onClick={() => props.onChange(props.options.concat([{ id: newId(), text: 'Option ' + LETTERS[props.options.length], imageAssetId: null }]), props.correct)}
      >
        <Plus size={15} /> Add option
      </button>
      {pickFor && <AssetPicker kinds={['image', 'animation']} onPick={(a) => update(pickFor, { imageAssetId: a.id })} onClose={() => setPickFor(null)} />}
    </div>
  );
}

function SingleChoiceEditor({ spec, onChange }: SpecProps<SingleChoiceSpec>) {
  return (
    <div className="col">
      <OptionsEditor
        options={spec.options}
        correct={spec.correctOptionId ? [spec.correctOptionId] : []}
        multiple={false}
        onChange={(options, correct) => onChange(Object.assign({}, spec, { options, correctOptionId: correct[0] || null }))}
      />
      <label className="check">
        <input type="checkbox" checked={spec.shuffle} onChange={(e) => onChange(Object.assign({}, spec, { shuffle: e.target.checked }))} /> Shuffle options for students
      </label>
    </div>
  );
}

function MultipleChoiceEditor({ spec, onChange }: SpecProps<MultipleChoiceSpec>) {
  return (
    <div className="col">
      <OptionsEditor options={spec.options} correct={spec.correctOptionIds} multiple onChange={(options, correctOptionIds) => onChange(Object.assign({}, spec, { options, correctOptionIds }))} />
      <label className="check">
        <input type="checkbox" checked={spec.shuffle} onChange={(e) => onChange(Object.assign({}, spec, { shuffle: e.target.checked }))} /> Shuffle options for students
      </label>
    </div>
  );
}

function FillBlankEditor({ spec, onChange }: SpecProps<FillBlankSpec>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const ids = blankIdsInTemplate(spec.template);
  const sync = (template: string) => {
    const nextIds = blankIdsInTemplate(template);
    const blanks = nextIds.map((id) => spec.blanks.find((b) => b.id === id) || { id, acceptedAnswers: [], caseSensitive: false });
    onChange({ type: 'fill_blank', template, blanks });
  };
  const insertBlank = () => {
    let n = 1;
    while (ids.indexOf(String(n)) >= 0) n += 1;
    const el = ref.current;
    const pos = el ? el.selectionStart : spec.template.length;
    sync(spec.template.slice(0, pos) + '[[' + n + ']]' + spec.template.slice(pos));
  };
  return (
    <div className="col">
      <div className="field">
        <label>Sentence with blanks — write each blank as [[1]], [[2]], ...</label>
        <textarea ref={ref} className="textarea" rows={3} value={spec.template} onChange={(e) => sync(e.target.value)} />
      </div>
      <div>
        <button className="btn sm" onClick={insertBlank}>
          <Plus size={15} /> Insert blank at cursor
        </button>
      </div>
      {spec.blanks.map((b) => (
        <div key={b.id} className="card" style={{ padding: 12 }}>
          <div className="row mb" style={{ marginBottom: 8 }}>
            <strong>Blank [[{b.id}]]</strong>
            <span className="grow" />
            <label className="check">
              <input
                type="checkbox"
                checked={b.caseSensitive}
                onChange={(e) => onChange(Object.assign({}, spec, { blanks: spec.blanks.map((x) => (x.id === b.id ? Object.assign({}, x, { caseSensitive: e.target.checked }) : x)) }))}
              />
              Case sensitive
            </label>
          </div>
          <TagInput
            tags={b.acceptedAnswers}
            placeholder="Accepted answer (Enter to add; add several for alternatives)"
            onChange={(acceptedAnswers) => onChange(Object.assign({}, spec, { blanks: spec.blanks.map((x) => (x.id === b.id ? Object.assign({}, x, { acceptedAnswers }) : x)) }))}
          />
        </div>
      ))}
    </div>
  );
}

function MatchingEditor({ spec, onChange }: SpecProps<MatchingSpec>) {
  const set = (id: string, side: 'left' | 'right', value: string) =>
    onChange(Object.assign({}, spec, { pairs: spec.pairs.map((p) => (p.id === id ? Object.assign({}, p, { [side]: value }) : p)) }));
  return (
    <div className="col">
      <div className="section-label">Pairs — left item matches the right item on the same row</div>
      {spec.pairs.map((p) => (
        <div key={p.id} className="row">
          <input className="input" value={p.left} placeholder="Left item" onChange={(e) => set(p.id, 'left', e.target.value)} />
          <span className="muted">↔</span>
          <input className="input" value={p.right} placeholder="Matching right item" onChange={(e) => set(p.id, 'right', e.target.value)} />
          <button className="icon-btn danger" disabled={spec.pairs.length <= 2} onClick={() => onChange(Object.assign({}, spec, { pairs: spec.pairs.filter((x) => x.id !== p.id) }))}>
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      <div>
        <button className="btn sm" onClick={() => onChange(Object.assign({}, spec, { pairs: spec.pairs.concat([{ id: newId(), left: '', right: '' }]) }))}>
          <Plus size={15} /> Add pair
        </button>
      </div>
      <div className="field">
        <label>Distractors (extra right-hand items that match nothing)</label>
        <TagInput tags={spec.distractors} placeholder="Add distractor and press Enter" onChange={(distractors) => onChange(Object.assign({}, spec, { distractors }))} />
      </div>
    </div>
  );
}

function FigureEditor({ spec, onChange }: SpecProps<FigureSelectionSpec>) {
  const wrap = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const rel = (e: React.MouseEvent) => {
    const r = (wrap.current as HTMLDivElement).getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const updateRegion = (id: string, patch: Partial<FigureRegion>) => onChange(Object.assign({}, spec, { regions: spec.regions.map((r) => (r.id === id ? Object.assign({}, r, patch) : r)) }));
  return (
    <div className="col">
      <AssetField label="Figure image" assetId={spec.imageAssetId} kinds={['image']} onChange={(imageAssetId) => onChange(Object.assign({}, spec, { imageAssetId }))} />
      {spec.imageAssetId && (
        <>
          <div className="muted small">Drag on the figure to draw a selectable region. Mark the regions students must select as correct.</div>
          <div
            className="figure-wrap"
            ref={wrap}
            onMouseDown={(e) => {
              const p = rel(e);
              setDraft({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
            }}
            onMouseMove={(e) => {
              if (!draft) return;
              const p = rel(e);
              setDraft(Object.assign({}, draft, { x1: p.x, y1: p.y }));
            }}
            onMouseUp={() => {
              if (draft) {
                const x = Math.min(draft.x0, draft.x1);
                const y = Math.min(draft.y0, draft.y1);
                const width = Math.abs(draft.x1 - draft.x0);
                const height = Math.abs(draft.y1 - draft.y0);
                if (width > 0.02 && height > 0.02)
                  onChange(Object.assign({}, spec, { regions: spec.regions.concat([{ id: newId(), label: 'Region ' + (spec.regions.length + 1), x, y, width, height, correct: spec.regions.length === 0 }]) }));
              }
              setDraft(null);
            }}
          >
            <img src={assetUrl(spec.imageAssetId)} alt="Figure" draggable={false} style={{ maxHeight: 360 }} />
            {spec.regions.map((r) => (
              <div key={r.id} className={'region' + (r.correct ? ' correct' : '')} style={{ left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.width * 100 + '%', height: r.height * 100 + '%' }}>
                <span className="region-label" style={{ background: r.correct ? '#16a34a' : undefined }}>
                  {r.label}
                </span>
              </div>
            ))}
            {draft && (
              <div
                className="region drawing"
                style={{
                  left: Math.min(draft.x0, draft.x1) * 100 + '%',
                  top: Math.min(draft.y0, draft.y1) * 100 + '%',
                  width: Math.abs(draft.x1 - draft.x0) * 100 + '%',
                  height: Math.abs(draft.y1 - draft.y0) * 100 + '%'
                }}
              />
            )}
          </div>
          {spec.regions.map((r) => (
            <div key={r.id} className="row">
              <input className="input" value={r.label} onChange={(e) => updateRegion(r.id, { label: e.target.value })} />
              <label className="check" style={{ whiteSpace: 'nowrap' }}>
                <input type="checkbox" checked={r.correct} onChange={(e) => updateRegion(r.id, { correct: e.target.checked })} /> Correct
              </label>
              <button className="icon-btn danger" onClick={() => onChange(Object.assign({}, spec, { regions: spec.regions.filter((x) => x.id !== r.id) }))}>
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function AudioEditor({ spec, onChange }: SpecProps<AudioListeningSpec>) {
  return (
    <div className="col">
      <AssetField label="Audio clip" audio assetId={spec.audioAssetId} kinds={['audio']} onChange={(audioAssetId) => onChange(Object.assign({}, spec, { audioAssetId }))} />
      <div className="grid cols-2">
        <div className="field">
          <label>Maximum plays (0 = unlimited)</label>
          <input className="input" type="number" min={0} max={100} value={spec.maxPlays} onChange={(e) => onChange(Object.assign({}, spec, { maxPlays: Math.max(0, Number(e.target.value) || 0) }))} />
        </div>
        <div className="field">
          <label>Answer format</label>
          <select
            className="select"
            value={spec.answerMode}
            onChange={(e) => {
              const answerMode = e.target.value as AudioListeningSpec['answerMode'];
              onChange(Object.assign({}, spec, { answerMode, correctOptionIds: answerMode === 'single_choice' ? spec.correctOptionIds.slice(0, 1) : spec.correctOptionIds }));
            }}
          >
            <option value="single_choice">Single choice</option>
            <option value="multiple_choice">Multiple choice</option>
            <option value="text">Typed answer</option>
          </select>
        </div>
      </div>
      {spec.answerMode === 'text' ? (
        <div className="col">
          <div className="field">
            <label>Accepted answers</label>
            <TagInput tags={spec.acceptedAnswers} onChange={(acceptedAnswers) => onChange(Object.assign({}, spec, { acceptedAnswers }))} placeholder="Accepted answer (Enter to add)" />
          </div>
          <label className="check">
            <input type="checkbox" checked={spec.caseSensitive} onChange={(e) => onChange(Object.assign({}, spec, { caseSensitive: e.target.checked }))} /> Case sensitive
          </label>
        </div>
      ) : (
        <OptionsEditor
          options={spec.options}
          correct={spec.correctOptionIds}
          multiple={spec.answerMode === 'multiple_choice'}
          onChange={(options, correctOptionIds) => onChange(Object.assign({}, spec, { options, correctOptionIds }))}
        />
      )}
    </div>
  );
}

function JigsawEditor({ spec, onChange }: SpecProps<JigsawSpec>) {
  return (
    <div className="col">
      <AssetField label="Puzzle image" assetId={spec.imageAssetId} kinds={['image']} onChange={(imageAssetId) => onChange(Object.assign({}, spec, { imageAssetId }))} />
      <div className="grid cols-3">
        <div className="field">
          <label>Rows</label>
          <input className="input" type="number" min={2} max={10} value={spec.rows} onChange={(e) => onChange(Object.assign({}, spec, { rows: Math.min(10, Math.max(2, Number(e.target.value) || 2)) }))} />
        </div>
        <div className="field">
          <label>Columns</label>
          <input className="input" type="number" min={2} max={10} value={spec.cols} onChange={(e) => onChange(Object.assign({}, spec, { cols: Math.min(10, Math.max(2, Number(e.target.value) || 2)) }))} />
        </div>
        <div className="field">
          <label>Time limit (seconds, 0 = none)</label>
          <input className="input" type="number" min={0} value={spec.timeLimitSeconds} onChange={(e) => onChange(Object.assign({}, spec, { timeLimitSeconds: Math.max(0, Number(e.target.value) || 0) }))} />
        </div>
      </div>
      {spec.imageAssetId && (
        <div style={{ position: 'relative', display: 'inline-block', maxWidth: 420 }}>
          <img src={assetUrl(spec.imageAssetId)} alt="Puzzle" style={{ width: '100%', display: 'block', borderRadius: 8 }} />
          <div style={{ position: 'absolute', inset: 0, display: 'grid', gridTemplateColumns: 'repeat(' + spec.cols + ', 1fr)', gridTemplateRows: 'repeat(' + spec.rows + ', 1fr)' }}>
            {Array.from({ length: spec.rows * spec.cols }).map((_, i) => (
              <div key={i} style={{ border: '1px dashed rgba(255,255,255,0.9)' }} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function QuestionSpecEditor(props: { spec: QuestionSpec; onChange: (spec: QuestionSpec) => void }) {
  const { spec, onChange } = props;
  switch (spec.type) {
    case 'single_choice':
      return <SingleChoiceEditor spec={spec} onChange={onChange} />;
    case 'multiple_choice':
      return <MultipleChoiceEditor spec={spec} onChange={onChange} />;
    case 'fill_blank':
      return <FillBlankEditor spec={spec} onChange={onChange} />;
    case 'matching':
      return <MatchingEditor spec={spec} onChange={onChange} />;
    case 'figure_selection':
      return <FigureEditor spec={spec} onChange={onChange} />;
    case 'audio_listening':
      return <AudioEditor spec={spec} onChange={onChange} />;
    case 'jigsaw':
      return <JigsawEditor spec={spec} onChange={onChange} />;
  }
}
