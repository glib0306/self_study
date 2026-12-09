/**
 * Learning score (SRS 6.3).
 *
 * Every student starts at INITIAL_LEARNING_SCORE (500) the first time they
 * start learning. Afterwards the score changes only through events whose
 * points come from the configurable ScoreRules (Settings > Learning):
 * completing a section, answering a practice question, passing or failing an
 * examination. Events are stored with the running balance, clamped to the
 * configured range, so the history explains every change. Rule changes apply
 * to future events only and are audit-logged.
 */
import { INITIAL_LEARNING_SCORE, ScoreEvent, ScoreEventKind, ScoreRules } from '../../shared/browser';
import { newId, nowIso } from '../util/common';
import { Ctx } from './context';
import { recordChange } from './syncOutbox';

export function clamp(value: number, rules: ScoreRules): number {
  return Math.max(rules.minScore, Math.min(rules.maxScore, value));
}

/** Points for a submitted examination under the given rules. */
export function examPoints(rules: ScoreRules, percent: number, passed: boolean, passingPercent: number): number {
  let pts = passed ? rules.examPassed : rules.examFailed;
  if (percent >= 100 - 1e-9) pts += rules.examPerfect;
  if (rules.examPercentFactor > 0) pts += Math.round((percent - passingPercent) * rules.examPercentFactor);
  return pts;
}

export function practicePoints(rules: ScoreRules, correct: boolean): number {
  return correct ? rules.practiceCorrect : rules.practiceWrong;
}

export class ScoreEngine {
  constructor(private ctx: Ctx, private rules: () => ScoreRules) {}

  private last(studentId: string): { seq: number; balance: number } | undefined {
    return this.ctx.db.get<{ seq: number; balance: number }>('SELECT seq, balance FROM score_events WHERE student_id = :s ORDER BY seq DESC LIMIT 1', { s: studentId });
  }

  /** Stores an event and its sync outbox row (score create, entityId = event id) in one transaction. */
  private insert(studentId: string, seq: number, kind: string, delta: number, balance: number, courseId: string | null, refId: string | null, description: string): void {
    const id = newId();
    const at = nowIso();
    const desc = description.slice(0, 200);
    this.ctx.db.tx(() => {
      this.ctx.db.run(
        'INSERT INTO score_events (id, student_id, seq, at, kind, course_id, ref_id, delta, balance, description) VALUES (:id, :s, :seq, :at, :k, :c, :r, :d, :b, :desc)',
        { id, s: studentId, seq, at, k: kind, c: courseId, r: refId, d: delta, b: balance, desc }
      );
      recordChange(this.ctx, 'score', id, 'create', { seq, kind, delta, balance, courseId, refId, description: desc, at }, studentId);
    });
  }

  /** Creates the initial 500-point event when the student starts learning. */
  ensureStarted(studentId: string): void {
    this.ctx.db.tx(() => {
      if (this.last(studentId)) return;
      this.insert(studentId, 1, 'initial', 0, INITIAL_LEARNING_SCORE, null, null, 'Initial learning score');
    });
  }

  current(studentId: string): number {
    const l = this.last(studentId);
    return l ? l.balance : INITIAL_LEARNING_SCORE;
  }

  hasStarted(studentId: string): boolean {
    return !!this.last(studentId);
  }

  /** Applies a change; returns the actual delta after clamping. */
  apply(studentId: string, kind: ScoreEventKind, delta: number, courseId: string | null, refId: string | null, description: string): number {
    if (delta === 0) return 0;
    return this.ctx.db.tx(() => {
      this.ensureStarted(studentId);
      const l = this.last(studentId) as { seq: number; balance: number };
      const balance = clamp(l.balance + Math.round(delta), this.rules());
      const actual = balance - l.balance;
      if (actual === 0) return 0;
      this.insert(studentId, l.seq + 1, kind, actual, balance, courseId, refId, description);
      return actual;
    });
  }

  rulesNow(): ScoreRules {
    return this.rules();
  }

  events(studentId: string, limit = 500): ScoreEvent[] {
    return this.ctx.db.all<ScoreEvent>(
      'SELECT id, at, kind, course_id AS courseId, ref_id AS refId, delta, balance, description FROM score_events WHERE student_id = :s ORDER BY seq DESC LIMIT :n',
      { s: studentId, n: limit }
    );
  }
}
