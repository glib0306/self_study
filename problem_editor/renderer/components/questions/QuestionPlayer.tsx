/**
 * Renders a question the way a student answers it, collecting a
 * QuestionResponse. Used for previews in the editor; the Learning Browser
 * implements the same interactions.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Headphones, RotateCcw, XCircle } from 'lucide-react';
import { assetUrl, Question, RichDoc } from '../../../shared/domain';
import { QuestionResponse, scoreQuestion } from '../../../shared/scoring';
import { RichEditor } from '../editor/RichEditor';

const LETTERS = 'ABCDEFGHIJKLMNOPQRST';

/** Deterministic shuffle so a preview does not reorder on every render. */
function seededShuffle<T>(items: T[], seed: string): T[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    const j = Math.abs(h) % (i + 1);
    const t = out[i];
    out[i] = out[j];
    out[j] = t;
  }
  return out;
}

export function emptyResponse(q: Question): QuestionResponse {
  switch (q.spec.type) {
    case 'single_choice':
      return { type: 'single_choice', optionId: null };
    case 'multiple_choice':
      return { type: 'multiple_choice', optionIds: [] };
    case 'fill_blank':
      return { type: 'fill_blank', answers: {} };
    case 'matching':
      return { type: 'matching', matches: {} };
    case 'figure_selection':
      return { type: 'figure_selection', regionIds: [] };
    case 'audio_listening':
      return { type: 'audio_listening', optionIds: [], text: '' };
    case 'jigsaw': {
      const n = q.spec.rows * q.spec.cols;
      const order = seededShuffle(Array.from({ length: n }, (_, i) => i), q.id);
      if (order.every((v, i) => v === i) && n > 1) order.reverse();
      return { type: 'jigsaw', placement: order };
    }
  }
}

function docHasContent(doc: RichDoc): boolean {
  return JSON.stringify(doc).indexOf('"text"') >= 0 || JSON.stringify(doc).indexOf('"image"') >= 0 || JSON.stringify(doc).indexOf('"math') >= 0;
}

function AudioPlayer(props: { assetId: string; maxPlays: number }) {
  const [plays, setPlays] = useState(0);
  const ref = useRef<HTMLAudioElement>(null);
  const left = props.maxPlays > 0 ? props.maxPlays - plays : null;
  return (
    <div className="row mb">
      <Headphones size={22} color="#8b5cf6" />
      <audio
        ref={ref}
        controls
        src={assetUrl(props.assetId)}
        onPlay={(e) => {
          if (left !== null && left <= 0) {
            (e.target as HTMLAudioElement).pause();
            return;
          }
          if ((e.target as HTMLAudioElement).currentTime < 0.2) setPlays((p) => p + 1);
        }}
        style={{ flex: 1 }}
      />
      {left !== null && <span className="badge purple">{Math.max(0, left)} plays left</span>}
    </div>
  );
}

function Jigsaw(props: { q: Question; placement: number[]; onChange: (p: number[]) => void; reveal: boolean }) {
  const spec = props.q.spec as Extract<Question['spec'], { type: 'jigsaw' }>;
  const [selected, setSelected] = useState<number | null>(null);
  const [ratio, setRatio] = useState(0.66);
  const width = 420;
  const height = Math.round(width * ratio);
  const pw = width / spec.cols;
  const ph = height / spec.rows;
  useEffect(() => {
    if (!spec.imageAssetId) return;
    const img = new window.Image();
    img.onload = () => setRatio(img.naturalHeight / Math.max(1, img.naturalWidth));
    img.src = assetUrl(spec.imageAssetId);
  }, [spec.imageAssetId]);
  if (!spec.imageAssetId) return <div className="alert warn">No puzzle image selected.</div>;
  const click = (slot: number) => {
    if (selected === null) setSelected(slot);
    else {
      const next = props.placement.slice();
      const t = next[slot];
      next[slot] = next[selected];
      next[selected] = t;
      props.onChange(next);
      setSelected(null);
    }
  };
  return (
    <div>
      <div className="muted small mb">Click two pieces to swap them until the picture is complete.</div>
      <div className="jigsaw-board" style={{ gridTemplateColumns: 'repeat(' + spec.cols + ', ' + pw + 'px)' }}>
        {props.placement.map((piece, slot) => (
          <div
            key={slot}
            className={'jigsaw-piece' + (selected === slot ? ' selected' : '') + (props.reveal && piece === slot ? ' placed' : '')}
            onClick={() => click(slot)}
            style={{
              width: pw,
              height: ph,
              backgroundImage: 'url("' + assetUrl(spec.imageAssetId as string) + '")',
              backgroundSize: width + 'px ' + height + 'px',
              backgroundPosition: -(piece % spec.cols) * pw + 'px ' + -Math.floor(piece / spec.cols) * ph + 'px'
            }}
          />
        ))}
      </div>
    </div>
  );
}

export function QuestionPlayer(props: { question: Question; response: QuestionResponse; onResponse: (r: QuestionResponse) => void; reveal?: boolean; showStem?: boolean }) {
  const q = props.question;
  const r = props.response;
  const reveal = !!props.reveal;
  const set = (next: QuestionResponse) => !reveal && props.onResponse(next);
  const spec = q.spec;
  const choiceOptions = useMemo(() => {
    if (spec.type === 'single_choice' || spec.type === 'multiple_choice') return spec.shuffle ? seededShuffle(spec.options, q.id) : spec.options;
    if (spec.type === 'audio_listening') return spec.options;
    return [];
  }, [q.id, spec]);

  const choiceList = (correct: string[], selected: string[], multiple: boolean, onToggle: (id: string) => void) =>
    choiceOptions.map((o, i) => {
      const isSel = selected.indexOf(o.id) >= 0;
      const isCorrect = correct.indexOf(o.id) >= 0;
      const cls = reveal ? (isCorrect ? ' correct' : isSel ? ' wrong' : '') : isSel ? ' selected' : '';
      return (
        <div key={o.id} className={'option-row' + cls} onClick={() => !reveal && onToggle(o.id)}>
          <input type={multiple ? 'checkbox' : 'radio'} readOnly checked={isSel} style={{ accentColor: '#2563eb', width: 17, height: 17 }} />
          <strong>{LETTERS[i]}.</strong>
          <span className="grow">{o.text}</span>
          {o.imageAssetId && <img src={assetUrl(o.imageAssetId)} alt="" style={{ maxHeight: 60, borderRadius: 6 }} />}
        </div>
      );
    });

  let body: React.ReactNode = null;
  if (spec.type === 'single_choice' && r.type === 'single_choice') {
    body = choiceList(spec.correctOptionId ? [spec.correctOptionId] : [], r.optionId ? [r.optionId] : [], false, (id) => set({ type: 'single_choice', optionId: id }));
  } else if (spec.type === 'multiple_choice' && r.type === 'multiple_choice') {
    body = choiceList(spec.correctOptionIds, r.optionIds, true, (id) =>
      set({ type: 'multiple_choice', optionIds: r.optionIds.indexOf(id) >= 0 ? r.optionIds.filter((x) => x !== id) : r.optionIds.concat([id]) })
    );
  } else if (spec.type === 'fill_blank' && r.type === 'fill_blank') {
    const parts = spec.template.split(/(\[\[[A-Za-z0-9_-]{1,32}\]\])/g);
    body = (
      <div style={{ fontSize: 16, lineHeight: 2.4 }}>
        {parts.map((part, i) => {
          const m = /^\[\[([A-Za-z0-9_-]{1,32})\]\]$/.exec(part);
          if (!m) return <span key={i}>{part}</span>;
          const blank = spec.blanks.find((b) => b.id === m[1]);
          return (
            <span key={i}>
              <input
                className="input"
                style={{ display: 'inline-block', width: 150, margin: '0 4px' }}
                value={r.answers[m[1]] || ''}
                readOnly={reveal}
                onChange={(e) => set({ type: 'fill_blank', answers: Object.assign({}, r.answers, { [m[1]]: e.target.value }) })}
              />
              {reveal && blank && <span className="badge green">{blank.acceptedAnswers.join(' / ')}</span>}
            </span>
          );
        })}
      </div>
    );
  } else if (spec.type === 'matching' && r.type === 'matching') {
    const rights = seededShuffle(spec.pairs.map((p) => ({ key: p.id, text: p.right })).concat(spec.distractors.map((d, i) => ({ key: 'distractor:' + i, text: d }))), q.id);
    body = (
      <div className="match-grid">
        {spec.pairs.map((p) => {
          const chosen = r.matches[p.id] || '';
          const cls = reveal ? (chosen === p.id ? 'option-row correct' : 'option-row wrong') : 'option-row';
          return (
            <React.Fragment key={p.id}>
              <div className={cls} style={{ marginBottom: 0, cursor: 'default' }}>
                {p.left}
              </div>
              <select className="select" value={chosen} disabled={reveal} onChange={(e) => set({ type: 'matching', matches: Object.assign({}, r.matches, { [p.id]: e.target.value }) })}>
                <option value="">Choose a match...</option>
                {rights.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.text}
                  </option>
                ))}
              </select>
            </React.Fragment>
          );
        })}
      </div>
    );
  } else if (spec.type === 'figure_selection' && r.type === 'figure_selection') {
    body = spec.imageAssetId ? (
      <div>
        <div className="muted small mb">Click the region(s) of the figure that answer the question.</div>
        <div className="figure-wrap">
          <img src={assetUrl(spec.imageAssetId)} alt="Figure" draggable={false} style={{ maxHeight: 380 }} />
          {spec.regions.map((g) => {
            const chosen = r.regionIds.indexOf(g.id) >= 0;
            return (
              <div
                key={g.id}
                className={'region' + (chosen ? ' chosen' : '') + (reveal && g.correct ? ' correct' : '')}
                style={{ left: g.x * 100 + '%', top: g.y * 100 + '%', width: g.width * 100 + '%', height: g.height * 100 + '%', borderStyle: chosen || reveal ? 'solid' : 'dashed', opacity: chosen || reveal ? 1 : 0.55 }}
                onClick={() => set({ type: 'figure_selection', regionIds: chosen ? r.regionIds.filter((x) => x !== g.id) : r.regionIds.concat([g.id]) })}
              />
            );
          })}
        </div>
      </div>
    ) : (
      <div className="alert warn">No figure selected.</div>
    );
  } else if (spec.type === 'audio_listening' && r.type === 'audio_listening') {
    body = (
      <div>
        {spec.audioAssetId ? <AudioPlayer assetId={spec.audioAssetId} maxPlays={spec.maxPlays} /> : <div className="alert warn mb">No audio selected.</div>}
        {spec.answerMode === 'text' ? (
          <div>
            <input className="input" placeholder="Type your answer" value={r.text} readOnly={reveal} onChange={(e) => set({ type: 'audio_listening', optionIds: [], text: e.target.value })} />
            {reveal && <div className="mt badge green">{spec.acceptedAnswers.join(' / ')}</div>}
          </div>
        ) : (
          choiceList(spec.correctOptionIds, r.optionIds, spec.answerMode === 'multiple_choice', (id) =>
            set({
              type: 'audio_listening',
              text: '',
              optionIds: spec.answerMode === 'single_choice' ? [id] : r.optionIds.indexOf(id) >= 0 ? r.optionIds.filter((x) => x !== id) : r.optionIds.concat([id])
            })
          )
        )}
      </div>
    );
  } else if (spec.type === 'jigsaw' && r.type === 'jigsaw') {
    body = <Jigsaw q={q} placement={r.placement} reveal={reveal} onChange={(placement) => set({ type: 'jigsaw', placement })} />;
  }

  return (
    <div>
      {props.showStem !== false && (
        <>
          {q.description && <div className="question-stem">{q.description}</div>}
          {docHasContent(q.content) && (
            <div className="mb">
              <RichEditor value={q.content} onChange={() => undefined} editable={false} docKey={q.id + q.updatedAt} />
            </div>
          )}
        </>
      )}
      {body}
    </div>
  );
}

/** Preview with "Check answer" scoring through the shared engine. */
export function QuestionPreview(props: { question: Question }) {
  const [response, setResponse] = useState<QuestionResponse>(() => emptyResponse(props.question));
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    setResponse(emptyResponse(props.question));
    setChecked(false);
  }, [props.question.id, props.question.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const result = checked ? scoreQuestion(props.question, response) : null;
  return (
    <div>
      <QuestionPlayer question={props.question} response={response} onResponse={setResponse} reveal={checked} />
      <div className="row mt">
        {!checked ? (
          <button className="btn primary" onClick={() => setChecked(true)}>
            <CheckCircle2 size={16} /> Check answer
          </button>
        ) : (
          <>
            <div className="result-banner" style={{ background: result && result.correct ? 'var(--green-100)' : 'var(--red-100)', color: result && result.correct ? '#166534' : '#991b1b' }}>
              {result && result.correct ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
              {result && result.correct ? 'Correct' : 'Not fully correct'} — {result ? result.earned : 0} / {props.question.weight} points
            </div>
            <button
              className="btn"
              onClick={() => {
                setChecked(false);
                setResponse(emptyResponse(props.question));
              }}
            >
              <RotateCcw size={16} /> Try again
            </button>
          </>
        )}
      </div>
    </div>
  );
}
