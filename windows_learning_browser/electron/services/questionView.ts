/**
 * Questions as the renderer receives them before an answer is submitted.
 *
 * Correct answers stay in the main process: choice keys, accepted blank
 * answers, correct figure regions and audio answers are removed, and the
 * matching pairs are replaced by an anonymous, shuffled list of right-hand
 * items so the pairing cannot be read from ids. Scoring always runs here with
 * the shared engine (shared/scoring.ts).
 */
import { StudentQuestion } from '../../shared/browser';
import { AssessmentCategory, Question, QuestionSpec } from '../../shared/domain';
import { QuestionResponse } from '../../shared/scoring';
import { matchingItems } from '../../shared/shuffle';

export { matchingItems, seededShuffle } from '../../shared/shuffle';

function stripSpec(spec: QuestionSpec): QuestionSpec {
  switch (spec.type) {
    case 'single_choice':
      return Object.assign({}, spec, { correctOptionId: null });
    case 'multiple_choice':
      return Object.assign({}, spec, { correctOptionIds: [] });
    case 'fill_blank':
      return Object.assign({}, spec, { blanks: spec.blanks.map((b) => ({ id: b.id, acceptedAnswers: [], caseSensitive: false })) });
    case 'matching':
      return { type: 'matching', pairs: spec.pairs.map((p) => ({ id: p.id, left: p.left, right: '' })), distractors: [] };
    case 'figure_selection':
      return Object.assign({}, spec, { regions: spec.regions.map((r) => Object.assign({}, r, { correct: false, label: '' })) });
    case 'audio_listening':
      return Object.assign({}, spec, { correctOptionIds: [], acceptedAnswers: [] });
    case 'jigsaw':
      return spec;
  }
}

export function toStudentQuestion(q: Question, categories: AssessmentCategory[]): StudentQuestion {
  const cat = q.categoryId ? categories.find((c) => c.id === q.categoryId) : null;
  const out: StudentQuestion = {
    id: q.id,
    type: q.type,
    title: q.title,
    description: q.description,
    content: q.content,
    weight: q.weight,
    categoryName: cat ? cat.name : null,
    difficulty: q.difficulty,
    spec: stripSpec(q.spec)
  };
  if (q.spec.type === 'matching') out.matchOptions = matchingItems(q).map((m) => m.text);
  return out;
}

/**
 * Converts a response from the renderer into the scorer's form and validates
 * its shape (unknown input is treated as unanswered).
 */
export function normalizeResponse(q: Question, raw: unknown): QuestionResponse | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const strList = (v: unknown, max = 50) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 100).slice(0, max) : []);
  const strMap = (v: unknown) => {
    const out: Record<string, string> = {};
    if (v && typeof v === 'object' && !Array.isArray(v))
      Object.keys(v as object)
        .slice(0, 100)
        .forEach((k) => {
          const x = (v as Record<string, unknown>)[k];
          if (typeof x === 'string') out[k] = x.slice(0, 500);
        });
    return out;
  };
  switch (q.spec.type) {
    case 'single_choice':
      return { type: 'single_choice', optionId: typeof r.optionId === 'string' ? r.optionId : null };
    case 'multiple_choice':
      return { type: 'multiple_choice', optionIds: strList(r.optionIds) };
    case 'fill_blank':
      return { type: 'fill_blank', answers: strMap(r.answers) };
    case 'matching': {
      const items = matchingItems(q);
      const chosen = strMap(r.matches);
      const matches: Record<string, string> = {};
      Object.keys(chosen).forEach((left) => {
        const m = /^opt:(\d{1,3})$/.exec(chosen[left]);
        if (m && items[Number(m[1])]) matches[left] = items[Number(m[1])].key;
      });
      return { type: 'matching', matches };
    }
    case 'figure_selection':
      return { type: 'figure_selection', regionIds: strList(r.regionIds) };
    case 'audio_listening':
      return { type: 'audio_listening', optionIds: strList(r.optionIds), text: typeof r.text === 'string' ? r.text.slice(0, 500) : '' };
    case 'jigsaw': {
      const n = q.spec.rows * q.spec.cols;
      const p = Array.isArray(r.placement) ? r.placement : [];
      const valid = p.length === n && p.every((x) => typeof x === 'number' && x >= 0 && x < n) && new Set(p as number[]).size === n;
      return valid ? { type: 'jigsaw', placement: p as number[] } : undefined;
    }
  }
}

/** Converts a scorer-form matching response back into the renderer's option indexes (for review). */
export function responseForRenderer(q: Question, r: QuestionResponse | undefined): unknown {
  if (!r || q.spec.type !== 'matching' || r.type !== 'matching') return r || null;
  const items = matchingItems(q);
  const matches: Record<string, string> = {};
  Object.keys(r.matches).forEach((left) => {
    const i = items.findIndex((x) => x.key === r.matches[left]);
    if (i >= 0) matches[left] = 'opt:' + i;
  });
  return { type: 'matching', matches };
}

/** Whether a response contains any answer (for the question navigator). */
export function isAnswered(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  if (typeof r.optionId === 'string') return true;
  if (Array.isArray(r.optionIds) && r.optionIds.length > 0) return true;
  if (Array.isArray(r.regionIds) && r.regionIds.length > 0) return true;
  if (typeof r.text === 'string' && r.text.trim()) return true;
  if (r.answers && typeof r.answers === 'object' && Object.keys(r.answers as object).some((k) => String((r.answers as Record<string, unknown>)[k] || '').trim())) return true;
  if (r.matches && typeof r.matches === 'object' && Object.keys(r.matches as object).length > 0) return true;
  if (Array.isArray(r.placement) && r.type === 'jigsaw' && r.moved === true) return true;
  return false;
}
