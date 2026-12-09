/**
 * Examination scoring engine (SRS 4.4, 4.5).
 *
 * Pure functions with no I/O so the identical rules run in the Problem Editor
 * preview and in the Windows Learning Browser. The Android Learning Browser
 * re-implements these rules in Java and must pass the same fixtures
 * (test/fixtures/scoring-cases.json).
 *
 * Per-question rule: earned = weight * fraction, where fraction is in [0, 1].
 *  - all_or_nothing: fraction is 1 only for a fully correct answer, else 0.
 *  - partial:
 *      single_choice      1 or 0
 *      multiple_choice    max(0, (correctSelected - wrongSelected) / correctCount)
 *      figure_selection   same as multiple_choice over regions
 *      fill_blank         correctBlanks / blankCount
 *      matching           correctPairs / pairCount
 *      audio_listening    by answer mode (choice rules above, text is 1 or 0)
 *      jigsaw             piecesInPlace / pieceCount
 */
import {
  Assessment,
  AssessmentCategory,
  AudioListeningSpec,
  FillBlankSpec,
  JigsawSpec,
  MatchingSpec,
  Question,
  QuestionSpec,
  QuestionType
} from './domain';

export type QuestionResponse =
  | { type: 'single_choice'; optionId: string | null }
  | { type: 'multiple_choice'; optionIds: string[] }
  | { type: 'fill_blank'; answers: Record<string, string> }
  /** leftPairId -> chosen right item: a pair id, or 'distractor:<index>'. */
  | { type: 'matching'; matches: Record<string, string> }
  | { type: 'figure_selection'; regionIds: string[] }
  | { type: 'audio_listening'; optionIds: string[]; text: string }
  /** placement[slot] = piece index placed in that slot; slot i is correct when placement[i] === i. */
  | { type: 'jigsaw'; placement: number[] };

export interface QuestionResult {
  questionId: string;
  type: QuestionType;
  categoryId: string | null;
  sectionIds: string[];
  weight: number;
  fraction: number;
  earned: number;
  correct: boolean;
  answered: boolean;
}

export type PerformanceLevel = 'strong' | 'average' | 'weak';

export interface AreaResult {
  id: string;
  name: string;
  earned: number;
  max: number;
  percent: number;
  level: PerformanceLevel;
  questionCount: number;
}

export interface ExamResult {
  totalEarned: number;
  totalMax: number;
  percent: number;
  questionResults: QuestionResult[];
  byCategory: AreaResult[];
  bySection: AreaResult[];
  strongAreas: string[];
  weakAreas: string[];
  sectionsToReview: string[];
}

export interface ScoringThresholds {
  /** Percent at or above which an area is "strong". */
  strongPercent: number;
  /** Percent below which an area is "weak". */
  weakPercent: number;
}

export const DEFAULT_THRESHOLDS: ScoringThresholds = { strongPercent: 80, weakPercent: 50 };

const EPSILON = 1e-9;

function round2(value: number): number {
  return Math.round(value * 100 + EPSILON) / 100;
}

function clamp01(value: number): number {
  if (!isFinite(value) || value < 0) return 0;
  return value > 1 ? 1 : value;
}

/** Normalises free-text answers: trims, collapses inner whitespace, optional case folding. */
export function normalizeText(value: string, caseSensitive: boolean): string {
  const collapsed = String(value == null ? '' : value).trim().replace(/\s+/g, ' ');
  return caseSensitive ? collapsed : collapsed.toLowerCase();
}

function setFraction(correctIds: string[], selectedIds: string[]): { fraction: number; exact: boolean } {
  const correct = new Set(correctIds);
  const selected = new Set(selectedIds);
  let hits = 0;
  let wrong = 0;
  selected.forEach((id) => {
    if (correct.has(id)) hits += 1;
    else wrong += 1;
  });
  const exact = hits === correct.size && wrong === 0;
  if (correct.size === 0) return { fraction: selected.size === 0 ? 1 : 0, exact };
  return { fraction: clamp01((hits - wrong) / correct.size), exact };
}

function textMatches(answer: string, accepted: string[], caseSensitive: boolean): boolean {
  const given = normalizeText(answer, caseSensitive);
  if (given === '') return false;
  return accepted.some((a) => normalizeText(a, caseSensitive) === given);
}

function scoreFillBlank(spec: FillBlankSpec, answers: Record<string, string>): { fraction: number; exact: boolean } {
  if (spec.blanks.length === 0) return { fraction: 0, exact: false };
  let ok = 0;
  spec.blanks.forEach((blank) => {
    if (textMatches(answers[blank.id] || '', blank.acceptedAnswers, blank.caseSensitive)) ok += 1;
  });
  return { fraction: ok / spec.blanks.length, exact: ok === spec.blanks.length };
}

function scoreMatching(spec: MatchingSpec, matches: Record<string, string>): { fraction: number; exact: boolean } {
  if (spec.pairs.length === 0) return { fraction: 0, exact: false };
  let ok = 0;
  spec.pairs.forEach((pair) => {
    if (matches[pair.id] === pair.id) ok += 1;
  });
  return { fraction: ok / spec.pairs.length, exact: ok === spec.pairs.length };
}

function scoreJigsaw(spec: JigsawSpec, placement: number[]): { fraction: number; exact: boolean } {
  const total = spec.rows * spec.cols;
  if (total <= 0) return { fraction: 0, exact: false };
  let ok = 0;
  for (let i = 0; i < total; i += 1) {
    if (placement[i] === i) ok += 1;
  }
  return { fraction: ok / total, exact: ok === total };
}

function scoreAudio(spec: AudioListeningSpec, optionIds: string[], text: string): { fraction: number; exact: boolean } {
  if (spec.answerMode === 'text') {
    const ok = textMatches(text, spec.acceptedAnswers, spec.caseSensitive);
    return { fraction: ok ? 1 : 0, exact: ok };
  }
  if (spec.answerMode === 'single_choice') {
    const ok = optionIds.length === 1 && spec.correctOptionIds.indexOf(optionIds[0]) >= 0;
    return { fraction: ok ? 1 : 0, exact: ok };
  }
  return setFraction(spec.correctOptionIds, optionIds);
}

function isAnswered(response: QuestionResponse | undefined): boolean {
  if (!response) return false;
  switch (response.type) {
    case 'single_choice':
      return response.optionId != null;
    case 'multiple_choice':
      return response.optionIds.length > 0;
    case 'fill_blank':
      return Object.keys(response.answers).some((k) => normalizeText(response.answers[k], true) !== '');
    case 'matching':
      return Object.keys(response.matches).length > 0;
    case 'figure_selection':
      return response.regionIds.length > 0;
    case 'audio_listening':
      return response.optionIds.length > 0 || normalizeText(response.text, true) !== '';
    case 'jigsaw':
      return response.placement.length > 0;
  }
}

/** Raw fraction for a response, before the scoring mode is applied. */
export function rawFraction(spec: QuestionSpec, response: QuestionResponse | undefined): { fraction: number; exact: boolean } {
  if (!response || response.type !== spec.type) return { fraction: 0, exact: false };
  switch (spec.type) {
    case 'single_choice': {
      const r = response as Extract<QuestionResponse, { type: 'single_choice' }>;
      const ok = r.optionId != null && r.optionId === spec.correctOptionId;
      return { fraction: ok ? 1 : 0, exact: ok };
    }
    case 'multiple_choice':
      return setFraction(spec.correctOptionIds, (response as Extract<QuestionResponse, { type: 'multiple_choice' }>).optionIds);
    case 'figure_selection':
      return setFraction(
        spec.regions.filter((r) => r.correct).map((r) => r.id),
        (response as Extract<QuestionResponse, { type: 'figure_selection' }>).regionIds
      );
    case 'fill_blank':
      return scoreFillBlank(spec, (response as Extract<QuestionResponse, { type: 'fill_blank' }>).answers);
    case 'matching':
      return scoreMatching(spec, (response as Extract<QuestionResponse, { type: 'matching' }>).matches);
    case 'audio_listening': {
      const r = response as Extract<QuestionResponse, { type: 'audio_listening' }>;
      return scoreAudio(spec, r.optionIds, r.text);
    }
    case 'jigsaw':
      return scoreJigsaw(spec, (response as Extract<QuestionResponse, { type: 'jigsaw' }>).placement);
  }
}

export function scoreQuestion(question: Question, response: QuestionResponse | undefined): QuestionResult {
  const raw = rawFraction(question.spec, response);
  const fraction = question.scoringMode === 'all_or_nothing' ? (raw.exact ? 1 : 0) : clamp01(raw.fraction);
  const sectionIds = question.relatedSectionIds.length > 0 ? question.relatedSectionIds : [question.sectionId];
  return {
    questionId: question.id,
    type: question.type,
    categoryId: question.categoryId,
    sectionIds,
    weight: question.weight,
    fraction: round2(fraction),
    earned: round2(question.weight * fraction),
    correct: raw.exact,
    answered: isAnswered(response)
  };
}

function level(percent: number, t: ScoringThresholds): PerformanceLevel {
  if (percent >= t.strongPercent) return 'strong';
  if (percent < t.weakPercent) return 'weak';
  return 'average';
}

function aggregate(
  results: QuestionResult[],
  keysOf: (r: QuestionResult) => string[],
  nameOf: (key: string) => string,
  t: ScoringThresholds
): AreaResult[] {
  const map = new Map<string, { earned: number; max: number; count: number }>();
  results.forEach((r) => {
    keysOf(r).forEach((key) => {
      const acc = map.get(key) || { earned: 0, max: 0, count: 0 };
      acc.earned += r.earned;
      acc.max += r.weight;
      acc.count += 1;
      map.set(key, acc);
    });
  });
  const areas: AreaResult[] = [];
  map.forEach((acc, key) => {
    const percent = acc.max > 0 ? round2((acc.earned / acc.max) * 100) : 0;
    areas.push({
      id: key,
      name: nameOf(key),
      earned: round2(acc.earned),
      max: round2(acc.max),
      percent,
      level: level(percent, t),
      questionCount: acc.count
    });
  });
  return areas.sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name));
}

export const UNCATEGORIZED = 'uncategorized';

/**
 * Scores a whole examination and builds the data for the student evaluation
 * report: total score, per-category (talent) results, per-section results,
 * strong/weak areas and sections requiring further study.
 */
export function scoreExam(
  questions: Question[],
  responses: Record<string, QuestionResponse>,
  categories: AssessmentCategory[],
  sectionTitles: Record<string, string>,
  thresholds: ScoringThresholds = DEFAULT_THRESHOLDS
): ExamResult {
  const results = questions.map((q) => scoreQuestion(q, responses[q.id]));
  const totalEarned = round2(results.reduce((s, r) => s + r.earned, 0));
  const totalMax = round2(results.reduce((s, r) => s + r.weight, 0));
  const categoryNames: Record<string, string> = {};
  categories.forEach((c) => {
    categoryNames[c.id] = c.name;
  });
  const byCategory = aggregate(
    results,
    (r) => [r.categoryId || UNCATEGORIZED],
    (key) => categoryNames[key] || 'Uncategorized',
    thresholds
  );
  const bySection = aggregate(results, (r) => r.sectionIds, (key) => sectionTitles[key] || key, thresholds);
  return {
    totalEarned,
    totalMax,
    percent: totalMax > 0 ? round2((totalEarned / totalMax) * 100) : 0,
    questionResults: results,
    byCategory,
    bySection,
    strongAreas: byCategory.filter((a) => a.level === 'strong').map((a) => a.name),
    weakAreas: byCategory.filter((a) => a.level === 'weak').map((a) => a.name),
    sectionsToReview: bySection.filter((a) => a.level !== 'strong').map((a) => a.name)
  };
}

export interface AssessmentResult extends ExamResult {
  /** Score on the assessment's scale (0..totalScore). */
  scaledScore: number;
  totalScore: number;
  passingScore: number;
  passed: boolean;
  /** Percent produced by the configured scoring method. */
  methodPercent: number;
}

/**
 * Scores an assessment according to its scoring method (see domain.ScoringMethod).
 * Category weighting uses only enabled categories with weight > 0 that have
 * questions; their weights are re-normalised to 100 %.
 */
export function scoreAssessment(
  assessment: Assessment,
  questions: Question[],
  responses: Record<string, QuestionResponse>,
  categories: AssessmentCategory[],
  sectionTitles: Record<string, string>,
  thresholds: ScoringThresholds = DEFAULT_THRESHOLDS
): AssessmentResult {
  const byId = new Map(questions.map((q) => [q.id, q] as [string, Question]));
  const selected = assessment.questionIds.map((id) => byId.get(id)).filter((q): q is Question => !!q);
  const exam = scoreExam(selected, responses, categories, sectionTitles, thresholds);

  let categoryPercent = exam.percent;
  const weighted = assessment.categoryWeights.filter((w) => w.enabled && w.weight > 0);
  if (weighted.length > 0) {
    let sum = 0;
    let weightSum = 0;
    weighted.forEach((w) => {
      const area = exam.byCategory.find((a) => a.id === w.categoryId);
      if (area && area.max > 0) {
        sum += area.percent * w.weight;
        weightSum += w.weight;
      }
    });
    if (weightSum > 0) categoryPercent = sum / weightSum;
  }

  let methodPercent = exam.percent;
  if (assessment.scoringMethod === 'category') methodPercent = categoryPercent;
  else if (assessment.scoringMethod === 'comprehensive') methodPercent = (exam.percent + categoryPercent) / 2;
  methodPercent = round2(methodPercent);

  const scaledScore = round2((methodPercent / 100) * assessment.totalScore);
  return Object.assign({}, exam, {
    scaledScore,
    totalScore: assessment.totalScore,
    passingScore: assessment.passingScore,
    passed: scaledScore + EPSILON >= assessment.passingScore,
    methodPercent
  });
}
