/**
 * Course > Chapter > Section CRUD (SRS 3.2), the course tree, section documents
 * with revision history, and course statistics.
 */
import {
  Chapter,
  Course,
  CourseNode,
  CourseStatus,
  emptyDoc,
  MaterialKind,
  QUESTION_TYPES,
  QuestionType,
  Section,
  SectionRevision
} from '../../shared/domain';
import {
  boundedJson,
  newId,
  nowIso,
  optionalId,
  optionalText,
  parseJson,
  requireId,
  requireIndex,
  requireObject,
  requireOneOf,
  requireStringList,
  requireText,
  UserError
} from '../util/common';
import { LIMITS } from '../../shared/validation';
import { audit, Ctx, currentUsername } from './context';
import { sanitizeDoc, sanitizeTags } from './sanitize';

type CourseRow = Omit<Course, 'objectives'> & { objectives: string };
type SectionRow = Omit<Section, 'doc' | 'tags'> & { doc: string; tags: string };

const COURSE_COLUMNS =
  'id, code, title, description, author, objectives, language, cover_asset_id AS coverAssetId, status, version_label AS versionLabel, created_at AS createdAt, updated_at AS updatedAt, published_at AS publishedAt';
const CHAPTER_COLUMNS = 'id, course_id AS courseId, title, position, created_at AS createdAt, updated_at AS updatedAt';
const SECTION_COLUMNS = 'id, chapter_id AS chapterId, title, position, doc, tags, created_at AS createdAt, updated_at AS updatedAt';

const MAX_REVISIONS = 30;

export interface CourseStats {
  chapters: number;
  sections: number;
  materials: number;
  questions: number;
  assessments: number;
  packages: number;
}

export interface DashboardStats {
  courses: number;
  chapters: number;
  sections: number;
  questions: number;
  assessments: number;
  courseStatus: Record<CourseStatus, number>;
  questionTypes: Record<QuestionType, number>;
}

function toCourse(row: CourseRow): Course {
  return Object.assign({}, row, { objectives: parseJson<string[]>(row.objectives, []) });
}

function toSection(row: SectionRow): Section {
  return Object.assign({}, row, { doc: parseJson(row.doc, emptyDoc()), tags: parseJson<string[]>(row.tags, []) });
}

const VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** Moves a row to (parent, index) and renumbers the affected sibling lists. */
function reorder(ctx: Ctx, table: 'chapters' | 'sections' | 'materials' | 'questions', parentCol: string, id: string, parentId: string, index: number): void {
  const row = ctx.db.get<{ parent: string }>('SELECT ' + parentCol + ' AS parent FROM ' + table + ' WHERE id = :id', { id });
  if (!row) throw new UserError('Item not found.');
  ctx.db.tx(() => {
    const siblings = ctx.db
      .all<{ id: string }>('SELECT id FROM ' + table + ' WHERE ' + parentCol + ' = :p AND id <> :id ORDER BY position', { p: parentId, id })
      .map((r) => r.id);
    siblings.splice(Math.min(index, siblings.length), 0, id);
    ctx.db.run('UPDATE ' + table + ' SET ' + parentCol + ' = :p, updated_at = :now WHERE id = :id', { p: parentId, id, now: nowIso() });
    siblings.forEach((sid, i) => ctx.db.run('UPDATE ' + table + ' SET position = :i WHERE id = :id', { i, id: sid }));
    if (row.parent !== parentId) {
      ctx.db
        .all<{ id: string }>('SELECT id FROM ' + table + ' WHERE ' + parentCol + ' = :p ORDER BY position', { p: row.parent })
        .forEach((r, i) => ctx.db.run('UPDATE ' + table + ' SET position = :i WHERE id = :id', { i, id: r.id }));
    }
  });
}

export { reorder };

export function nextPosition(ctx: Ctx, table: string, parentCol: string, parentId: string): number {
  return Number(ctx.db.scalar('SELECT COALESCE(MAX(position), -1) + 1 FROM ' + table + ' WHERE ' + parentCol + ' = :p', { p: parentId }));
}

export class CourseService {
  constructor(private ctx: Ctx) {}

  /* ---------------- courses ---------------- */

  list(): Course[] {
    return this.ctx.db.all<CourseRow>('SELECT ' + COURSE_COLUMNS + ' FROM courses ORDER BY updated_at DESC').map(toCourse);
  }

  get(id: unknown): Course {
    const row = this.ctx.db.get<CourseRow>('SELECT ' + COURSE_COLUMNS + ' FROM courses WHERE id = :id', { id: requireId(id) });
    if (!row) throw new UserError('Course not found.');
    return toCourse(row);
  }

  create(input: unknown): Course {
    const data = requireObject(input, 'course');
    const id = newId();
    const now = nowIso();
    const user = this.ctx.session.user;
    this.ctx.db.run(
      'INSERT INTO courses (id, code, title, description, author, objectives, language, status, version_label, created_at, updated_at) ' +
        "VALUES (:id, :code, :title, :description, :author, '[]', :language, 'draft', '1.0.0', :now, :now)",
      {
        id,
        code: optionalText(data.code, 'Course code', 30).trim(),
        title: requireText(data.title, 'Course title', 1, LIMITS.titleMax),
        description: optionalText(data.description, 'Description', LIMITS.descriptionMax),
        author: optionalText(data.author, 'Author', 80).trim() || (user ? user.displayName : ''),
        language: typeof data.language === 'string' && data.language ? data.language.slice(0, 10) : 'en',
        now
      }
    );
    audit(this.ctx, 'create', 'course', id);
    return this.get(id);
  }

  update(id: unknown, patch: unknown): Course {
    const course = this.get(id);
    const p = requireObject(patch, 'course');
    const next = Object.assign({}, course);
    if (p.title !== undefined) next.title = requireText(p.title, 'Course title', 1, LIMITS.titleMax);
    if (p.code !== undefined) next.code = optionalText(p.code, 'Course code', 30).trim();
    if (p.description !== undefined) next.description = optionalText(p.description, 'Description', LIMITS.descriptionMax);
    if (p.author !== undefined) next.author = optionalText(p.author, 'Author', 80).trim();
    if (p.objectives !== undefined) next.objectives = requireStringList(p.objectives, 'objectives', 30, 300).map((o) => o.trim()).filter((o) => o !== '');
    if (p.language !== undefined) next.language = requireText(p.language, 'Language', 2, 10);
    if (p.coverAssetId !== undefined) next.coverAssetId = optionalId(p.coverAssetId, 'cover image');
    if (p.status !== undefined) next.status = requireOneOf<CourseStatus>(p.status, ['draft', 'in_progress', 'ready', 'published'], 'status');
    if (p.versionLabel !== undefined) {
      const v = requireText(p.versionLabel, 'Version', 5, 14).replace(/^v/i, '');
      if (!VERSION_PATTERN.test(v)) throw new UserError('Version must look like 1.0.0.');
      next.versionLabel = v;
    }
    this.ctx.db.run(
      'UPDATE courses SET title = :title, code = :code, description = :description, author = :author, objectives = :objectives, ' +
        'language = :language, cover_asset_id = :cover, status = :status, version_label = :version, updated_at = :now WHERE id = :id',
      {
        id: course.id,
        title: next.title,
        code: next.code,
        description: next.description,
        author: next.author,
        objectives: JSON.stringify(next.objectives),
        language: next.language,
        cover: next.coverAssetId,
        status: next.status,
        version: next.versionLabel,
        now: nowIso()
      }
    );
    audit(this.ctx, 'update', 'course', course.id);
    return this.get(course.id);
  }

  remove(id: unknown): void {
    const course = this.get(id);
    this.ctx.db.run('DELETE FROM courses WHERE id = :id', { id: course.id });
    audit(this.ctx, 'delete', 'course', course.id, course.title);
  }

  touch(courseId: string): void {
    this.ctx.db.run('UPDATE courses SET updated_at = :now WHERE id = :id', { now: nowIso(), id: courseId });
  }

  stats(id: unknown): CourseStats {
    const courseId = requireId(id);
    const q = (sql: string) => Number(this.ctx.db.scalar(sql, { id: courseId }) || 0);
    return {
      chapters: q('SELECT COUNT(*) FROM chapters WHERE course_id = :id'),
      sections: q('SELECT COUNT(*) FROM sections s JOIN chapters c ON c.id = s.chapter_id WHERE c.course_id = :id'),
      materials: q(
        'SELECT COUNT(*) FROM materials m JOIN sections s ON s.id = m.section_id JOIN chapters c ON c.id = s.chapter_id WHERE c.course_id = :id'
      ),
      questions: q(
        'SELECT COUNT(*) FROM questions x JOIN sections s ON s.id = x.section_id JOIN chapters c ON c.id = s.chapter_id WHERE c.course_id = :id'
      ),
      assessments: q('SELECT COUNT(*) FROM assessments WHERE course_id = :id'),
      packages: q('SELECT COUNT(*) FROM packages WHERE course_id = :id')
    };
  }

  dashboard(): DashboardStats {
    const n = (sql: string) => Number(this.ctx.db.scalar(sql) || 0);
    const courseStatus: Record<CourseStatus, number> = { draft: 0, in_progress: 0, ready: 0, published: 0 };
    this.ctx.db
      .all<{ status: CourseStatus; n: number }>('SELECT status, COUNT(*) AS n FROM courses GROUP BY status')
      .forEach((r) => (courseStatus[r.status] = r.n));
    const questionTypes = {} as Record<QuestionType, number>;
    QUESTION_TYPES.forEach((t) => (questionTypes[t.type] = 0));
    this.ctx.db
      .all<{ type: QuestionType; n: number }>('SELECT type, COUNT(*) AS n FROM questions GROUP BY type')
      .forEach((r) => (questionTypes[r.type] = r.n));
    return {
      courses: n('SELECT COUNT(*) FROM courses'),
      chapters: n('SELECT COUNT(*) FROM chapters'),
      sections: n('SELECT COUNT(*) FROM sections'),
      questions: n('SELECT COUNT(*) FROM questions'),
      assessments: n('SELECT COUNT(*) FROM assessments'),
      courseStatus,
      questionTypes
    };
  }

  /** Course > chapter > section tree with material summaries (SRS 9: left sidebar). */
  tree(): CourseNode[] {
    const db = this.ctx.db;
    const courses = db.all<{ id: string; title: string; status: CourseStatus }>('SELECT id, title, status FROM courses ORDER BY title COLLATE NOCASE');
    const chapters = db.all<{ id: string; courseId: string; title: string }>('SELECT id, course_id AS courseId, title FROM chapters ORDER BY position');
    const sections = db.all<{ id: string; chapterId: string; title: string }>('SELECT id, chapter_id AS chapterId, title FROM sections ORDER BY position');
    const materials = db.all<{ id: string; sectionId: string; kind: MaterialKind; title: string }>(
      'SELECT id, section_id AS sectionId, kind, title FROM materials ORDER BY position'
    );
    const qCounts = new Map<string, number>();
    db.all<{ sectionId: string; n: number }>('SELECT section_id AS sectionId, COUNT(*) AS n FROM questions GROUP BY section_id').forEach((r) =>
      qCounts.set(r.sectionId, r.n)
    );
    return courses.map((c) => ({
      id: c.id,
      title: c.title,
      status: c.status,
      chapters: chapters
        .filter((ch) => ch.courseId === c.id)
        .map((ch) => ({
          id: ch.id,
          title: ch.title,
          sections: sections
            .filter((s) => s.chapterId === ch.id)
            .map((s) => ({
              id: s.id,
              title: s.title,
              questionCount: qCounts.get(s.id) || 0,
              materials: materials.filter((m) => m.sectionId === s.id).map((m) => ({ id: m.id, kind: m.kind, title: m.title }))
            }))
        }))
    }));
  }

  /* ---------------- chapters ---------------- */

  getChapter(id: unknown): Chapter {
    const row = this.ctx.db.get<Chapter>('SELECT ' + CHAPTER_COLUMNS + ' FROM chapters WHERE id = :id', { id: requireId(id) });
    if (!row) throw new UserError('Chapter not found.');
    return row;
  }

  listChapters(courseId: unknown): Chapter[] {
    return this.ctx.db.all<Chapter>('SELECT ' + CHAPTER_COLUMNS + ' FROM chapters WHERE course_id = :id ORDER BY position', { id: requireId(courseId) });
  }

  createChapter(courseId: unknown, title: unknown): Chapter {
    const course = this.get(courseId);
    const id = newId();
    const now = nowIso();
    this.ctx.db.run('INSERT INTO chapters (id, course_id, title, position, created_at, updated_at) VALUES (:id, :c, :t, :p, :now, :now)', {
      id,
      c: course.id,
      t: requireText(title, 'Chapter title', 1, LIMITS.titleMax),
      p: nextPosition(this.ctx, 'chapters', 'course_id', course.id),
      now
    });
    this.touch(course.id);
    audit(this.ctx, 'create', 'chapter', id);
    return this.getChapter(id);
  }

  renameChapter(id: unknown, title: unknown): Chapter {
    const ch = this.getChapter(id);
    this.ctx.db.run('UPDATE chapters SET title = :t, updated_at = :now WHERE id = :id', {
      t: requireText(title, 'Chapter title', 1, LIMITS.titleMax),
      now: nowIso(),
      id: ch.id
    });
    this.touch(ch.courseId);
    return this.getChapter(ch.id);
  }

  removeChapter(id: unknown): void {
    const ch = this.getChapter(id);
    this.ctx.db.run('DELETE FROM chapters WHERE id = :id', { id: ch.id });
    this.touch(ch.courseId);
    audit(this.ctx, 'delete', 'chapter', ch.id, ch.title);
  }

  moveChapter(id: unknown, targetCourseId: unknown, index: unknown): void {
    const ch = this.getChapter(id);
    const target = this.get(targetCourseId);
    reorder(this.ctx, 'chapters', 'course_id', ch.id, target.id, requireIndex(index));
    this.touch(target.id);
  }

  /* ---------------- sections ---------------- */

  getSection(id: unknown): Section {
    const row = this.ctx.db.get<SectionRow>('SELECT ' + SECTION_COLUMNS + ' FROM sections WHERE id = :id', { id: requireId(id) });
    if (!row) throw new UserError('Section not found.');
    return toSection(row);
  }

  courseIdOfSection(sectionId: string): string {
    const r = this.ctx.db.get<{ courseId: string }>(
      'SELECT c.course_id AS courseId FROM sections s JOIN chapters c ON c.id = s.chapter_id WHERE s.id = :id',
      { id: sectionId }
    );
    if (!r) throw new UserError('Section not found.');
    return r.courseId;
  }

  /** All sections of a course in reading order, with chapter titles. */
  listSections(courseId: unknown): Array<{ id: string; title: string; chapterId: string; chapterTitle: string }> {
    return this.ctx.db.all(
      'SELECT s.id, s.title, s.chapter_id AS chapterId, c.title AS chapterTitle FROM sections s JOIN chapters c ON c.id = s.chapter_id ' +
        'WHERE c.course_id = :id ORDER BY c.position, s.position',
      { id: requireId(courseId) }
    );
  }

  createSection(chapterId: unknown, title: unknown): Section {
    const ch = this.getChapter(chapterId);
    const id = newId();
    const now = nowIso();
    const t = requireText(title, 'Section title', 1, LIMITS.titleMax);
    const doc = { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] }, { type: 'paragraph' }] };
    this.ctx.db.run(
      "INSERT INTO sections (id, chapter_id, title, position, doc, tags, created_at, updated_at) VALUES (:id, :c, :t, :p, :doc, '[]', :now, :now)",
      { id, c: ch.id, t, p: nextPosition(this.ctx, 'sections', 'chapter_id', ch.id), doc: JSON.stringify(doc), now }
    );
    this.touch(ch.courseId);
    audit(this.ctx, 'create', 'section', id);
    return this.getSection(id);
  }

  updateSection(id: unknown, patch: unknown): Section {
    const section = this.getSection(id);
    const p = requireObject(patch, 'section');
    const title = p.title !== undefined ? requireText(p.title, 'Section title', 1, LIMITS.titleMax) : section.title;
    const doc = p.doc !== undefined ? boundedJson(sanitizeDoc(p.doc), 'Document', LIMITS.docMaxBytes) : JSON.stringify(section.doc);
    const tags = p.tags !== undefined ? JSON.stringify(sanitizeTags(p.tags)) : JSON.stringify(section.tags);
    this.ctx.db.run('UPDATE sections SET title = :t, doc = :doc, tags = :tags, updated_at = :now WHERE id = :id', {
      t: title,
      doc,
      tags,
      now: nowIso(),
      id: section.id
    });
    this.touch(this.courseIdOfSection(section.id));
    return this.getSection(section.id);
  }

  removeSection(id: unknown): void {
    const s = this.getSection(id);
    const courseId = this.courseIdOfSection(s.id);
    this.ctx.db.run('DELETE FROM sections WHERE id = :id', { id: s.id });
    this.touch(courseId);
    audit(this.ctx, 'delete', 'section', s.id, s.title);
  }

  moveSection(id: unknown, targetChapterId: unknown, index: unknown): void {
    const s = this.getSection(id);
    const target = this.getChapter(targetChapterId);
    reorder(this.ctx, 'sections', 'chapter_id', s.id, target.id, requireIndex(index));
    this.touch(target.courseId);
  }

  /* ---------------- revisions (Version & History) ---------------- */

  /** Stores a revision if the document changed since the last one. */
  saveRevision(sectionId: unknown): SectionRevision | null {
    const s = this.getSection(sectionId);
    const doc = JSON.stringify(s.doc);
    const last = this.ctx.db.get<{ doc: string; title: string }>(
      'SELECT doc, title FROM section_revisions WHERE section_id = :id ORDER BY saved_at DESC LIMIT 1',
      { id: s.id }
    );
    if (last && last.doc === doc && last.title === s.title) return null;
    const id = newId();
    this.ctx.db.tx(() => {
      this.ctx.db.run('INSERT INTO section_revisions (id, section_id, title, doc, saved_at, saved_by) VALUES (:id, :s, :t, :d, :at, :by)', {
        id,
        s: s.id,
        t: s.title,
        d: doc,
        at: nowIso(),
        by: currentUsername(this.ctx)
      });
      this.ctx.db.run(
        'DELETE FROM section_revisions WHERE section_id = :s AND id NOT IN (SELECT id FROM section_revisions WHERE section_id = :s ORDER BY saved_at DESC LIMIT ' +
          MAX_REVISIONS +
          ')',
        { s: s.id }
      );
    });
    return this.listRevisions(s.id)[0];
  }

  listRevisions(sectionId: unknown): SectionRevision[] {
    return this.ctx.db.all<SectionRevision>(
      'SELECT id, section_id AS sectionId, title, saved_at AS savedAt, saved_by AS savedBy, length(doc) AS sizeBytes FROM section_revisions WHERE section_id = :id ORDER BY saved_at DESC',
      { id: requireId(sectionId) }
    );
  }

  restoreRevision(revisionId: unknown): Section {
    const rev = this.ctx.db.get<{ sectionId: string; doc: string; title: string }>(
      'SELECT section_id AS sectionId, doc, title FROM section_revisions WHERE id = :id',
      { id: requireId(revisionId) }
    );
    if (!rev) throw new UserError('Revision not found.');
    this.saveRevision(rev.sectionId);
    this.ctx.db.run('UPDATE sections SET doc = :d, title = :t, updated_at = :now WHERE id = :id', {
      d: rev.doc,
      t: rev.title,
      now: nowIso(),
      id: rev.sectionId
    });
    audit(this.ctx, 'restore_revision', 'section', rev.sectionId);
    return this.getSection(rev.sectionId);
  }
}
