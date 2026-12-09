/**
 * Reports (SRS 4.5, 8.5). Examination results come from Learning Browsers as
 * result files (format "slsp-results"); licensing and sales come from the
 * local license records.
 */
import * as fs from 'fs';
import * as XLSX from 'xlsx';
import { CategoryScore, ExamResultRecord } from '../../shared/domain';
import { newId, nowIso, parseJson, requireId, UserError } from '../util/common';
import { audit, Ctx } from './context';
import { LicenseService } from './licenses';

export interface ReportFilter {
  courseId?: string | null;
  assessmentId?: string | null;
  /** 0 = all time. */
  periodDays?: number;
}

export interface Trend {
  value: number;
  /** Change versus the previous period of equal length, null when not comparable. */
  delta: number | null;
}

export interface ReportData {
  students: Trend;
  examsTaken: Trend;
  averageScore: Trend;
  passRate: Trend;
  highest: number;
  lowest: number;
  distribution: Array<{ label: string; count: number }>;
  categories: Array<{ name: string; average: number; share: number }>;
  strongAreas: string[];
  weakAreas: string[];
  usage: Array<{ date: string; count: number }>;
  topCourses: Array<{ title: string; average: number; passRate: number; exams: number }>;
  studentRows: Array<{ studentId: string; name: string; exams: number; average: number; best: number; passRate: number; last: string }>;
  examAnalysis: Array<{ assessmentTitle: string; attempts: number; average: number; passRate: number; hardestQuestion: string }>;
  questionAnalysis: Array<{ questionId: string; title: string; attempts: number; correctRate: number }>;
  hasData: boolean;
}

interface ResultRow {
  id: string;
  studentId: string;
  studentName: string;
  courseId: string;
  courseTitle: string;
  assessmentId: string;
  assessmentTitle: string;
  score: number;
  totalScore: number;
  percent: number;
  passed: number;
  categoryScores: string;
  questionFractions: string;
  takenAt: string;
}

const COLUMNS =
  'id, student_id AS studentId, student_name AS studentName, course_id AS courseId, course_title AS courseTitle, assessment_id AS assessmentId, ' +
  'assessment_title AS assessmentTitle, score, total_score AS totalScore, percent, passed, category_scores AS categoryScores, ' +
  'question_fractions AS questionFractions, taken_at AS takenAt';

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function avg(values: number[]): number {
  return values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0;
}

export class ReportService {
  constructor(private ctx: Ctx, private licenses: LicenseService) {}

  private rows(filter: ReportFilter, from: string | null, to: string | null): ResultRow[] {
    const where: string[] = [];
    const params: Record<string, string> = {};
    if (filter.courseId) {
      where.push('course_id = :c');
      params.c = requireId(filter.courseId);
    }
    if (filter.assessmentId) {
      where.push('assessment_id = :a');
      params.a = requireId(filter.assessmentId);
    }
    if (from) {
      where.push('taken_at >= :from');
      params.from = from;
    }
    if (to) {
      where.push('taken_at < :to');
      params.to = to;
    }
    return this.ctx.db.all<ResultRow>('SELECT ' + COLUMNS + ' FROM exam_results' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY taken_at', params);
  }

  generate(rawFilter: unknown): ReportData {
    const filter = (rawFilter || {}) as ReportFilter;
    const days = Math.max(0, Math.floor(Number(filter.periodDays) || 0));
    const now = Date.now();
    const from = days > 0 ? new Date(now - days * 86400000).toISOString() : null;
    const prevFrom = days > 0 ? new Date(now - 2 * days * 86400000).toISOString() : null;
    const rows = this.rows(filter, from, null);
    const prev = days > 0 ? this.rows(filter, prevFrom, from) : [];

    const summary = (list: ResultRow[]) => ({
      students: new Set(list.map((r) => r.studentId)).size,
      exams: list.length,
      average: avg(list.map((r) => r.percent)),
      passRate: list.length ? (100 * list.filter((r) => r.passed === 1).length) / list.length : 0
    });
    const cur = summary(rows);
    const old = summary(prev);
    const pct = (a: number, b: number) => (days > 0 && b > 0 ? round1(((a - b) / b) * 100) : null);
    const diff = (a: number, b: number, n: number) => (days > 0 && n > 0 ? round1(a - b) : null);

    const buckets = [
      { label: '0-49', min: 0, max: 50 },
      { label: '50-59', min: 50, max: 60 },
      { label: '60-69', min: 60, max: 70 },
      { label: '70-79', min: 70, max: 80 },
      { label: '80-89', min: 80, max: 90 },
      { label: '90-100', min: 90, max: 100.0001 }
    ];

    const catMap = new Map<string, number[]>();
    rows.forEach((r) => parseJson<CategoryScore[]>(r.categoryScores, []).forEach((c) => catMap.set(c.categoryName, (catMap.get(c.categoryName) || []).concat([c.percent]))));
    const catAverages = Array.from(catMap.entries()).map(([name, values]) => ({ name, average: round1(avg(values)) }));
    const catTotal = catAverages.reduce((s, c) => s + c.average, 0);
    const categories = catAverages.map((c) => Object.assign(c, { share: catTotal > 0 ? round1((100 * c.average) / catTotal) : 0 })).sort((a, b) => b.average - a.average);

    const usageMap = new Map<string, number>();
    rows.forEach((r) => usageMap.set(r.takenAt.slice(0, 10), (usageMap.get(r.takenAt.slice(0, 10)) || 0) + 1));
    const usage = Array.from(usageMap.entries())
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const group = <T>(list: ResultRow[], key: (r: ResultRow) => string, make: (key: string, items: ResultRow[]) => T): T[] => {
      const m = new Map<string, ResultRow[]>();
      list.forEach((r) => m.set(key(r), (m.get(key(r)) || []).concat([r])));
      return Array.from(m.entries()).map(([k, items]) => make(k, items));
    };

    const topCourses = group(rows, (r) => r.courseId, (_k, items) => ({
      title: items[0].courseTitle,
      average: round1(avg(items.map((i) => i.percent))),
      passRate: round1((100 * items.filter((i) => i.passed === 1).length) / items.length),
      exams: items.length
    })).sort((a, b) => b.average - a.average);

    const studentRows = group(rows, (r) => r.studentId, (k, items) => ({
      studentId: k,
      name: items[items.length - 1].studentName,
      exams: items.length,
      average: round1(avg(items.map((i) => i.percent))),
      best: round1(Math.max.apply(null, items.map((i) => i.percent))),
      passRate: round1((100 * items.filter((i) => i.passed === 1).length) / items.length),
      last: items[items.length - 1].takenAt
    })).sort((a, b) => b.average - a.average);

    const titles = new Map<string, string>();
    this.ctx.db.all<{ id: string; title: string }>('SELECT id, title FROM questions').forEach((q) => titles.set(q.id, q.title));
    const qMap = new Map<string, number[]>();
    rows.forEach((r) => {
      const fr = parseJson<Record<string, number>>(r.questionFractions, {});
      Object.keys(fr).forEach((qid) => qMap.set(qid, (qMap.get(qid) || []).concat([fr[qid]])));
    });
    const questionAnalysis = Array.from(qMap.entries())
      .map(([questionId, values]) => ({ questionId, title: titles.get(questionId) || questionId, attempts: values.length, correctRate: round1(100 * avg(values)) }))
      .sort((a, b) => a.correctRate - b.correctRate);

    const examAnalysis = group(rows, (r) => r.assessmentId, (_k, items) => {
      const fr = new Map<string, number[]>();
      items.forEach((r) => {
        const f = parseJson<Record<string, number>>(r.questionFractions, {});
        Object.keys(f).forEach((qid) => fr.set(qid, (fr.get(qid) || []).concat([f[qid]])));
      });
      let hardest = '';
      let hardestRate = 2;
      fr.forEach((values, qid) => {
        const rate = avg(values);
        if (rate < hardestRate) {
          hardestRate = rate;
          hardest = titles.get(qid) || qid;
        }
      });
      return {
        assessmentTitle: items[0].assessmentTitle,
        attempts: items.length,
        average: round1(avg(items.map((i) => i.percent))),
        passRate: round1((100 * items.filter((i) => i.passed === 1).length) / items.length),
        hardestQuestion: hardest
      };
    });

    return {
      students: { value: cur.students, delta: pct(cur.students, old.students) },
      examsTaken: { value: cur.exams, delta: pct(cur.exams, old.exams) },
      averageScore: { value: round1(cur.average), delta: diff(cur.average, old.average, old.exams) },
      passRate: { value: round1(cur.passRate), delta: diff(cur.passRate, old.passRate, old.exams) },
      highest: rows.length ? round1(Math.max.apply(null, rows.map((r) => r.percent))) : 0,
      lowest: rows.length ? round1(Math.min.apply(null, rows.map((r) => r.percent))) : 0,
      distribution: buckets.map((b) => ({ label: b.label, count: rows.filter((r) => r.percent >= b.min && r.percent < b.max).length })),
      categories,
      strongAreas: categories.filter((c) => c.average >= 80).map((c) => c.name),
      weakAreas: categories.filter((c) => c.average < 50).map((c) => c.name),
      usage,
      topCourses,
      studentRows,
      examAnalysis,
      questionAnalysis,
      hasData: rows.length > 0
    };
  }

  /** Imports a result file produced by a Learning Browser. Returns the number of new results. */
  async importResults(): Promise<number | null> {
    const files = await this.ctx.dialogs.openFiles({ title: 'Import examination results', filters: [{ name: 'Result files', extensions: ['json'] }], multiple: true });
    if (files.length === 0) return null;
    let added = 0;
    for (const file of files) {
      if (fs.statSync(file).size > 100 * 1024 * 1024) throw new UserError('The file is too large: ' + file);
      const data = parseJson<{ format?: string; results?: unknown[] } | null>(fs.readFileSync(file, 'utf8'), null);
      if (!data || data.format !== 'slsp-results' || !Array.isArray(data.results)) throw new UserError('Not an examination result file: ' + file);
      this.ctx.db.tx(() => {
        (data.results as Array<Partial<ExamResultRecord>>).slice(0, 100000).forEach((r) => {
          const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
          const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : 0);
          if (!r || !str(r.studentId, 64) || !str(r.assessmentId, 64) || !str(r.takenAt, 40) || isNaN(new Date(String(r.takenAt)).getTime())) return;
          const exists = this.ctx.db.scalar('SELECT 1 FROM exam_results WHERE student_id = :s AND assessment_id = :a AND taken_at = :t', {
            s: str(r.studentId, 64),
            a: str(r.assessmentId, 64),
            t: str(r.takenAt, 40)
          });
          if (exists) return;
          this.ctx.db.run(
            'INSERT INTO exam_results (id, student_id, student_name, course_id, course_title, assessment_id, assessment_title, score, total_score, percent, passed, category_scores, question_fractions, taken_at, imported_at) ' +
              'VALUES (:id, :sid, :sn, :cid, :ct, :aid, :at, :score, :total, :pct, :passed, :cats, :qf, :taken, :now)',
            {
              id: newId(),
              sid: str(r.studentId, 64),
              sn: str(r.studentName, 100) || str(r.studentId, 64),
              cid: str(r.courseId, 64),
              ct: str(r.courseTitle, 200),
              aid: str(r.assessmentId, 64),
              at: str(r.assessmentTitle, 200),
              score: num(r.score),
              total: num(r.totalScore),
              pct: Math.max(0, Math.min(100, num(r.percent))),
              passed: r.passed === true,
              cats: JSON.stringify(Array.isArray(r.categoryScores) ? r.categoryScores.slice(0, 50) : []),
              qf: JSON.stringify(r.questionFractions && typeof r.questionFractions === 'object' ? r.questionFractions : {}),
              taken: new Date(String(r.takenAt)).toISOString(),
              now: nowIso()
            }
          );
          added += 1;
        });
      });
    }
    audit(this.ctx, 'import', 'exam_results', null, added + ' results');
    return added;
  }

  clearResults(): void {
    this.ctx.db.run('DELETE FROM exam_results');
    audit(this.ctx, 'delete', 'exam_results', null, 'all');
  }

  async exportExcel(rawFilter: unknown): Promise<string | null> {
    const data = this.generate(rawFilter);
    const target = await this.ctx.dialogs.saveFile({
      title: 'Export report',
      defaultPath: 'report-' + new Date().toISOString().slice(0, 10) + '.xlsx',
      filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }]
    });
    if (!target) return null;
    const book = XLSX.utils.book_new();
    const add = (name: string, rows: object[]) => XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Note: 'No data' }]), name);
    add('Overview', [
      { Metric: 'Students', Value: data.students.value },
      { Metric: 'Exams taken', Value: data.examsTaken.value },
      { Metric: 'Average score (%)', Value: data.averageScore.value },
      { Metric: 'Pass rate (%)', Value: data.passRate.value },
      { Metric: 'Highest score (%)', Value: data.highest },
      { Metric: 'Lowest score (%)', Value: data.lowest },
      { Metric: 'Strong areas', Value: data.strongAreas.join(', ') },
      { Metric: 'Weak areas', Value: data.weakAreas.join(', ') }
    ]);
    add('Score distribution', data.distribution.map((d) => ({ Range: d.label, Count: d.count })));
    add('Students', data.studentRows.map((s) => ({ Student: s.name, ID: s.studentId, Exams: s.exams, 'Average %': s.average, 'Best %': s.best, 'Pass rate %': s.passRate, Last: s.last })));
    add('Exam analysis', data.examAnalysis.map((e) => ({ Assessment: e.assessmentTitle, Attempts: e.attempts, 'Average %': e.average, 'Pass rate %': e.passRate, 'Hardest question': e.hardestQuestion })));
    add('Talent', data.categories.map((c) => ({ Category: c.name, 'Average %': c.average, 'Share %': c.share })));
    add('Courses', data.topCourses.map((c) => ({ Course: c.title, Exams: c.exams, 'Average %': c.average, 'Pass rate %': c.passRate })));
    const sales = this.licenses.sales();
    add('Sales', sales.byMonth.map((m) => ({ Month: m.month, Licenses: m.count, Revenue: m.revenue })));
    XLSX.writeFile(book, target);
    audit(this.ctx, 'export', 'report', null, target);
    return target;
  }
}
