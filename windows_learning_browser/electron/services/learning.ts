/**
 * Learning: course outline, section reading, progress, notes, bookmarks and
 * practice questions (SRS 6.4).
 */
import { CourseOutline, NoteRecord, PracticeOutcome, SectionStatus, SectionView } from '../../shared/browser';
import { Question } from '../../shared/domain';
import { PauChapter, PauCourseDocument, PauSection } from '../../shared/pau';
import { scoreQuestion } from '../../shared/scoring';
import { newId, nowIso, parseJson, requireId, requireText, UserError } from '../util/common';
import { AdaptiveAnswer, buildModel, rankQuestions } from '../../shared/adaptive';
import { activity, Ctx } from './context';
import { LibraryService } from './library';
import { normalizeResponse, toStudentQuestion } from './questionView';
import { practicePoints, ScoreEngine } from './scoreEngine';
import { SettingsService } from './settings';
import { recordProgress } from './syncOutbox';

export function findSection(doc: PauCourseDocument, sectionId: string): { chapter: PauChapter; section: PauSection; index: number; flat: PauSection[] } {
  const flat: PauSection[] = [];
  let found: { chapter: PauChapter; section: PauSection } | null = null;
  doc.chapters.forEach((c) =>
    c.sections.forEach((s) => {
      flat.push(s);
      if (s.id === sectionId) found = { chapter: c, section: s };
    })
  );
  if (!found) throw new UserError('Section not found in this course.');
  const f = found as { chapter: PauChapter; section: PauSection };
  return { chapter: f.chapter, section: f.section, index: flat.indexOf(f.section), flat };
}

export function findQuestion(doc: PauCourseDocument, questionId: string): { question: Question; section: PauSection; chapter: PauChapter } | null {
  for (const c of doc.chapters) for (const s of c.sections) for (const q of s.questions) if (q.id === questionId) return { question: q, section: s, chapter: c };
  return null;
}

export class LearningService {
  constructor(private ctx: Ctx, private library: LibraryService, private score: ScoreEngine, private settings: SettingsService) {}

  private sid(): string {
    if (!this.ctx.student) throw new UserError('Please sign in first.');
    return this.ctx.student.id;
  }

  statuses(courseId: string): Record<string, SectionStatus> {
    const out: Record<string, SectionStatus> = {};
    this.ctx.db
      .all<{ sectionId: string; status: SectionStatus }>('SELECT section_id AS sectionId, status FROM section_progress WHERE student_id = :s AND course_id = :c', { s: this.sid(), c: courseId })
      .forEach((r) => (out[r.sectionId] = r.status));
    return out;
  }

  async outline(courseId: string): Promise<CourseOutline> {
    const doc = await this.library.load(requireId(courseId, 'course'));
    const st = this.statuses(courseId);
    const qCount = (s: PauSection) => s.questions.length;
    const state = this.ctx.db.get<{ last: string | null }>('SELECT last_section_id AS last FROM course_state WHERE student_id = :s AND course_id = :c', { s: this.sid(), c: courseId });
    return {
      courseId,
      title: doc.course.title,
      versionLabel: doc.course.versionLabel,
      chapters: doc.chapters.map((c) => ({
        id: c.id,
        title: c.title,
        sections: c.sections.map((s) => ({ id: s.id, title: s.title, status: st[s.id] || 'not_started', questionCount: qCount(s), materialCount: s.materials.length }))
      })),
      lastSectionId: state ? state.last : null
    };
  }

  /** Opens a section: records the visit and returns its content without answers. */
  async section(courseId: string, sectionId: string): Promise<SectionView> {
    const doc = await this.library.load(requireId(courseId, 'course'));
    const { chapter, section, index, flat } = findSection(doc, requireId(sectionId, 'section'));
    const sid = this.sid();
    const now = nowIso();
    this.score.ensureStarted(sid);
    this.score.requireCanStudy(sid);
    this.ctx.db.tx(() => {
      if (!this.ctx.db.scalar('SELECT 1 FROM section_progress WHERE student_id = :s AND section_id = :x', { s: sid, x: section.id })) {
        this.ctx.db.run('INSERT INTO section_progress (student_id, course_id, section_id, status, first_visited_at) VALUES (:s, :c, :x, :st, :now)', { s: sid, c: courseId, x: section.id, st: 'in_progress', now });
        recordProgress(this.ctx, sid, courseId, section.id, 'in_progress', null);
      }
      const exists = this.ctx.db.scalar('SELECT 1 FROM course_state WHERE student_id = :s AND course_id = :c', { s: sid, c: courseId });
      if (exists)
        this.ctx.db.run('UPDATE course_state SET last_section_id = :x, last_section_title = :st, last_chapter_title = :ct, last_accessed_at = :now WHERE student_id = :s AND course_id = :c', {
          s: sid,
          c: courseId,
          x: section.id,
          st: section.title,
          ct: chapter.title,
          now
        });
      else
        this.ctx.db.run(
          'INSERT INTO course_state (student_id, course_id, last_section_id, last_section_title, last_chapter_title, started_at, last_accessed_at) VALUES (:s, :c, :x, :st, :ct, :now, :now)',
          { s: sid, c: courseId, x: section.id, st: section.title, ct: chapter.title, now }
        );
    });
    const st = this.statuses(courseId);
    const chapterDone = chapter.sections.filter((s) => st[s.id] === 'completed').length;
    const practiced = this.ctx.db.all<{ q: string }>('SELECT DISTINCT question_id AS q FROM practice_attempts WHERE student_id = :s AND section_id = :x', { s: sid, x: section.id }).length;
    const chapterQuestions = new Set<string>();
    chapter.sections.forEach((s) => s.questions.forEach((q) => chapterQuestions.add(q.id)));
    const exam = this.ctx.db.get<{ p: number | null }>(
      "SELECT AVG(percent) AS p FROM exam_attempts WHERE student_id = :s AND course_id = :c AND status = 'submitted'",
      { s: sid, c: courseId }
    );
    const assets: SectionView['assets'] = {};
    section.materials.forEach((m) => {
      const id = m.body.kind === 'media' || m.body.kind === 'attachment' ? m.body.assetId : null;
      const a = id ? doc.assets.find((x) => x.id === id) : null;
      if (a) assets[a.id] = { kind: a.kind, mimeType: a.mimeType, fileName: a.fileName, size: a.size };
    });
    return {
      courseId,
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      sectionId: section.id,
      title: section.title,
      doc: section.doc,
      materials: section.materials.slice().sort((a, b) => a.position - b.position),
      assets,
      ...this.adaptivePractice(doc, courseId, sid, section.questions),
      status: st[section.id] || 'in_progress',
      bookmarked: !!this.ctx.db.scalar('SELECT 1 FROM bookmarks WHERE student_id = :s AND section_id = :x', { s: sid, x: section.id }),
      prevSectionId: index > 0 ? flat[index - 1].id : null,
      nextSectionId: index < flat.length - 1 ? flat[index + 1].id : null,
      index,
      total: flat.length,
      chapterPercent: chapter.sections.length ? Math.round((100 * chapterDone) / chapter.sections.length) : 0,
      chapterSectionsCompleted: chapterDone,
      chapterSectionCount: chapter.sections.length,
      practicesCompleted: practiced,
      practiceCount: section.questions.length,
      assessmentPercent: exam && exam.p != null ? Math.round(exam.p * 10) / 10 : null
    };
  }

  /** Marks a section completed; the first completion earns learning-score points. */
  async complete(courseId: string, sectionId: string): Promise<{ scoreDelta: number }> {
    const doc = await this.library.load(requireId(courseId, 'course'));
    const { section } = findSection(doc, requireId(sectionId, 'section'));
    const sid = this.sid();
    this.score.requireCanStudy(sid);
    // One transaction: progress, its outbox row and the score event are stored together.
    const delta = this.ctx.db.tx(() => {
      const row = this.ctx.db.get<{ status: string }>('SELECT status FROM section_progress WHERE student_id = :s AND section_id = :x', { s: sid, x: section.id });
      if (row && row.status === 'completed') return null;
      const now = nowIso();
      if (row) this.ctx.db.run("UPDATE section_progress SET status = 'completed', completed_at = :now WHERE student_id = :s AND section_id = :x", { s: sid, x: section.id, now });
      else
        this.ctx.db.run("INSERT INTO section_progress (student_id, course_id, section_id, status, first_visited_at, completed_at) VALUES (:s, :c, :x, 'completed', :now, :now)", {
          s: sid,
          c: courseId,
          x: section.id,
          now
        });
      recordProgress(this.ctx, sid, courseId, section.id, 'completed', now);
      return this.score.apply(sid, 'section', this.score.rulesNow().sectionCompleted, courseId, section.id, 'Completed section: ' + section.title);
    });
    if (delta === null) return { scoreDelta: 0 };
    activity(this.ctx, 'section', 'Completed: ' + section.title, doc.course.title);
    return { scoreDelta: delta };
  }

  saveScroll(sectionId: string, value: number): void {
    if (typeof value !== 'number' || !isFinite(value)) return;
    this.ctx.db.run('UPDATE section_progress SET scroll = :v WHERE student_id = :s AND section_id = :x', { v: Math.max(0, Math.min(1, value)), s: this.sid(), x: requireId(sectionId, 'section') });
  }

  scroll(sectionId: string): number {
    const v = this.ctx.db.scalar('SELECT scroll FROM section_progress WHERE student_id = :s AND section_id = :x', { s: this.sid(), x: requireId(sectionId, 'section') });
    return typeof v === 'number' ? v : 0;
  }

  /* ---------------- notes and bookmarks ---------------- */

  async notes(courseId: string, sectionId?: string | null): Promise<NoteRecord[]> {
    const doc = await this.library.load(requireId(courseId, 'course'));
    const titles: Record<string, string> = {};
    doc.chapters.forEach((c) => c.sections.forEach((s) => (titles[s.id] = s.title)));
    const rows = this.ctx.db.all<NoteRecord>(
      'SELECT id, course_id AS courseId, section_id AS sectionId, text, created_at AS createdAt, updated_at AS updatedAt FROM notes WHERE student_id = :s AND course_id = :c' +
        (sectionId ? ' AND section_id = :x' : '') +
        ' ORDER BY updated_at DESC',
      sectionId ? { s: this.sid(), c: courseId, x: sectionId } : { s: this.sid(), c: courseId }
    );
    return rows.map((r) => Object.assign(r, { sectionTitle: titles[r.sectionId] || '' }));
  }

  addNote(courseId: string, sectionId: string, text: unknown): NoteRecord {
    const body = requireText(text, 'Note', 1, 5000);
    const id = newId();
    const now = nowIso();
    this.ctx.db.run('INSERT INTO notes (id, student_id, course_id, section_id, text, created_at, updated_at) VALUES (:id, :s, :c, :x, :t, :now, :now)', {
      id,
      s: this.sid(),
      c: requireId(courseId, 'course'),
      x: requireId(sectionId, 'section'),
      t: body,
      now
    });
    return { id, courseId, sectionId, sectionTitle: '', text: body, createdAt: now, updatedAt: now };
  }

  updateNote(id: string, text: unknown): void {
    this.ctx.db.run('UPDATE notes SET text = :t, updated_at = :now WHERE id = :id AND student_id = :s', { t: requireText(text, 'Note', 1, 5000), now: nowIso(), id: requireId(id), s: this.sid() });
  }

  deleteNote(id: string): void {
    this.ctx.db.run('DELETE FROM notes WHERE id = :id AND student_id = :s', { id: requireId(id), s: this.sid() });
  }

  toggleBookmark(courseId: string, sectionId: string): boolean {
    const s = this.sid();
    const x = requireId(sectionId, 'section');
    if (this.ctx.db.scalar('SELECT 1 FROM bookmarks WHERE student_id = :s AND section_id = :x', { s, x })) {
      this.ctx.db.run('DELETE FROM bookmarks WHERE student_id = :s AND section_id = :x', { s, x });
      return false;
    }
    this.ctx.db.run('INSERT INTO bookmarks (student_id, course_id, section_id, created_at) VALUES (:s, :c, :x, :now)', { s, c: requireId(courseId, 'course'), x, now: nowIso() });
    return true;
  }

  bookmarks(courseId: string): string[] {
    return this.ctx.db.all<{ x: string }>('SELECT section_id AS x FROM bookmarks WHERE student_id = :s AND course_id = :c', { s: this.sid(), c: courseId }).map((r) => r.x);
  }

  /* ---------------- practice ---------------- */

  /** Every first answer to this course's questions on this device (practice and submitted assessments). */
  adaptiveAnswers(courseId: string): AdaptiveAnswer[] {
    const out: AdaptiveAnswer[] = this.ctx.db.all<AdaptiveAnswer>(
      'SELECT student_id AS studentId, question_id AS questionId, fraction, at FROM practice_attempts WHERE course_id = :c',
      { c: courseId }
    );
    this.ctx.db
      .all<{ s: string; j: string | null; at: string | null }>("SELECT student_id AS s, result_json AS j, submitted_at AS at FROM exam_attempts WHERE course_id = :c AND status = 'submitted'", { c: courseId })
      .forEach((r) => {
        const fr = parseJson<{ questionFractions?: Record<string, number> }>(r.j || '{}', {}).questionFractions || {};
        Object.keys(fr).forEach((q) => out.push({ studentId: r.s, questionId: q, fraction: Number(fr[q]) || 0, at: r.at || '' }));
      });
    return out;
  }

  /** Practice questions in the adaptive order, with their hints (shared/adaptive.ts). */
  private adaptivePractice(doc: PauCourseDocument, courseId: string, sid: string, questions: Question[]): Pick<SectionView, 'questions' | 'practiceHints'> {
    const labels: Record<string, string> = {};
    doc.chapters.forEach((c) => c.sections.forEach((s) => s.questions.forEach((q) => (labels[q.id] = q.difficulty))));
    const model = buildModel(this.adaptiveAnswers(courseId), labels);
    const best: Record<string, number> = {};
    this.ctx.db
      .all<{ q: string; f: number }>('SELECT question_id AS q, MAX(fraction) AS f FROM practice_attempts WHERE student_id = :s AND course_id = :c GROUP BY question_id', { s: sid, c: courseId })
      .forEach((r) => (best[r.q] = r.f));
    const ranked = rankQuestions(model, sid, questions, best);
    const byId: Record<string, Question> = {};
    questions.forEach((q) => (byId[q.id] = q));
    return { questions: ranked.order.map((id) => toStudentQuestion(byId[id], doc.categories)), practiceHints: ranked.hints };
  }

  async practiceCheck(courseId: string, questionId: string, response: unknown): Promise<PracticeOutcome> {
    const doc = await this.library.load(requireId(courseId, 'course'));
    const found = findQuestion(doc, requireId(questionId, 'question'));
    if (!found) throw new UserError('Question not found.');
    const sid = this.sid();
    this.score.requireCanStudy(sid);
    const result = scoreQuestion(found.question, normalizeResponse(found.question, response));
    const previous = Number(this.ctx.db.scalar('SELECT COUNT(*) FROM practice_attempts WHERE student_id = :s AND question_id = :q', { s: sid, q: found.question.id }) || 0);
    this.ctx.db.run('INSERT INTO practice_attempts (id, student_id, course_id, section_id, question_id, fraction, correct, at) VALUES (:id, :s, :c, :x, :q, :f, :ok, :now)', {
      id: newId(),
      s: sid,
      c: courseId,
      x: found.section.id,
      q: found.question.id,
      f: result.fraction,
      ok: result.correct,
      now: nowIso()
    });
    const rules = this.score.rulesNow();
    let delta = 0;
    if (!rules.firstAttemptOnly || previous === 0)
      delta = this.score.apply(sid, 'practice', practicePoints(rules, result.correct), courseId, found.question.id, (result.correct ? 'Practice correct: ' : 'Practice wrong: ') + found.question.title);
    if (previous === 0) activity(this.ctx, 'practice', 'Practice: ' + found.question.title, result.correct ? 'Correct' : 'Not correct');
    return {
      fraction: result.fraction,
      correct: result.correct,
      earned: result.earned,
      weight: result.weight,
      scoreDelta: delta,
      revealed: this.settings.get().practiceRevealAnswers ? found.question : null
    };
  }
}
