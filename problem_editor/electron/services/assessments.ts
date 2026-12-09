import { Assessment, AssessmentType, CategoryWeight, ScoringMethod } from '../../shared/domain';
import { LIMITS } from '../../shared/validation';
import {
  newId,
  nowIso,
  parseJson,
  requireBool,
  requireId,
  requireIds,
  requireNumber,
  requireObject,
  requireOneOf,
  requireText,
  UserError
} from '../util/common';
import { audit, Ctx } from './context';
import { CourseService } from './courses';

type AssessmentRow = Omit<Assessment, 'categoryWeights' | 'questionIds' | 'shuffleQuestions'> & {
  categoryWeights: string;
  questionIds: string;
  shuffle: number;
};

const COLUMNS =
  'id, course_id AS courseId, title, type, duration_minutes AS durationMinutes, total_score AS totalScore, passing_score AS passingScore, ' +
  'status, scoring_method AS scoringMethod, category_weights AS categoryWeights, question_ids AS questionIds, shuffle, created_at AS createdAt, updated_at AS updatedAt';

const TYPES: AssessmentType[] = ['quiz', 'unit_test', 'midterm', 'final', 'summative', 'talent'];

function toAssessment(r: AssessmentRow): Assessment {
  return {
    id: r.id,
    courseId: r.courseId,
    title: r.title,
    type: r.type,
    durationMinutes: r.durationMinutes,
    totalScore: r.totalScore,
    passingScore: r.passingScore,
    status: r.status,
    scoringMethod: r.scoringMethod,
    categoryWeights: parseJson<CategoryWeight[]>(r.categoryWeights, []),
    questionIds: parseJson<string[]>(r.questionIds, []),
    shuffleQuestions: r.shuffle === 1,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt
  };
}

export class AssessmentService {
  constructor(private ctx: Ctx, private courses: CourseService) {}

  list(courseId?: unknown): Assessment[] {
    if (courseId) {
      return this.ctx.db
        .all<AssessmentRow>('SELECT ' + COLUMNS + ' FROM assessments WHERE course_id = :id ORDER BY created_at', { id: requireId(courseId) })
        .map(toAssessment);
    }
    return this.ctx.db.all<AssessmentRow>('SELECT ' + COLUMNS + ' FROM assessments ORDER BY created_at').map(toAssessment);
  }

  get(id: unknown): Assessment {
    const row = this.ctx.db.get<AssessmentRow>('SELECT ' + COLUMNS + ' FROM assessments WHERE id = :id', { id: requireId(id) });
    if (!row) throw new UserError('Assessment not found.');
    return toAssessment(row);
  }

  create(courseId: unknown, title: unknown): Assessment {
    const course = this.courses.get(courseId);
    const id = newId();
    const now = nowIso();
    const categories = this.ctx.db.all<{ id: string }>('SELECT id FROM assessment_categories WHERE builtin = 1 ORDER BY id');
    const weights: CategoryWeight[] = categories.map((c) => ({ categoryId: c.id, enabled: true, weight: Math.floor(100 / Math.max(1, categories.length)) }));
    if (weights.length > 0) weights[0].weight += 100 - weights.reduce((s, w) => s + w.weight, 0);
    this.ctx.db.run(
      'INSERT INTO assessments (id, course_id, title, type, duration_minutes, total_score, passing_score, status, scoring_method, category_weights, question_ids, shuffle, created_at, updated_at) ' +
        "VALUES (:id, :c, :t, 'quiz', 60, 100, 60, 'draft', 'weight', :w, '[]', 0, :now, :now)",
      { id, c: course.id, t: requireText(title, 'Title', 1, LIMITS.titleMax), w: JSON.stringify(weights), now }
    );
    audit(this.ctx, 'create', 'assessment', id);
    return this.get(id);
  }

  update(id: unknown, patch: unknown): Assessment {
    const a = this.get(id);
    const p = requireObject(patch, 'assessment');
    const n = Object.assign({}, a);
    if (p.title !== undefined) n.title = requireText(p.title, 'Title', 1, LIMITS.titleMax);
    if (p.type !== undefined) n.type = requireOneOf<AssessmentType>(p.type, TYPES, 'assessment type');
    if (p.durationMinutes !== undefined) n.durationMinutes = Math.floor(requireNumber(p.durationMinutes, 'Duration', 0, 1440));
    if (p.totalScore !== undefined) n.totalScore = requireNumber(p.totalScore, 'Total score', 1, 100000);
    if (p.passingScore !== undefined) n.passingScore = requireNumber(p.passingScore, 'Passing score', 0, 100000);
    if (p.status !== undefined) n.status = requireOneOf(p.status, ['draft', 'published'], 'status') as Assessment['status'];
    if (p.scoringMethod !== undefined) n.scoringMethod = requireOneOf<ScoringMethod>(p.scoringMethod, ['weight', 'category', 'comprehensive'], 'scoring method');
    if (p.shuffleQuestions !== undefined) n.shuffleQuestions = requireBool(p.shuffleQuestions, 'shuffle');
    if (p.categoryWeights !== undefined) {
      if (!Array.isArray(p.categoryWeights) || p.categoryWeights.length > 100) throw new UserError('Invalid category weights.');
      n.categoryWeights = p.categoryWeights.map((w) => {
        const o = requireObject(w, 'category weight');
        return {
          categoryId: requireId(o.categoryId, 'category'),
          enabled: requireBool(o.enabled, 'enabled'),
          weight: requireNumber(o.weight, 'Category weight', 0, 100)
        };
      });
    }
    if (p.questionIds !== undefined) {
      const ids = requireIds(p.questionIds, 'questions', 2000);
      const valid = new Set(
        this.ctx.db
          .all<{ id: string }>(
            'SELECT q.id FROM questions q JOIN sections s ON s.id = q.section_id JOIN chapters c ON c.id = s.chapter_id WHERE c.course_id = :c',
            { c: a.courseId }
          )
          .map((r) => r.id)
      );
      n.questionIds = ids.filter((qid, i) => valid.has(qid) && ids.indexOf(qid) === i);
    }
    if (n.passingScore > n.totalScore) throw new UserError('Passing score cannot exceed the total score.');
    this.ctx.db.run(
      'UPDATE assessments SET title = :title, type = :type, duration_minutes = :dur, total_score = :total, passing_score = :pass, status = :status, ' +
        'scoring_method = :method, category_weights = :weights, question_ids = :qids, shuffle = :shuffle, updated_at = :now WHERE id = :id',
      {
        id: a.id,
        title: n.title,
        type: n.type,
        dur: n.durationMinutes,
        total: n.totalScore,
        pass: n.passingScore,
        status: n.status,
        method: n.scoringMethod,
        weights: JSON.stringify(n.categoryWeights),
        qids: JSON.stringify(n.questionIds),
        shuffle: n.shuffleQuestions,
        now: nowIso()
      }
    );
    audit(this.ctx, 'update', 'assessment', a.id);
    return this.get(a.id);
  }

  duplicate(id: unknown): Assessment {
    const a = this.get(id);
    const copy = this.create(a.courseId, (a.title + ' (copy)').slice(0, LIMITS.titleMax));
    return this.update(copy.id, {
      type: a.type,
      durationMinutes: a.durationMinutes,
      totalScore: a.totalScore,
      passingScore: a.passingScore,
      scoringMethod: a.scoringMethod,
      categoryWeights: a.categoryWeights,
      questionIds: a.questionIds,
      shuffleQuestions: a.shuffleQuestions
    });
  }

  remove(id: unknown): void {
    const a = this.get(id);
    this.ctx.db.run('DELETE FROM assessments WHERE id = :id', { id: a.id });
    audit(this.ctx, 'delete', 'assessment', a.id, a.title);
  }
}
