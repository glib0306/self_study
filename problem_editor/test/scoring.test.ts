import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { Assessment, Question, QuestionSpec } from '../shared/domain';
import { QuestionResponse, scoreAssessment, scoreExam, scoreQuestion } from '../shared/scoring';
import { blankIdsInTemplate, validateQuestion } from '../shared/validation';

interface Case {
  name: string;
  spec: QuestionSpec;
  scoringMode: 'all_or_nothing' | 'partial';
  weight: number;
  response: QuestionResponse;
  expectedEarned: number;
}

function question(spec: QuestionSpec, scoringMode: Case['scoringMode'], weight: number, id = 'q1', categoryId: string | null = 'cat-math'): Question {
  return {
    id,
    sectionId: 's1',
    type: spec.type,
    title: 'Q',
    description: '',
    content: { type: 'doc' },
    weight,
    categoryId,
    difficulty: 'medium',
    scoringMode,
    relatedSectionIds: ['s1'],
    tags: [],
    spec,
    position: 0,
    createdAt: '',
    updatedAt: ''
  };
}

// Shared fixtures: the Android Learning Browser's Java scoring must pass the same cases.
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'scoring-cases.json'), 'utf8')) as Case[];

describe('scoring engine (shared fixtures)', () => {
  cases.forEach((c) => {
    it(c.name, () => {
      const result = scoreQuestion(question(c.spec, c.scoringMode, c.weight), c.response);
      assert.strictEqual(result.earned, c.expectedEarned);
    });
  });
});

describe('exam and assessment scoring', () => {
  const sc: QuestionSpec = { type: 'single_choice', options: [{ id: 'a', text: 'A', imageAssetId: null }, { id: 'b', text: 'B', imageAssetId: null }], correctOptionId: 'a', shuffle: false };
  const qs = [question(sc, 'all_or_nothing', 10, 'q1', 'cat-math'), question(sc, 'all_or_nothing', 30, 'q2', 'cat-theory')];
  const responses: Record<string, QuestionResponse> = { q1: { type: 'single_choice', optionId: 'a' }, q2: { type: 'single_choice', optionId: 'b' } };
  const categories = [
    { id: 'cat-math', name: 'Mathematical Talent', description: '', builtin: true },
    { id: 'cat-theory', name: 'Theoretical Ability', description: '', builtin: true }
  ];

  it('totals, percent and strong/weak areas', () => {
    const r = scoreExam(qs, responses, categories, { s1: 'Section 1' });
    assert.strictEqual(r.totalEarned, 10);
    assert.strictEqual(r.totalMax, 40);
    assert.strictEqual(r.percent, 25);
    assert.deepStrictEqual(r.strongAreas, ['Mathematical Talent']);
    assert.deepStrictEqual(r.weakAreas, ['Theoretical Ability']);
    assert.deepStrictEqual(r.sectionsToReview, ['Section 1']);
  });

  it('category and comprehensive methods', () => {
    const a: Assessment = {
      id: 'a1', courseId: 'c', title: 'Exam', type: 'quiz', durationMinutes: 10, totalScore: 200, passingScore: 100, status: 'draft',
      scoringMethod: 'category',
      categoryWeights: [{ categoryId: 'cat-math', enabled: true, weight: 50 }, { categoryId: 'cat-theory', enabled: true, weight: 50 }],
      questionIds: ['q1', 'q2'], shuffleQuestions: false, createdAt: '', updatedAt: ''
    };
    const byCategory = scoreAssessment(a, qs, responses, categories, {});
    assert.strictEqual(byCategory.methodPercent, 50);
    assert.strictEqual(byCategory.scaledScore, 100);
    assert.strictEqual(byCategory.passed, true);
    const comp = scoreAssessment(Object.assign({}, a, { scoringMethod: 'comprehensive' as const }), qs, responses, categories, {});
    assert.strictEqual(comp.methodPercent, 37.5);
    assert.strictEqual(comp.passed, false);
  });
});

describe('question validation', () => {
  it('finds blanks in templates', () => {
    assert.deepStrictEqual(blankIdsInTemplate('a [[1]] b [[x_2]]'), ['1', 'x_2']);
  });
  it('rejects a single choice question without a correct option', () => {
    const q = question({ type: 'single_choice', options: [{ id: 'a', text: 'A', imageAssetId: null }, { id: 'b', text: 'B', imageAssetId: null }], correctOptionId: null, shuffle: false }, 'all_or_nothing', 1);
    assert.ok(validateQuestion(q).some((e) => /correct/.test(e)));
  });
  it('rejects a figure question without regions', () => {
    const q = question({ type: 'figure_selection', imageAssetId: 'img', regions: [] }, 'all_or_nothing', 1);
    assert.ok(validateQuestion(q).length > 0);
  });
});
