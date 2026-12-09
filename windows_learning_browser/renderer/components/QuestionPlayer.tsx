/**
 * Answering interface for all seven question types (SRS 4.1). While a
 * question is being answered the page only has the StudentQuestion, which
 * contains no answer key; after checking or submitting, the main process sends
 * the full Question and the player shows what was right or wrong.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Headphones } from 'lucide-react';
import { StudentQuestion } from '../../shared/browser';
import { assetUrl, ChoiceOption, Question } from '../../shared/domain';
import { initialJigsaw, matchingItems, seededShuffle } from '../../shared/shuffle';
import { Translate } from '../lib/app';
import { docHasContent, DocView } from './DocView';

const LETTERS = 'ABCDEFGHIJKLMNOPQRST';

export type PlayerResponse = Record<string, unknown> & { type: string };

export function emptyResponse(q: StudentQuestion): PlayerResponse {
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
    case 'jigsaw':
      return { type: 'jigsaw', placement: initialJigsaw(q.id, q.spec.rows * q.spec.cols), moved: false };
  }
}

export function isAnswered(r: PlayerResponse | undefined): boolean {
  if (!r) return false;
  switch (r.type) {
    case 'single_choice':
      return !!r.optionId;
    case 'multiple_choice':
    case 'figure_selection':
      return ((r.optionIds || r.regionIds) as string[]).length > 0;
    case 'fill_blank':
      return Object.keys(r.answers as object).some((k) => String((r.answers as Record<string, string>)[k] || '').trim() !== '');
    case 'matching':
      return Object.keys(r.matches as object).length > 0;
    case 'audio_listening':
      return (r.optionIds as string[]).length > 0 || String(r.text || '').trim() !== '';
    case 'jigsaw':
      return r.moved === true;
    default:
      return false;
  }
}

function AudioPlayer(props: { assetId: string; maxPlays: number; t: Translate }) {
  const [plays, setPlays] = useState(0);
  const left = props.maxPlays > 0 ? props.maxPlays - plays : null;
  return (
    <div className="row mb">
      <Headphones size={22} color="#8b5cf6" />
      <audio
        controls
        controlsList="nodownload"
        src={assetUrl(props.assetId)}
        onPlay={(e) => {
          const el = e.target as HTMLAudioElement;
          if (left !== null && left <= 0) {
            el.pause();
            return;
          }
          if (el.currentTime < 0.2) setPlays((p) => p + 1);
        }}
        style={{ flex: 1 }}
      />
      {left !== null && <span className="badge purple">{props.t('{n} plays left', { n: Math.max(0, left) })}</span>}
    </div>
  );
}

function Jigsaw(props: { q: StudentQuestion; placement: number[]; onChange: (p: number[]) => void; reveal: boolean; t: Translate }) {
  const spec = props.q.spec as Extract<StudentQuestion['spec'], { type: 'jigsaw' }>;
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
  if (!spec.imageAssetId) return <div className="alert warn">{props.t('This puzzle has no picture.')}</div>;
  const click = (slot: number) => {
    if (props.reveal) return;
    if (selected === null) setSelected(slot);
    else {
      const next = props.placement.slice();
      const tmp = next[slot];
      next[slot] = next[selected];
      next[selected] = tmp;
      props.onChange(next);
      setSelected(null);
    }
  };
  return (
    <div>
      <div className="muted small mb">{props.t('Click two pieces to swap them until the picture is complete.')}</div>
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

export function QuestionPlayer(props: {
  question: StudentQuestion;
  /** The full question with answers; given only for review. */
  full?: Question | null;
  response: PlayerResponse;
  onResponse: (r: PlayerResponse) => void;
  t: Translate;
  showStem?: boolean;
  fontScale?: number;
}) {
  const q = props.question;
  const full = props.full || null;
  const reveal = !!full;
  const r = props.response;
  const t = props.t;
  const set = (next: PlayerResponse) => !reveal && props.onResponse(next);
  const spec = q.spec;
  const fullSpec = full ? full.spec : null;

  const choiceOptions = useMemo(() => {
    if (spec.type === 'single_choice' || spec.type === 'multiple_choice') return spec.shuffle ? seededShuffle(spec.options, q.id) : spec.options;
    if (spec.type === 'audio_listening') return spec.options;
    return [] as ChoiceOption[];
  }, [q.id, spec]);

  const correctChoiceIds: string[] = !fullSpec
    ? []
    : fullSpec.type === 'single_choice'
    ? fullSpec.correctOptionId
      ? [fullSpec.correctOptionId]
      : []
    : fullSpec.type === 'multiple_choice' || fullSpec.type === 'audio_listening'
    ? fullSpec.correctOptionIds
    : [];

  const choiceList = (selected: string[], multiple: boolean, onToggle: (id: string) => void) =>
    choiceOptions.map((o, i) => {
      const isSel = selected.indexOf(o.id) >= 0;
      const isCorrect = correctChoiceIds.indexOf(o.id) >= 0;
      const cls = reveal ? (isCorrect ? ' correct' : isSel ? ' wrong' : '') : isSel ? ' selected' : '';
      return (
        <div key={o.id} className={'option-row' + cls} onClick={() => !reveal && onToggle(o.id)} data-option={LETTERS[i]}>
          <span className={'option-letter' + (isSel ? ' on' : '')}>{LETTERS[i]}</span>
          <span className="grow">{o.text}</span>
          {o.imageAssetId && <img src={assetUrl(o.imageAssetId)} alt="" style={{ maxHeight: 70, borderRadius: 6 }} />}
          <input type={multiple ? 'checkbox' : 'radio'} readOnly checked={isSel} tabIndex={-1} style={{ accentColor: '#2563eb', width: 17, height: 17 }} />
        </div>
      );
    });

  let body: React.ReactNode = null;
  if (spec.type === 'single_choice') {
    body = choiceList(r.optionId ? [String(r.optionId)] : [], false, (id) => set({ type: 'single_choice', optionId: id }));
  } else if (spec.type === 'multiple_choice') {
    const ids = (r.optionIds as string[]) || [];
    body = (
      <>
        <div className="muted small mb">{t('Select all correct answers.')}</div>
        {choiceList(ids, true, (id) => set({ type: 'multiple_choice', optionIds: ids.indexOf(id) >= 0 ? ids.filter((x) => x !== id) : ids.concat([id]) }))}
      </>
    );
  } else if (spec.type === 'fill_blank') {
    const answers = (r.answers as Record<string, string>) || {};
    const parts = spec.template.split(/(\[\[[A-Za-z0-9_-]{1,32}\]\])/g);
    body = (
      <div style={{ fontSize: 16, lineHeight: 2.4 }}>
        {parts.map((part, i) => {
          const m = /^\[\[([A-Za-z0-9_-]{1,32})\]\]$/.exec(part);
          if (!m) return <span key={i}>{part}</span>;
          const blank = fullSpec && fullSpec.type === 'fill_blank' ? fullSpec.blanks.find((b) => b.id === m[1]) : null;
          return (
            <span key={i}>
              <input
                className="input blank-input"
                value={answers[m[1]] || ''}
                readOnly={reveal}
                data-blank={m[1]}
                onChange={(e) => set({ type: 'fill_blank', answers: Object.assign({}, answers, { [m[1]]: e.target.value }) })}
              />
              {blank && <span className="badge green">{blank.acceptedAnswers.join(' / ')}</span>}
            </span>
          );
        })}
      </div>
    );
  } else if (spec.type === 'matching') {
    const matches = (r.matches as Record<string, string>) || {};
    const options = full ? matchingItems(full).map((x) => x.text) : q.matchOptions || [];
    const correctIdx: Record<string, string> = {};
    if (full) matchingItems(full).forEach((x, i) => (correctIdx[x.key] = 'opt:' + i));
    body = (
      <div className="match-grid">
        {spec.pairs.map((p) => {
          const chosen = matches[p.id] || '';
          const ok = reveal && chosen === correctIdx[p.id];
          const right = full && full.spec.type === 'matching' ? (full.spec.pairs.find((x) => x.id === p.id) || { right: '' }).right : '';
          return (
            <React.Fragment key={p.id}>
              <div className={'option-row' + (reveal ? (ok ? ' correct' : ' wrong') : '')} style={{ marginBottom: 0, cursor: 'default' }}>
                {p.left}
              </div>
              <div>
                <select className="select" value={chosen} disabled={reveal} onChange={(e) => set({ type: 'matching', matches: Object.assign({}, matches, { [p.id]: e.target.value }) })}>
                  <option value="">{t('Choose a match...')}</option>
                  {options.map((text, i) => (
                    <option key={i} value={'opt:' + i}>
                      {text}
                    </option>
                  ))}
                </select>
                {reveal && !ok && <div className="small" style={{ color: 'var(--green-600)', marginTop: 4 }}>✓ {right}</div>}
              </div>
            </React.Fragment>
          );
        })}
      </div>
    );
  } else if (spec.type === 'figure_selection') {
    const ids = (r.regionIds as string[]) || [];
    const regions = fullSpec && fullSpec.type === 'figure_selection' ? fullSpec.regions : spec.regions;
    body = spec.imageAssetId ? (
      <div>
        <div className="muted small mb">{t('Click the region(s) of the figure that answer the question.')}</div>
        <div className="figure-wrap">
          <img src={assetUrl(spec.imageAssetId)} alt="" draggable={false} style={{ maxHeight: 380 }} />
          {regions.map((g) => {
            const chosen = ids.indexOf(g.id) >= 0;
            return (
              <div
                key={g.id}
                className={'region' + (chosen ? ' chosen' : '') + (reveal && g.correct ? ' correct' : '')}
                style={{ left: g.x * 100 + '%', top: g.y * 100 + '%', width: g.width * 100 + '%', height: g.height * 100 + '%', borderStyle: chosen || reveal ? 'solid' : 'dashed', opacity: chosen || reveal ? 1 : 0.55 }}
                onClick={() => set({ type: 'figure_selection', regionIds: chosen ? ids.filter((x) => x !== g.id) : ids.concat([g.id]) })}
              />
            );
          })}
        </div>
      </div>
    ) : (
      <div className="alert warn">{t('This question has no figure.')}</div>
    );
  } else if (spec.type === 'audio_listening') {
    const ids = (r.optionIds as string[]) || [];
    body = (
      <div>
        {spec.audioAssetId ? <AudioPlayer assetId={spec.audioAssetId} maxPlays={spec.maxPlays} t={t} /> : <div className="alert warn mb">{t('This question has no audio.')}</div>}
        {spec.answerMode === 'text' ? (
          <div>
            <input className="input" placeholder={t('Type your answer')} value={String(r.text || '')} readOnly={reveal} onChange={(e) => set({ type: 'audio_listening', optionIds: [], text: e.target.value })} />
            {fullSpec && fullSpec.type === 'audio_listening' && <div className="mt badge green">{fullSpec.acceptedAnswers.join(' / ')}</div>}
          </div>
        ) : (
          choiceList(ids, spec.answerMode === 'multiple_choice', (id) =>
            set({
              type: 'audio_listening',
              text: '',
              optionIds: spec.answerMode === 'single_choice' ? [id] : ids.indexOf(id) >= 0 ? ids.filter((x) => x !== id) : ids.concat([id])
            })
          )
        )}
      </div>
    );
  } else if (spec.type === 'jigsaw') {
    body = <Jigsaw q={q} placement={(r.placement as number[]) || []} reveal={reveal} t={t} onChange={(placement) => set({ type: 'jigsaw', placement, moved: true })} />;
  }

  return (
    <div className="question-player">
      {props.showStem !== false && (
        <>
          {q.description && <div className="question-stem">{q.description}</div>}
          {docHasContent(q.content) && (
            <div className="mb">
              <DocView doc={q.content} fontScale={props.fontScale} />
            </div>
          )}
        </>
      )}
      {body}
    </div>
  );
}

/** Keeps the latest value in a ref (for timers and unmount saves). */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
