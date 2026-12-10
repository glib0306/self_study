/**
 * Adaptive practice (normative; mirrored in Java as core/Adaptive.java).
 *
 * An Elo-style model of learner ability and item difficulty (Pelánek, 2016),
 * estimated offline from the answers recorded on this device: every student's
 * first answer to each question, in practice or in a submitted assessment,
 * in time order.
 *
 *   P(correct) = 1 / (1 + exp(-(theta_s - d_q)))
 *   theta_s   += U(n_s) * (r - P)
 *   d_q       -= U(n_q) * (r - P)
 *   U(n)       = ALPHA / (1 + BETA * n)      (n = answers seen so far)
 *
 * r is the fraction of the question answered correctly (0..1). Items start at
 * the author's difficulty label (easy -1, medium 0, hard +1), learners at 0.
 * The estimates only choose and label practice questions; the learning score
 * stays the one visible measure of progress, and its rules do not change.
 */

export const ADAPTIVE_ALPHA = 1;
export const ADAPTIVE_BETA = 0.05;
/** Success rate the next recommended question aims at. */
export const ADAPTIVE_TARGET = 0.75;

export type AdaptiveFit = 'easy' | 'right' | 'hard';

export interface AdaptiveAnswer {
  studentId: string;
  questionId: string;
  /** 0..1 */
  fraction: number;
  at: string;
}

export interface AdaptiveModel {
  ability: Record<string, number>;
  difficulty: Record<string, number>;
  /** Answers each estimate is based on. */
  studentAnswers: Record<string, number>;
  questionAnswers: Record<string, number>;
}

export function initialDifficulty(label: string | null | undefined): number {
  return label === 'easy' ? -1 : label === 'hard' ? 1 : 0;
}

export function predict(ability: number, difficulty: number): number {
  return 1 / (1 + Math.exp(-(ability - difficulty)));
}

function uncertainty(n: number): number {
  return ADAPTIVE_ALPHA / (1 + ADAPTIVE_BETA * n);
}

/**
 * Builds the model. Only the first answer of a student to a question counts;
 * answers are processed by time, then student, then question, so the result
 * does not depend on the order the database returns them in.
 */
export function buildModel(answers: AdaptiveAnswer[], labels: Record<string, string | null | undefined>): AdaptiveModel {
  const sorted = answers
    .filter((a) => a && typeof a.fraction === 'number' && isFinite(a.fraction))
    .slice()
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.studentId < b.studentId ? -1 : a.studentId > b.studentId ? 1 : a.questionId < b.questionId ? -1 : a.questionId > b.questionId ? 1 : 0));
  const m: AdaptiveModel = { ability: {}, difficulty: {}, studentAnswers: {}, questionAnswers: {} };
  const seen: Record<string, true> = {};
  sorted.forEach((a) => {
    const key = a.studentId + '\u0000' + a.questionId;
    if (seen[key]) return;
    seen[key] = true;
    const th = m.ability[a.studentId] || 0;
    const d = Object.prototype.hasOwnProperty.call(m.difficulty, a.questionId) ? m.difficulty[a.questionId] : initialDifficulty(labels[a.questionId]);
    const ns = m.studentAnswers[a.studentId] || 0;
    const nq = m.questionAnswers[a.questionId] || 0;
    const r = Math.max(0, Math.min(1, a.fraction));
    const err = r - predict(th, d);
    m.ability[a.studentId] = th + uncertainty(ns) * err;
    m.difficulty[a.questionId] = d - uncertainty(nq) * err;
    m.studentAnswers[a.studentId] = ns + 1;
    m.questionAnswers[a.questionId] = nq + 1;
  });
  return m;
}

export interface AdaptiveHint {
  /** Predicted chance (0..1) that this student answers correctly. */
  expected: number;
  fit: AdaptiveFit;
  /** The student answered it fully correctly before. */
  mastered: boolean;
  recommended: boolean;
}

export function fitOf(expected: number): AdaptiveFit {
  return expected >= 0.9 ? 'easy' : expected < 0.5 ? 'hard' : 'right';
}

/**
 * Hints for a list of questions and the order to show them in: questions not
 * yet mastered first, closest to the target success rate first; mastered
 * questions last. The first not-mastered question is recommended.
 */
export function rankQuestions(
  model: AdaptiveModel,
  studentId: string,
  questions: Array<{ id: string; difficulty?: string | null }>,
  bestFraction: Record<string, number>
): { order: string[]; hints: Record<string, AdaptiveHint> } {
  const ability = model.ability[studentId] || 0;
  const hints: Record<string, AdaptiveHint> = {};
  const scored = questions.map((q, index) => {
    const d = Object.prototype.hasOwnProperty.call(model.difficulty, q.id) ? model.difficulty[q.id] : initialDifficulty(q.difficulty);
    const expected = predict(ability, d);
    const mastered = (bestFraction[q.id] || 0) >= 1 - 1e-9;
    hints[q.id] = { expected: Math.round(expected * 1000) / 1000, fit: fitOf(expected), mastered, recommended: false };
    return { id: q.id, index, mastered, gap: Math.abs(expected - ADAPTIVE_TARGET) };
  });
  scored.sort((a, b) => (a.mastered !== b.mastered ? (a.mastered ? 1 : -1) : a.gap !== b.gap ? a.gap - b.gap : a.index - b.index));
  const first = scored.filter((s) => !s.mastered)[0];
  if (first) hints[first.id].recommended = true;
  return { order: scored.map((s) => s.id), hints };
}
