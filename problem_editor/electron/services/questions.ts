/**
 * Examination questions (SRS 4.1, 4.2), assessment categories (4.3) and the
 * question bank import/export.
 */
import * as fs from 'fs';
import {
  AssessmentCategory,
  BUILTIN_CATEGORIES,
  defaultQuestionSpec,
  Difficulty,
  emptyDoc,
  Question,
  QUESTION_TYPES,
  QuestionType,
  ScoringMode
} from '../../shared/domain';
import { LIMITS } from '../../shared/validation';
import {
  boundedJson,
  newId,
  nowIso,
  optionalId,
  optionalText,
  parseJson,
  requireId,
  requireIds,
  requireIndex,
  requireNumber,
  requireObject,
  requireOneOf,
  requireText,
  safeFileName,
  UserError
} from '../util/common';
import { audit, Ctx } from './context';
import { CourseService, nextPosition, reorder } from './courses';
import { sanitizeDoc, sanitizeSpec, sanitizeTags } from './sanitize';

type QuestionRow = Omit<Question, 'content' | 'spec' | 'tags' | 'relatedSectionIds'> & {
  content: string;
  spec: string;
  tags: string;
  related: string | null;
};

const COLUMNS =
  'q.id, q.section_id AS sectionId, q.type, q.title, q.description, q.content, q.weight, q.category_id AS categoryId, q.difficulty, ' +
  'q.scoring_mode AS scoringMode, q.tags, q.spec, q.position, q.created_at AS createdAt, q.updated_at AS updatedAt, ' +
  '(SELECT group_concat(section_id) FROM question_sections qs WHERE qs.question_id = q.id) AS related';

const TYPES = QUESTION_TYPES.map((t) => t.type);

function toQuestion(row: QuestionRow): Question {
  const related = row.related ? row.related.split(',') : [];
  return {
    id: row.id,
    sectionId: row.sectionId,
    type: row.type,
    title: row.title,
    description: row.description,
    content: parseJson(row.content, emptyDoc()),
    weight: row.weight,
    categoryId: row.categoryId,
    difficulty: row.difficulty,
    scoringMode: row.scoringMode,
    tags: parseJson<string[]>(row.tags, []),
    relatedSectionIds: related.length > 0 ? related : [row.sectionId],
    spec: parseJson(row.spec, defaultQuestionSpec(row.type, newId)),
    position: row.position,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

export interface QuestionFilter {
  courseId?: string | null;
  chapterId?: string | null;
  sectionId?: string | null;
  type?: QuestionType | null;
  categoryId?: string | null;
  difficulty?: Difficulty | null;
  search?: string;
}

interface QuestionExportFile {
  format: 'slsp-questions';
  formatVersion: 1;
  exportedAt: string;
  questions: Question[];
}

export class QuestionService {
  constructor(private ctx: Ctx, private courses: CourseService) {}

  get(id: unknown): Question {
    const row = this.ctx.db.get<QuestionRow>('SELECT ' + COLUMNS + ' FROM questions q WHERE q.id = :id', { id: requireId(id) });
    if (!row) throw new UserError('Question not found.');
    return toQuestion(row);
  }

  list(filter: unknown): Question[] {
    const f = (filter || {}) as QuestionFilter;
    const where: string[] = [];
    const params: Record<string, string> = {};
    if (f.courseId) {
      where.push('c.course_id = :course');
      params.course = requireId(f.courseId);
    }
    if (f.chapterId) {
      where.push('c.id = :chapter');
      params.chapter = requireId(f.chapterId);
    }
    if (f.sectionId) {
      where.push('q.section_id = :section');
      params.section = requireId(f.sectionId);
    }
    if (f.type) {
      where.push('q.type = :type');
      params.type = requireOneOf(f.type, TYPES, 'type');
    }
    if (f.categoryId) {
      where.push('q.category_id = :category');
      params.category = requireId(f.categoryId);
    }
    if (f.difficulty) {
      where.push('q.difficulty = :difficulty');
      params.difficulty = requireOneOf(f.difficulty, ['easy', 'medium', 'hard'], 'difficulty');
    }
    if (f.search && typeof f.search === 'string' && f.search.trim()) {
      where.push("(q.title LIKE :search ESCAPE '\\' OR q.description LIKE :search ESCAPE '\\' OR q.tags LIKE :search ESCAPE '\\')");
      params.search = '%' + f.search.trim().slice(0, 100).replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    }
    const sql =
      'SELECT ' +
      COLUMNS +
      ' FROM questions q JOIN sections s ON s.id = q.section_id JOIN chapters c ON c.id = s.chapter_id' +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') +
      ' ORDER BY c.position, s.position, q.position';
    return this.ctx.db.all<QuestionRow>(sql, params).map(toQuestion);
  }

  create(sectionId: unknown, type: unknown, title?: unknown): Question {
    const section = this.courses.getSection(sectionId);
    const t = requireOneOf<QuestionType>(type, TYPES, 'question type');
    const label = (QUESTION_TYPES.find((x) => x.type === t) || { label: 'Question' }).label;
    const id = newId();
    const now = nowIso();
    this.ctx.db.tx(() => {
      this.ctx.db.run(
        'INSERT INTO questions (id, section_id, type, title, description, content, weight, category_id, difficulty, scoring_mode, tags, spec, position, created_at, updated_at) ' +
          "VALUES (:id, :s, :type, :title, '', :content, 10, NULL, 'medium', 'all_or_nothing', '[]', :spec, :p, :now, :now)",
        {
          id,
          s: section.id,
          type: t,
          title: title === undefined ? 'New ' + label + ' question' : requireText(title, 'Title', 1, LIMITS.titleMax),
          content: JSON.stringify(emptyDoc()),
          spec: JSON.stringify(defaultQuestionSpec(t, newId)),
          p: nextPosition(this.ctx, 'questions', 'section_id', section.id),
          now
        }
      );
      this.ctx.db.run('INSERT INTO question_sections (question_id, section_id) VALUES (:q, :s)', { q: id, s: section.id });
    });
    audit(this.ctx, 'create', 'question', id, t);
    return this.get(id);
  }

  update(id: unknown, patch: unknown): Question {
    const q = this.get(id);
    const p = requireObject(patch, 'question');
    const next = Object.assign({}, q);
    if (p.title !== undefined) next.title = requireText(p.title, 'Title', 1, LIMITS.titleMax);
    if (p.description !== undefined) next.description = optionalText(p.description, 'Description', LIMITS.descriptionMax);
    if (p.content !== undefined) next.content = sanitizeDoc(p.content);
    if (p.weight !== undefined) next.weight = requireNumber(p.weight, 'Score weight', 0.01, LIMITS.maxWeight);
    if (p.categoryId !== undefined) {
      next.categoryId = optionalId(p.categoryId, 'category');
      if (next.categoryId && !this.ctx.db.scalar('SELECT 1 FROM assessment_categories WHERE id = :id', { id: next.categoryId }))
        throw new UserError('Unknown assessment category.');
    }
    if (p.difficulty !== undefined) next.difficulty = requireOneOf<Difficulty>(p.difficulty, ['easy', 'medium', 'hard'], 'difficulty');
    if (p.scoringMode !== undefined) next.scoringMode = requireOneOf<ScoringMode>(p.scoringMode, ['all_or_nothing', 'partial'], 'scoring mode');
    if (p.tags !== undefined) next.tags = sanitizeTags(p.tags);
    if (p.spec !== undefined) next.spec = sanitizeSpec(q.type, p.spec);
    let related = q.relatedSectionIds;
    if (p.relatedSectionIds !== undefined) {
      const courseId = this.courses.courseIdOfSection(q.sectionId);
      related = requireIds(p.relatedSectionIds, 'related sections', 500).filter((sid) => this.courses.courseIdOfSection(sid) === courseId);
      if (related.indexOf(q.sectionId) < 0) related.unshift(q.sectionId);
    }
    this.ctx.db.tx(() => {
      this.ctx.db.run(
        'UPDATE questions SET title = :title, description = :description, content = :content, weight = :weight, category_id = :category, ' +
          'difficulty = :difficulty, scoring_mode = :mode, tags = :tags, spec = :spec, updated_at = :now WHERE id = :id',
        {
          id: q.id,
          title: next.title,
          description: next.description,
          content: boundedJson(next.content, 'Question content', LIMITS.docMaxBytes),
          weight: next.weight,
          category: next.categoryId,
          difficulty: next.difficulty,
          mode: next.scoringMode,
          tags: JSON.stringify(next.tags),
          spec: boundedJson(next.spec, 'Question configuration', LIMITS.docMaxBytes),
          now: nowIso()
        }
      );
      this.ctx.db.run('DELETE FROM question_sections WHERE question_id = :q', { q: q.id });
      related.forEach((sid) => this.ctx.db.run('INSERT OR IGNORE INTO question_sections (question_id, section_id) VALUES (:q, :s)', { q: q.id, s: sid }));
    });
    return this.get(q.id);
  }

  duplicate(id: unknown): Question {
    const q = this.get(id);
    const copy = this.create(q.sectionId, q.type, (q.title + ' (copy)').slice(0, LIMITS.titleMax));
    return this.update(copy.id, {
      description: q.description,
      content: q.content,
      weight: q.weight,
      categoryId: q.categoryId,
      difficulty: q.difficulty,
      scoringMode: q.scoringMode,
      tags: q.tags,
      spec: q.spec,
      relatedSectionIds: q.relatedSectionIds
    });
  }

  remove(id: unknown): void {
    const q = this.get(id);
    this.ctx.db.run('DELETE FROM questions WHERE id = :id', { id: q.id });
    audit(this.ctx, 'delete', 'question', q.id, q.title);
  }

  move(id: unknown, targetSectionId: unknown, index: unknown): void {
    const q = this.get(id);
    const target = this.courses.getSection(targetSectionId);
    if (this.courses.courseIdOfSection(target.id) !== this.courses.courseIdOfSection(q.sectionId))
      throw new UserError('Questions can only be moved within the same course.');
    this.ctx.db.tx(() => {
      reorder(this.ctx, 'questions', 'section_id', q.id, target.id, requireIndex(index));
      this.ctx.db.run('INSERT OR IGNORE INTO question_sections (question_id, section_id) VALUES (:q, :s)', { q: q.id, s: target.id });
    });
  }

  /** Writes the given questions to a JSON question-bank file. */
  async exportToFile(ids: unknown): Promise<string | null> {
    const questions = requireIds(ids, 'questions').map((qid) => this.get(qid));
    if (questions.length === 0) throw new UserError('Select at least one question to export.');
    const target = await this.ctx.dialogs.saveFile({
      title: 'Export questions',
      defaultPath: safeFileName('questions-' + new Date().toISOString().slice(0, 10)) + '.json',
      filters: [{ name: 'Question bank', extensions: ['json'] }]
    });
    if (!target) return null;
    const file: QuestionExportFile = { format: 'slsp-questions', formatVersion: 1, exportedAt: nowIso(), questions };
    fs.writeFileSync(target, JSON.stringify(file, null, 2), 'utf8');
    audit(this.ctx, 'export', 'questions', null, questions.length + ' questions');
    return target;
  }

  /** Imports questions from a question-bank file into a section. */
  async importFromFile(sectionId: unknown): Promise<number> {
    const section = this.courses.getSection(sectionId);
    const files = await this.ctx.dialogs.openFiles({
      title: 'Import questions',
      filters: [{ name: 'Question bank', extensions: ['json'] }],
      multiple: false
    });
    if (files.length === 0) return 0;
    if (fs.statSync(files[0]).size > 50 * 1024 * 1024) throw new UserError('The file is too large.');
    const data = parseJson<QuestionExportFile | null>(fs.readFileSync(files[0], 'utf8'), null);
    if (!data || data.format !== 'slsp-questions' || !Array.isArray(data.questions)) throw new UserError('This is not a question bank file.');
    let count = 0;
    this.ctx.db.tx(() => {
      data.questions.slice(0, 5000).forEach((raw) => {
        const type = requireOneOf<QuestionType>(raw && raw.type, TYPES, 'question type');
        const created = this.create(section.id, type, raw.title);
        const known = (assetId: string | null) => (assetId && this.ctx.db.scalar('SELECT 1 FROM assets WHERE id = :id', { id: assetId }) ? assetId : null);
        const spec = JSON.parse(JSON.stringify(raw.spec), (k, v) =>
          k === 'imageAssetId' || k === 'audioAssetId' ? known(typeof v === 'string' ? v : null) : v
        );
        this.update(created.id, {
          description: raw.description,
          content: raw.content,
          weight: raw.weight,
          categoryId: raw.categoryId && this.ctx.db.scalar('SELECT 1 FROM assessment_categories WHERE id = :id', { id: raw.categoryId }) ? raw.categoryId : null,
          difficulty: raw.difficulty,
          scoringMode: raw.scoringMode,
          tags: raw.tags,
          spec
        });
        count += 1;
      });
    });
    audit(this.ctx, 'import', 'questions', section.id, count + ' questions');
    return count;
  }

  /* ---------------- assessment categories ---------------- */

  seedCategories(): void {
    const now = nowIso();
    BUILTIN_CATEGORIES.forEach((c) =>
      this.ctx.db.run(
        'INSERT OR IGNORE INTO assessment_categories (id, name, description, builtin, created_at) VALUES (:id, :n, :d, 1, :now)',
        { id: c.id, n: c.name, d: c.description, now }
      )
    );
  }

  listCategories(): AssessmentCategory[] {
    return this.ctx.db
      .all<{ id: string; name: string; description: string; builtin: number }>(
        'SELECT id, name, description, builtin FROM assessment_categories ORDER BY builtin DESC, name COLLATE NOCASE'
      )
      .map((r) => ({ id: r.id, name: r.name, description: r.description, builtin: r.builtin === 1 }));
  }

  createCategory(name: unknown, description: unknown): AssessmentCategory {
    const id = newId();
    try {
      this.ctx.db.run('INSERT INTO assessment_categories (id, name, description, builtin, created_at) VALUES (:id, :n, :d, 0, :now)', {
        id,
        n: requireText(name, 'Category name', 1, 100),
        d: optionalText(description, 'Description', 500),
        now: nowIso()
      });
    } catch (e) {
      if (e instanceof UserError) throw e;
      throw new UserError('A category with this name already exists.');
    }
    audit(this.ctx, 'create', 'category', id);
    return this.listCategories().filter((c) => c.id === id)[0];
  }

  updateCategory(id: unknown, name: unknown, description: unknown): AssessmentCategory {
    const catId = requireId(id);
    try {
      this.ctx.db.run('UPDATE assessment_categories SET name = :n, description = :d WHERE id = :id', {
        id: catId,
        n: requireText(name, 'Category name', 1, 100),
        d: optionalText(description, 'Description', 500)
      });
    } catch (e) {
      if (e instanceof UserError) throw e;
      throw new UserError('A category with this name already exists.');
    }
    const found = this.listCategories().filter((c) => c.id === catId)[0];
    if (!found) throw new UserError('Category not found.');
    return found;
  }

  removeCategory(id: unknown): void {
    const catId = requireId(id);
    const row = this.ctx.db.get<{ builtin: number }>('SELECT builtin FROM assessment_categories WHERE id = :id', { id: catId });
    if (!row) throw new UserError('Category not found.');
    if (row.builtin === 1) throw new UserError('Built-in categories cannot be deleted.');
    this.ctx.db.run('DELETE FROM assessment_categories WHERE id = :id', { id: catId });
    audit(this.ctx, 'delete', 'category', catId);
  }
}
