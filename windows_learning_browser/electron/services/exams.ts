/**
 * Examinations (SRS 4.4, 6.4): timed attempts that survive an app restart,
 * automatic submission when the time is up, scoring with the shared engine in
 * the main process, results, review and learning-score points.
 */
import { randomBytes } from 'crypto';
import { AssessmentSummary, ExamAttemptView, ExamResultView, ExamReview } from '../../shared/browser';
import { Assessment, Question } from '../../shared/domain';
import { PauCourseDocument } from '../../shared/pau';
import { QuestionResponse, scoreAssessment } from '../../shared/scoring';
import { newId, nowIso, parseJson, requireId, UserError } from '../util/common';
import { activity, audit, Ctx } from './context';
import { findQuestion } from './learning';
import { LibraryService } from './library';
import { normalizeResponse, responseForRenderer, seededShuffle, toStudentQuestion } from './questionView';
import { examPoints, ScoreEngine } from './scoreEngine';
import { recordChange } from './syncOutbox';

/** Seconds of grace after the deadline for answers already on their way. */
const GRACE_MS = 5000;

interface AttemptRow {
  id: string;
  studentId: string;
  courseId: string;
  packageId: string;
  assessmentId: string;
  status: 'in_progress' | 'submitted';
  questionOrder: string;
  responses: string;
  flagged: string;
  currentIndex: number;
  startedAt: string;
  deadlineAt: string | null;
  submittedAt: string | null;
  autoSubmitted: number;
  score: number | null;
  totalScore: number | null;
  percent: number | null;
  passed: number | null;
  resultJson: string | null;
  scoreDelta: number;
}

const SELECT =
  'SELECT id, student_id AS studentId, course_id AS courseId, package_id AS packageId, assessment_id AS assessmentId, status, question_order AS questionOrder, responses, flagged, current_index AS currentIndex, started_at AS startedAt, deadline_at AS deadlineAt, submitted_at AS submittedAt, auto_submitted AS autoSubmitted, score, total_score AS totalScore, percent, passed, result_json AS resultJson, score_delta AS scoreDelta FROM exam_attempts';

interface StoredResult {
  courseTitle: string;
  assessmentTitle: string;
  passingScore: number;
  byCategory: Array<{ name: string; percent: number; earned: number; max: number }>;
  strongAreas: string[];
  weakAreas: string[];
  sectionsToReview: string[];
  correctCount: number;
  questionCount: number;
  questionFractions: Record<string, number>;
  categoryScores: Array<{ categoryName: string; percent: number }>;
}

/** Chapter an assessment belongs to when all its questions come from one chapter. */
function assessmentChapter(doc: PauCourseDocument, a: Assessment): string | null {
  const chapters = new Set<string>();
  a.questionIds.forEach((id) => {
    const f = findQuestion(doc, id);
    if (f) chapters.add(f.chapter.title);
  });
  return chapters.size === 1 ? Array.from(chapters)[0] : null;
}

export class ExamService {
  constructor(private ctx: Ctx, private library: LibraryService, private score: ScoreEngine) {}

  private sid(): string {
    if (!this.ctx.student) throw new UserError('Please sign in first.');
    return this.ctx.student.id;
  }

  private attempt(id: string): AttemptRow {
    const r = this.ctx.db.get<AttemptRow>(SELECT + ' WHERE id = :id AND student_id = :s', { id: requireId(id, 'attempt'), s: this.sid() });
    if (!r) throw new UserError('Examination attempt not found.');
    return r;
  }

  private assessment(doc: PauCourseDocument, assessmentId: string): Assessment {
    const a = doc.assessments.find((x) => x.id === assessmentId);
    if (!a) throw new UserError('This assessment is not part of the installed course version.');
    return a;
  }

  /** Assessments of every course the student is authorized for. */
  async list(courseId?: string | null): Promise<AssessmentSummary[]> {
    const sid = this.sid();
    const out: AssessmentSummary[] = [];
    const pkgs = this.library.packages().filter((p) => !courseId || p.courseId === courseId);
    for (const p of pkgs) {
      let doc: PauCourseDocument;
      try {
        doc = await this.library.load(p.courseId);
      } catch (e) {
        continue;
      }
      doc.assessments.forEach((a) => {
        const rows = this.ctx.db.all<{ status: string; percent: number | null; id: string }>(
          'SELECT status, percent, id FROM exam_attempts WHERE student_id = :s AND assessment_id = :a ORDER BY started_at',
          { s: sid, a: a.id }
        );
        const done = rows.filter((r) => r.status === 'submitted');
        const open = rows.find((r) => r.status === 'in_progress');
        out.push({
          courseId: p.courseId,
          courseTitle: doc.course.title,
          assessment: { id: a.id, title: a.title, type: a.type, durationMinutes: a.durationMinutes, totalScore: a.totalScore, passingScore: a.passingScore },
          questionCount: a.questionIds.filter((id) => !!findQuestion(doc, id)).length,
          chapterTitle: assessmentChapter(doc, a),
          attempts: done.length,
          bestPercent: done.length ? Math.max(...done.map((r) => r.percent || 0)) : null,
          lastPercent: done.length ? done[done.length - 1].percent : null,
          inProgressAttemptId: open ? open.id : null,
          authorized: true
        });
      });
    }
    return out;
  }

  /** Starts an attempt, or resumes the one in progress. */
  async start(courseId: string, assessmentId: string): Promise<ExamAttemptView> {
    const sid = this.sid();
    const doc = await this.library.load(requireId(courseId, 'course'));
    const a = this.assessment(doc, requireId(assessmentId, 'assessment'));
    const open = this.ctx.db.get<{ id: string }>("SELECT id FROM exam_attempts WHERE student_id = :s AND assessment_id = :a AND status = 'in_progress'", { s: sid, a: a.id });
    if (open) return this.view(open.id);
    this.score.requireCanStudy(sid);
    const ids = a.questionIds.filter((id) => !!findQuestion(doc, id));
    if (ids.length === 0) throw new UserError('This assessment has no questions.');
    const order = a.shuffleQuestions ? seededShuffle(ids, randomBytes(8).toString('hex')) : ids;
    const id = newId();
    const now = new Date();
    this.score.ensureStarted(sid);
    this.ctx.db.run(
      'INSERT INTO exam_attempts (id, student_id, course_id, package_id, assessment_id, status, question_order, started_at, deadline_at) VALUES (:id, :s, :c, :p, :a, :st, :o, :now, :dl)',
      {
        id,
        s: sid,
        c: courseId,
        p: this.library.packageFor(courseId).id,
        a: a.id,
        st: 'in_progress',
        o: JSON.stringify(order),
        now: now.toISOString(),
        dl: a.durationMinutes > 0 ? new Date(now.getTime() + a.durationMinutes * 60000).toISOString() : null
      }
    );
    audit(this.ctx, 'exam_start', 'assessment', a.id, a.title);
    return this.view(id);
  }

  private expired(r: AttemptRow): boolean {
    return !!r.deadlineAt && Date.now() > new Date(r.deadlineAt).getTime() + GRACE_MS;
  }

  async view(attemptId: string): Promise<ExamAttemptView> {
    let r = this.attempt(attemptId);
    if (r.status === 'in_progress' && this.expired(r)) {
      await this.submit(r.id, null, true);
      r = this.attempt(attemptId);
    }
    const doc = await this.library.load(r.courseId);
    const a = this.assessment(doc, r.assessmentId);
    const order = parseJson<string[]>(r.questionOrder, []);
    const questions = order.map((id) => findQuestion(doc, id)).filter((f): f is NonNullable<typeof f> => !!f).map((f) => toStudentQuestion(f.question, doc.categories));
    return {
      attemptId: r.id,
      courseId: r.courseId,
      courseTitle: doc.course.title,
      chapterTitle: assessmentChapter(doc, a),
      assessmentId: a.id,
      assessmentTitle: a.title,
      totalScore: a.totalScore,
      passingScore: a.passingScore,
      durationMinutes: a.durationMinutes,
      startedAt: r.startedAt,
      deadlineAt: r.deadlineAt,
      serverNow: nowIso(),
      status: r.status,
      questions,
      responses: parseJson<Record<string, unknown>>(r.responses, {}),
      flagged: parseJson<string[]>(r.flagged, []),
      currentIndex: r.currentIndex
    };
  }

  private cleanResponses(raw: unknown, order: string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!raw || typeof raw !== 'object') return out;
    order.forEach((id) => {
      const v = (raw as Record<string, unknown>)[id];
      if (v && typeof v === 'object' && JSON.stringify(v).length < 20000) out[id] = v;
    });
    return out;
  }

  /** Autosaves answers, flags and position. Returns false when the time is over (the attempt was submitted). */
  async save(attemptId: string, responses: unknown, flagged: unknown, currentIndex: unknown): Promise<boolean> {
    const r = this.attempt(attemptId);
    if (r.status !== 'in_progress') return false;
    if (this.expired(r)) {
      await this.submit(r.id, null, true);
      return false;
    }
    const order = parseJson<string[]>(r.questionOrder, []);
    const flags = Array.isArray(flagged) ? flagged.filter((x): x is string => typeof x === 'string' && order.indexOf(x) >= 0) : [];
    const idx = typeof currentIndex === 'number' && currentIndex >= 0 && currentIndex < order.length ? Math.floor(currentIndex) : r.currentIndex;
    this.ctx.db.run('UPDATE exam_attempts SET responses = :r, flagged = :f, current_index = :i WHERE id = :id', {
      r: JSON.stringify(this.cleanResponses(responses, order)),
      f: JSON.stringify(flags),
      i: idx,
      id: r.id
    });
    return true;
  }

  /**
   * Submits and scores an attempt. Answers sent after the deadline (plus a
   * short grace period) are ignored; the last autosaved answers count.
   */
  async submit(attemptId: string, responses: unknown, auto = false): Promise<ExamResultView> {
    const r = this.attempt(attemptId);
    if (r.status === 'submitted') return this.result(r.id);
    const order = parseJson<string[]>(r.questionOrder, []);
    const late = this.expired(r);
    const raw = responses && !late ? this.cleanResponses(responses, order) : parseJson<Record<string, unknown>>(r.responses, {});
    const doc = await this.library.load(r.courseId);
    const a = this.assessment(doc, r.assessmentId);
    const questions: Question[] = [];
    const sectionTitles: Record<string, string> = {};
    doc.chapters.forEach((c) => c.sections.forEach((s) => (sectionTitles[s.id] = s.title)));
    const normalized: Record<string, QuestionResponse> = {};
    order.forEach((id) => {
      const f = findQuestion(doc, id);
      if (!f) return;
      questions.push(f.question);
      const n = normalizeResponse(f.question, raw[id]);
      if (n) normalized[id] = n;
    });
    const res = scoreAssessment(Object.assign({}, a, { questionIds: order }), questions, normalized, doc.categories, sectionTitles);
    const fractions: Record<string, number> = {};
    res.questionResults.forEach((q) => (fractions[q.questionId] = q.fraction));
    const stored: StoredResult = {
      courseTitle: doc.course.title,
      assessmentTitle: a.title,
      passingScore: a.passingScore,
      byCategory: res.byCategory.map((c) => ({ name: c.name, percent: c.percent, earned: c.earned, max: c.max })),
      strongAreas: res.strongAreas,
      weakAreas: res.weakAreas,
      sectionsToReview: res.sectionsToReview,
      correctCount: res.questionResults.filter((q) => q.correct).length,
      questionCount: res.questionResults.length,
      questionFractions: fractions,
      categoryScores: res.byCategory.map((c) => ({ categoryName: c.name, percent: c.percent }))
    };
    const sid = this.sid();
    const previous = Number(this.ctx.db.scalar("SELECT COUNT(*) FROM exam_attempts WHERE student_id = :s AND assessment_id = :a AND status = 'submitted'", { s: sid, a: a.id }) || 0);
    const rules = this.score.rulesNow();
    const passingPercent = a.totalScore > 0 ? (100 * a.passingScore) / a.totalScore : 60;
    let delta = 0;
    this.ctx.db.tx(() => {
      if (!rules.firstAttemptOnly || previous === 0)
        delta = this.score.apply(sid, 'exam', examPoints(rules, res.methodPercent, res.passed, passingPercent), r.courseId, a.id, (res.passed ? 'Passed: ' : 'Not passed: ') + a.title + ' (' + Math.round(res.methodPercent) + '%)');
      this.ctx.db.run(
        "UPDATE exam_attempts SET status = 'submitted', responses = :r, submitted_at = :now, auto_submitted = :auto, score = :score, total_score = :total, percent = :pct, passed = :passed, result_json = :json, score_delta = :d WHERE id = :id",
        {
          r: JSON.stringify(raw),
          now: late && r.deadlineAt ? r.deadlineAt : nowIso(),
          auto: auto || late,
          score: res.scaledScore,
          total: a.totalScore,
          pct: res.methodPercent,
          passed: res.passed,
          json: JSON.stringify(stored),
          d: delta,
          id: r.id
        }
      );
      // The immutable result goes to the sync outbox in the same transaction.
      recordChange(this.ctx, 'result', r.id, 'create', this.resultRecord(this.toResult(this.attempt(r.id)), stored), sid);
    });
    audit(this.ctx, 'exam_submit', 'assessment', a.id, res.scaledScore + '/' + a.totalScore + (auto || late ? ' (time up)' : ''));
    activity(this.ctx, 'exam', (res.passed ? 'Passed: ' : 'Completed: ') + a.title, res.scaledScore + ' / ' + a.totalScore);
    return this.result(r.id);
  }

  private toResult(r: AttemptRow): ExamResultView {
    const s = parseJson<StoredResult>(r.resultJson, {
      courseTitle: '',
      assessmentTitle: '',
      passingScore: 0,
      byCategory: [],
      strongAreas: [],
      weakAreas: [],
      sectionsToReview: [],
      correctCount: 0,
      questionCount: 0,
      questionFractions: {},
      categoryScores: []
    });
    const submitted = r.submittedAt || r.startedAt;
    return {
      attemptId: r.id,
      courseId: r.courseId,
      courseTitle: s.courseTitle,
      assessmentId: r.assessmentId,
      assessmentTitle: s.assessmentTitle,
      score: r.score || 0,
      totalScore: r.totalScore || 0,
      percent: r.percent || 0,
      passed: !!r.passed,
      passingScore: s.passingScore,
      submittedAt: submitted,
      durationSeconds: Math.max(0, Math.round((new Date(submitted).getTime() - new Date(r.startedAt).getTime()) / 1000)),
      correctCount: s.correctCount,
      questionCount: s.questionCount,
      byCategory: s.byCategory,
      strongAreas: s.strongAreas,
      weakAreas: s.weakAreas,
      sectionsToReview: s.sectionsToReview,
      scoreDelta: r.scoreDelta,
      autoSubmitted: !!r.autoSubmitted
    };
  }

  /** Result record (sync payload, same fields as the slsp-results export). */
  private resultRecord(v: ExamResultView, stored: StoredResult): Record<string, unknown> {
    const me = this.ctx.student;
    if (!me) throw new UserError('Please sign in first.');
    return {
      studentId: this.ctx.machineId + ':' + me.username,
      studentName: me.displayName,
      courseId: v.courseId,
      courseTitle: v.courseTitle,
      assessmentId: v.assessmentId,
      assessmentTitle: v.assessmentTitle,
      score: v.score,
      totalScore: v.totalScore,
      percent: v.percent,
      passed: v.passed,
      categoryScores: stored.categoryScores || [],
      questionFractions: stored.questionFractions || {},
      takenAt: v.submittedAt
    };
  }

  result(attemptId: string): ExamResultView {
    const r = this.attempt(attemptId);
    if (r.status !== 'submitted') throw new UserError('This examination has not been submitted yet.');
    return this.toResult(r);
  }

  /** Questions with correct answers and the student's answers, after submission only. */
  async review(attemptId: string): Promise<ExamReview> {
    const r = this.attempt(attemptId);
    if (r.status !== 'submitted') throw new UserError('Answers can be reviewed after the examination is submitted.');
    const doc = await this.library.load(r.courseId);
    const raw = parseJson<Record<string, unknown>>(r.responses, {});
    const fractions = parseJson<StoredResult>(r.resultJson, {} as StoredResult).questionFractions || {};
    const items = parseJson<string[]>(r.questionOrder, [])
      .map((id) => findQuestion(doc, id))
      .filter((f): f is NonNullable<typeof f> => !!f)
      .map((f) => {
        const q = f.question;
        const fraction = fractions[q.id] || 0;
        const n = normalizeResponse(q, raw[q.id]);
        return { question: q, response: responseForRenderer(q, n), fraction, earned: Math.round(q.weight * fraction * 100) / 100, correct: fraction >= 1 - 1e-9 };
      });
    return Object.assign(this.toResult(r), { items });
  }

  history(): ExamResultView[] {
    return this.ctx.db.all<AttemptRow>(SELECT + " WHERE student_id = :s AND status = 'submitted' ORDER BY submitted_at DESC", { s: this.sid() }).map((r) => this.toResult(r));
  }

  /** Raw rows for the slsp-results export (all students on this device, or one). */
  exportRows(studentId: string | null): Array<AttemptRow & { stored: StoredResult }> {
    const rows = studentId
      ? this.ctx.db.all<AttemptRow>(SELECT + " WHERE student_id = :s AND status = 'submitted' ORDER BY submitted_at", { s: studentId })
      : this.ctx.db.all<AttemptRow>(SELECT + " WHERE status = 'submitted' ORDER BY submitted_at");
    return rows.map((r) => Object.assign(r, { stored: parseJson<StoredResult>(r.resultJson, {} as StoredResult) }));
  }
}
