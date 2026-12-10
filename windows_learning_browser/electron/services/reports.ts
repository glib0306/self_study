/**
 * Dashboard, course summaries, results and progress reports (SRS 4.5, 6.4, 9),
 * and the result export read by the Teacher app ("slsp-results" v1).
 */
import * as fs from 'fs';
import * as XLSX from 'xlsx';
import { ActivityItem, CourseStatus, CourseSummary, HomeData, INITIAL_LEARNING_SCORE, ResultsOverview } from '../../shared/browser';
import { nowIso, UserError } from '../util/common';
import { audit, Ctx } from './context';
import { ExamService } from './exams';
import { IntegrityService } from './integrity';
import { LibraryService, versionLabel } from './library';
import { LicenseService } from './licenses';
import { ScoreEngine } from './scoreEngine';
import { findQuestion } from './learning';
import { Question } from '../../shared/domain';

const clip = (s: string, n: number) => {
  const t = String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

/** A readable name for a question in the Teacher's reports. */
export function questionLabel(q: Question): string {
  return clip(q.title, 160) || clip(q.description, 160) || q.type.replace(/_/g, ' ');
}

/** The correct answer as plain text, for the Teacher's question analysis. */
export function correctAnswerText(q: Question): string {
  const s = q.spec;
  const opt = (opts: Array<{ id: string; text: string }>, ids: string[]) =>
    opts.map((o, i) => (ids.indexOf(o.id) >= 0 ? String.fromCharCode(65 + i) + '. ' + clip(o.text, 80) : '')).filter(Boolean).join('; ');
  let out = '';
  switch (s.type) {
    case 'single_choice': out = opt(s.options, s.correctOptionId ? [s.correctOptionId] : []); break;
    case 'multiple_choice': out = opt(s.options, s.correctOptionIds); break;
    case 'fill_blank': out = s.blanks.map((b, i) => (s.blanks.length > 1 ? '(' + (i + 1) + ') ' : '') + (b.acceptedAnswers || []).join(' / ')).join('; '); break;
    case 'matching': out = s.pairs.map((p) => clip(p.left, 40) + ' → ' + clip(p.right, 40)).join('; '); break;
    case 'figure_selection': out = s.regions.filter((r) => r.correct).map((r) => r.label).join('; '); break;
    case 'audio_listening': out = s.answerMode === 'text' ? s.acceptedAnswers.join(' / ') : opt(s.options, s.correctOptionIds); break;
    case 'jigsaw': out = 'Complete the ' + s.rows + '×' + s.cols + ' picture'; break;
  }
  return clip(out, 300);
}

export function courseHue(courseId: string): number {
  let h = 0;
  for (let i = 0; i < courseId.length; i += 1) h = (h * 31 + courseId.charCodeAt(i)) >>> 0;
  return h % 6;
}

export class ReportService {
  private integrity: IntegrityService | null = null;

  constructor(private ctx: Ctx, private library: LibraryService, private licenses: LicenseService, private exams: ExamService, private score: ScoreEngine) {}

  setIntegrity(integrity: IntegrityService): void {
    this.integrity = integrity;
  }

  private sid(): string {
    if (!this.ctx.student) throw new UserError('Please sign in first.');
    return this.ctx.student.id;
  }

  courses(): CourseSummary[] {
    const sid = this.sid();
    return this.library.packages().map((p) => {
      const meta = this.library.meta(p);
      const header = JSON.parse(p.headerJson) as { generator?: string };
      void header;
      const license = this.licenses.status(p.courseId);
      const completed = this.ctx.db
        .all<{ x: string }>("SELECT section_id AS x FROM section_progress WHERE student_id = :s AND course_id = :c AND status = 'completed'", { s: sid, c: p.courseId })
        .map((r) => r.x);
      const visited = Number(this.ctx.db.scalar('SELECT COUNT(*) FROM section_progress WHERE student_id = :s AND course_id = :c', { s: sid, c: p.courseId }) || 0);
      const doneSet = new Set(completed);
      const totalSections = meta ? meta.counts.sections : 0;
      const sectionsCompleted = meta ? meta.chapterSections.reduce((s, ids) => s + ids.filter((id) => doneSet.has(id)).length, 0) : completed.length;
      const chaptersCompleted = meta ? meta.chapterSections.filter((ids) => ids.length > 0 && ids.every((id) => doneSet.has(id))).length : 0;
      const exams = this.ctx.db.get<{ n: number; avg: number | null }>(
        "SELECT COUNT(*) AS n, AVG(percent) AS avg FROM exam_attempts WHERE student_id = :s AND course_id = :c AND status = 'submitted'",
        { s: sid, c: p.courseId }
      ) || { n: 0, avg: null };
      const state = this.ctx.db.get<{ last: string | null; st: string | null; ct: string | null; at: string | null }>(
        'SELECT last_section_id AS last, last_section_title AS st, last_chapter_title AS ct, last_accessed_at AS at FROM course_state WHERE student_id = :s AND course_id = :c',
        { s: sid, c: p.courseId }
      );
      const progress = totalSections > 0 ? Math.round((100 * sectionsCompleted) / totalSections) : 0;
      let status: CourseStatus = 'not_started';
      if (totalSections > 0 && sectionsCompleted >= totalSections) status = 'completed';
      else if (visited > 0 || exams.n > 0) status = 'in_progress';
      return {
        courseId: p.courseId,
        packageId: p.id,
        title: p.courseTitle,
        code: meta ? meta.code : '',
        description: meta ? meta.description : '',
        author: meta ? meta.author : '',
        versionLabel: meta ? meta.versionLabel : versionLabel(p.version),
        version: p.version,
        fileName: p.fileName,
        size: p.size,
        importedAt: p.importedAt,
        publisherFingerprint: p.publisherFp,
        publisherTrusted: this.library.packageTrusted(p),
        counts: meta ? meta.counts : null,
        license,
        authorized: !!license && license.state === 'active' && this.library.packageTrusted(p),
        status,
        progressPercent: progress,
        sectionsCompleted,
        chaptersCompleted,
        assessmentsTaken: exams.n,
        averagePercent: exams.avg == null ? null : Math.round(exams.avg * 10) / 10,
        lastSectionId: state ? state.last : null,
        lastSectionTitle: state ? state.st : null,
        lastChapterTitle: state ? state.ct : null,
        lastAccessedAt: state ? state.at : null,
        hue: courseHue(p.courseId)
      };
    });
  }

  activities(limit = 8): ActivityItem[] {
    return this.ctx.db.all<ActivityItem>('SELECT at, kind, title, detail FROM activities WHERE student_id = :s ORDER BY id DESC LIMIT :n', { s: this.sid(), n: limit });
  }

  home(): HomeData {
    const sid = this.sid();
    const courses = this.courses();
    const recent = courses.filter((c) => c.lastAccessedAt && c.status !== 'completed').sort((a, b) => String(b.lastAccessedAt).localeCompare(String(a.lastAccessedAt)));
    const avg = this.ctx.db.scalar("SELECT AVG(percent) FROM exam_attempts WHERE student_id = :s AND status = 'submitted'", { s: sid });
    const chaptersTotal = courses.reduce((s, c) => s + (c.counts ? c.counts.chapters : 0), 0);
    const sectionsTotal = courses.reduce((s, c) => s + (c.counts ? c.counts.sections : 0), 0);
    const sectionsDone = courses.reduce((s, c) => s + c.sectionsCompleted, 0);
    const taken = Number(this.ctx.db.scalar("SELECT COUNT(*) FROM exam_attempts WHERE student_id = :s AND status = 'submitted'", { s: sid }) || 0);
    return {
      student: { displayName: this.ctx.student ? this.ctx.student.displayName : '', username: this.ctx.student ? this.ctx.student.username : '' },
      stats: {
        courses: courses.length,
        inProgress: courses.filter((c) => c.status === 'in_progress').length,
        assessments: taken,
        averagePercent: typeof avg === 'number' ? Math.round(avg * 10) / 10 : null,
        currentScore: this.score.current(sid)
      },
      continueCourse: recent[0] || courses.find((c) => c.authorized && c.status !== 'completed') || null,
      courses,
      progress: {
        overallPercent: sectionsTotal > 0 ? Math.round((100 * sectionsDone) / sectionsTotal) : 0,
        coursesCompleted: courses.filter((c) => c.status === 'completed').length,
        coursesTotal: courses.length,
        chaptersCompleted: courses.reduce((s, c) => s + c.chaptersCompleted, 0),
        chaptersTotal,
        assessmentsTaken: taken
      },
      activities: this.activities(6)
    };
  }

  overview(): ResultsOverview {
    const sid = this.sid();
    const history = this.exams.history();
    const events = this.score.events(sid, 2000);
    const current = this.score.current(sid);
    const rules = this.score.rulesNow();
    // Ability: average percent per assessment category over all submitted examinations.
    const acc: Record<string, { sum: number; n: number }> = {};
    history.forEach((h) =>
      h.byCategory.forEach((c) => {
        if (!acc[c.name]) acc[c.name] = { sum: 0, n: 0 };
        acc[c.name].sum += c.percent;
        acc[c.name].n += 1;
      })
    );
    const ability = Object.keys(acc)
      .filter((k) => k !== 'Uncategorized' || Object.keys(acc).length === 1)
      .map((k) => ({ name: k, percent: Math.round((acc[k].sum / acc[k].n) * 10) / 10 }));
    // Score trend: balance after each event, sampled to at most 12 points.
    const chrono = events.slice().reverse();
    const points = chrono.length ? chrono : [{ at: nowIso(), balance: current } as { at: string; balance: number }];
    const step = Math.max(1, Math.ceil(points.length / 12));
    const sampled = points.filter((_, i) => i % step === 0 || i === points.length - 1);
    const trend = sampled.map((e, i) => ({ label: 'T' + (i + 1), value: e.balance, at: e.at }));
    const courses = this.courses();
    const sortedAbility = ability.slice().sort((a, b) => b.percent - a.percent);
    // Strong and weak areas are only named when the abilities actually differ.
    const distinct = sortedAbility.length >= 2 && sortedAbility[0].percent > sortedAbility[sortedAbility.length - 1].percent;
    const strongest = distinct ? sortedAbility[0] : null;
    const weakest = distinct ? sortedAbility[sortedAbility.length - 1] : null;
    const review = history.length ? history[0].sectionsToReview.slice(0, 3) : [];
    let recommendation = 'Start a course and take its assessments to receive a recommendation.';
    if (weakest && review.length) recommendation = 'Focus on ' + weakest.name + ' and review: ' + review.join(', ') + '.';
    else if (review.length) recommendation = 'Review these sections and retake the assessment: ' + review.join(', ') + '.';
    else if (weakest) recommendation = 'Practise more ' + weakest.name + ' questions to raise your weakest area.';
    else if (courses.some((c) => c.status === 'in_progress')) recommendation = 'Continue your current course and take its assessment when you finish a chapter.';
    return {
      currentScore: current,
      initialScore: INITIAL_LEARNING_SCORE,
      maxScore: rules.maxScore,
      scoreChange: current - INITIAL_LEARNING_SCORE,
      passRate: history.length ? Math.round((1000 * history.filter((h) => h.passed).length) / history.length) / 10 : null,
      assessmentsTaken: history.length,
      coursesCompleted: courses.filter((c) => c.status === 'completed').length,
      coursesInProgress: courses.filter((c) => c.status === 'in_progress').length,
      ability,
      trend,
      recentResults: history.slice(0, 6),
      coursePerformance: courses.map((c) => ({ courseId: c.courseId, title: c.title, progressPercent: c.progressPercent, averagePercent: c.averagePercent, assessments: c.assessmentsTaken, hue: c.hue })),
      summary: { strongest: strongest ? strongest.name : null, weakest: weakest ? weakest.name : null, recommendation },
      scoreEvents: events.slice(0, 100)
    };
  }

  /** Result records in the format the Teacher app imports (Import Results). */
  resultRecords(): unknown[] {
    const me = this.ctx.student;
    if (!me) throw new UserError('Please sign in first.');
    return this.exams.exportRows(me.id).map((r) => ({
      studentId: this.ctx.machineId + ':' + me.username,
      studentName: me.displayName,
      courseId: r.courseId,
      courseTitle: r.stored.courseTitle,
      assessmentId: r.assessmentId,
      assessmentTitle: r.stored.assessmentTitle,
      score: r.score || 0,
      totalScore: r.totalScore || 0,
      percent: r.percent || 0,
      passed: !!r.passed,
      categoryScores: r.stored.categoryScores || [],
      questionFractions: r.stored.questionFractions || {},
      takenAt: r.submittedAt
    }));
  }

  /** Adds question titles and correct answers so the Teacher app can name each question. */
  async withQuestionInfo(records: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> {
    const docs = new Map<string, unknown>();
    for (const r of records) {
      const courseId = String(r.courseId);
      if (docs.has(courseId)) continue;
      try {
        docs.set(courseId, await this.library.load(courseId));
      } catch (_e) {
        docs.set(courseId, null); // course removed or locked: the teacher sees the question ID
      }
    }
    return records.map((r) => {
      const doc = docs.get(String(r.courseId));
      const titles: Record<string, string> = {};
      const answers: Record<string, string> = {};
      Object.keys((r.questionFractions as Record<string, number>) || {}).forEach((qid) => {
        const f = doc ? findQuestion(doc as Parameters<typeof findQuestion>[0], qid) : null;
        if (!f) return;
        titles[qid] = questionLabel(f.question);
        const a = correctAnswerText(f.question);
        if (a) answers[qid] = a;
      });
      return Object.assign({}, r, { questionTitles: titles, questionAnswers: answers });
    });
  }

  async exportResults(): Promise<string | null> {
    // The teacher learns about a modified Learning Explorer from this file (services/integrity.ts).
    const device = this.integrity ? this.integrity.check(this.licenses.tamperedCourses()) : { cracked: false, detectedAt: null, reasons: [] };
    const records = await this.withQuestionInfo(this.resultRecords() as Array<Record<string, unknown>>);
    if (records.length === 0 && !device.cracked) throw new UserError('There are no examination results to export yet.');
    const target = await this.ctx.dialogs.saveFile({
      title: 'Export results for the teacher',
      defaultPath: 'results-' + (this.ctx.student ? this.ctx.student.username : 'student') + '-' + nowIso().slice(0, 10) + '.result',
      filters: [{ name: 'Result file', extensions: ['result'] }]
    });
    if (!target) return null;
    const deviceInfo = {
      machineId: this.integrity ? this.integrity.displayMachineId() : this.ctx.machineId,
      cracked: device.cracked,
      detectedAt: device.detectedAt,
      reasons: device.reasons,
      students: this.ctx.db.all<{ u: string }>('SELECT username AS u FROM students ORDER BY username').map((x) => x.u)
    };
    fs.writeFileSync(target, JSON.stringify({ format: 'slsp-results', formatVersion: 1, exportedAt: nowIso(), device: deviceInfo, results: records }, null, 2), 'utf8');
    audit(this.ctx, 'export', 'results', null, records.length + ' results');
    return target;
  }

  async exportExcel(): Promise<string | null> {
    const sid = this.sid();
    const target = await this.ctx.dialogs.saveFile({ title: 'Export learning report', defaultPath: 'learning-report-' + nowIso().slice(0, 10) + '.xlsx', filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }] });
    if (!target) return null;
    const wb = XLSX.utils.book_new();
    const results = this.exams.history().map((h) => ({
      Date: h.submittedAt.slice(0, 16).replace('T', ' '),
      Course: h.courseTitle,
      Assessment: h.assessmentTitle,
      Score: h.score,
      'Total score': h.totalScore,
      'Percent (%)': h.percent,
      Passed: h.passed ? 'Yes' : 'No',
      Correct: h.correctCount + ' / ' + h.questionCount,
      'Strong areas': h.strongAreas.join(', '),
      'Weak areas': h.weakAreas.join(', ')
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(results.length ? results : [{ Info: 'No results yet' }]), 'Results');
    const courses = this.courses().map((c) => ({
      Course: c.title,
      Version: c.versionLabel,
      'Progress (%)': c.progressPercent,
      'Sections completed': c.sectionsCompleted + ' / ' + (c.counts ? c.counts.sections : '?'),
      Assessments: c.assessmentsTaken,
      'Average (%)': c.averagePercent == null ? '' : c.averagePercent,
      Status: c.status.replace('_', ' ')
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(courses.length ? courses : [{ Info: 'No courses' }]), 'Courses');
    const events = this.score.events(sid, 5000).map((e) => ({ Date: e.at.slice(0, 16).replace('T', ' '), Change: e.delta, Score: e.balance, Reason: e.description }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(events.length ? events : [{ Info: 'No score events' }]), 'Learning score');
    XLSX.writeFile(wb, target);
    audit(this.ctx, 'export', 'report', null, 'xlsx');
    return target;
  }
}
