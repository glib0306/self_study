/**
 * Examination reports. Results come from the students' Learning Explorers
 * (Windows and Android) as "slsp-results" files that the teacher imports.
 */
import * as fs from 'fs';
import * as XLSX from 'xlsx';
import { CategoryScore, ExamResultRecord, Option, ReportData, ReportFilter } from '../../shared/domain';
import { newId, nowIso, optionalId, parseJson, UserError } from '../util/common';
import { audit, Ctx } from './context';

interface ResultRow {
  studentId: string;
  studentName: string;
  courseId: string;
  courseTitle: string;
  assessmentId: string;
  assessmentTitle: string;
  percent: number;
  passed: number;
  categoryScores: string;
  questionFractions: string;
  questionTitles: string;
  questionAnswers: string;
  takenAt: string;
}

const COLUMNS =
  'student_id AS studentId, student_name AS studentName, course_id AS courseId, course_title AS courseTitle, assessment_id AS assessmentId, ' +
  'assessment_title AS assessmentTitle, percent, passed, category_scores AS categoryScores, question_fractions AS questionFractions, ' +
  'question_titles AS questionTitles, question_answers AS questionAnswers, taken_at AS takenAt';

const MAX_FILE_BYTES = 100 * 1024 * 1024;

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function avg(values: number[]): number {
  return values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0;
}

function passRate(items: ResultRow[]): number {
  return items.length ? round1((100 * items.filter((i) => i.passed === 1).length) / items.length) : 0;
}

function group<T>(list: ResultRow[], key: (r: ResultRow) => string, make: (key: string, items: ResultRow[]) => T): T[] {
  const m = new Map<string, ResultRow[]>();
  list.forEach((r) => m.set(key(r), (m.get(key(r)) || []).concat([r])));
  return Array.from(m.entries()).map(([k, items]) => make(k, items));
}

function readFilter(raw: unknown): { courseId: string | null; assessmentId: string | null; days: number } {
  const f = (raw || {}) as ReportFilter;
  return { courseId: optionalId(f.courseId, 'course'), assessmentId: optionalId(f.assessmentId, 'assessment'), days: Math.max(0, Math.min(3650, Math.floor(Number(f.periodDays) || 0))) };
}

export class ReportService {
  constructor(private ctx: Ctx) {}

  private rows(f: { courseId: string | null; assessmentId: string | null }, from: string | null, to: string | null): ResultRow[] {
    const where: string[] = [];
    const params: Record<string, string> = {};
    if (f.courseId) {
      where.push('course_id = :c');
      params.c = f.courseId;
    }
    if (f.assessmentId) {
      where.push('assessment_id = :a');
      params.a = f.assessmentId;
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

  /** Courses found in the imported results (newest title wins). */
  courses(): Option[] {
    return this.ctx.db.all<Option>(
      'SELECT course_id AS id, (SELECT course_title FROM exam_results r2 WHERE r2.course_id = r.course_id ORDER BY taken_at DESC LIMIT 1) AS title FROM exam_results r GROUP BY course_id ORDER BY title COLLATE NOCASE'
    );
  }

  assessments(courseId: unknown): Option[] {
    const c = optionalId(courseId, 'course');
    if (!c) return [];
    return this.ctx.db.all<Option>(
      'SELECT assessment_id AS id, MAX(assessment_title) AS title FROM exam_results WHERE course_id = :c GROUP BY assessment_id ORDER BY title COLLATE NOCASE',
      { c }
    );
  }

  count(): number {
    return Number(this.ctx.db.scalar('SELECT COUNT(*) FROM exam_results') || 0);
  }

  generate(rawFilter: unknown): ReportData {
    const filter = readFilter(rawFilter);
    const days = filter.days;
    const now = Date.now();
    const from = days > 0 ? new Date(now - days * 86400000).toISOString() : null;
    const prevFrom = days > 0 ? new Date(now - 2 * days * 86400000).toISOString() : null;
    const rows = this.rows(filter, from, null);
    const prev = days > 0 ? this.rows(filter, prevFrom, from) : [];

    const summary = (list: ResultRow[]) => ({
      students: new Set(list.map((r) => r.studentId)).size,
      exams: list.length,
      average: avg(list.map((r) => r.percent)),
      passRate: passRate(list)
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

    const topCourses = group(rows, (r) => r.courseId, (_k, items) => ({
      title: items[items.length - 1].courseTitle,
      average: round1(avg(items.map((i) => i.percent))),
      passRate: passRate(items),
      exams: items.length
    })).sort((a, b) => b.average - a.average);

    const studentRows = group(rows, (r) => r.studentId, (k, items) => ({
      studentId: k,
      name: items[items.length - 1].studentName,
      exams: items.length,
      average: round1(avg(items.map((i) => i.percent))),
      best: round1(Math.max.apply(null, items.map((i) => i.percent))),
      passRate: passRate(items),
      last: items[items.length - 1].takenAt
    })).sort((a, b) => b.average - a.average);

    // Question titles travel with the results when the Learning Explorer includes them.
    const titles = new Map<string, string>();
    const answers = new Map<string, string>();
    const assessmentOf = new Map<string, string>();
    rows.forEach((r) => {
      const t = parseJson<Record<string, string>>(r.questionTitles, {});
      Object.keys(t).forEach((id) => titles.set(id, t[id]));
      const a = parseJson<Record<string, string>>(r.questionAnswers, {});
      Object.keys(a).forEach((id) => answers.set(id, a[id]));
      Object.keys(parseJson<Record<string, number>>(r.questionFractions, {})).forEach((id) => assessmentOf.set(id, r.assessmentTitle));
    });
    const fractionsOf = (list: ResultRow[]) => {
      const m = new Map<string, number[]>();
      list.forEach((r) => {
        const fr = parseJson<Record<string, number>>(r.questionFractions, {});
        Object.keys(fr).forEach((qid) => m.set(qid, (m.get(qid) || []).concat([fr[qid]])));
      });
      return m;
    };
    const questionAnalysis = Array.from(fractionsOf(rows).entries())
      .map(([questionId, values]) => ({
        questionId,
        title: titles.get(questionId) || questionId,
        answer: answers.get(questionId) || '',
        assessment: assessmentOf.get(questionId) || '',
        attempts: values.length,
        correct: values.filter((v) => v >= 1 - 1e-9).length,
        correctRate: round1(100 * avg(values))
      }))
      .sort((a, b) => a.correctRate - b.correctRate);

    const examAnalysis = group(rows, (r) => r.assessmentId, (_k, items) => {
      let hardest = '';
      let hardestRate = 2;
      fractionsOf(items).forEach((values, qid) => {
        const rate = avg(values);
        if (rate < hardestRate) {
          hardestRate = rate;
          hardest = titles.get(qid) || qid;
        }
      });
      return {
        assessmentTitle: items[items.length - 1].assessmentTitle,
        attempts: items.length,
        average: round1(avg(items.map((i) => i.percent))),
        passRate: passRate(items),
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

  /** Adds the records of one result file; returns how many were new (duplicates are skipped). */
  importFile(file: string): number {
    if (fs.statSync(file).size > MAX_FILE_BYTES) throw new UserError('The file is too large: ' + file);
    const data = parseJson<{ format?: string; results?: unknown[]; device?: unknown } | null>(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''), null);
    if (!data || data.format !== 'slsp-results' || !Array.isArray(data.results)) throw new UserError('Not an examination result file (slsp-results): ' + file);
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
    const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : 0);
    const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
    let added = 0;
    // Learning Explorer reports here when it found that it was modified (it reset its students and locked learning).
    const device = obj(data.device);
    if (device.cracked === true && /^H[WX]-[0-9A-F]{12}$/i.test(str(device.machineId, 20))) {
      const strings = (v: unknown, n: number) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, n).map((x) => (x as string).slice(0, 300)) : []);
      const at = isNaN(new Date(String(device.detectedAt)).getTime()) ? null : new Date(String(device.detectedAt)).toISOString();
      this.ctx.db.run('INSERT OR REPLACE INTO cracked_devices (machine_id, detected_at, reasons, students, reported_at) VALUES (:m, :d, :r, :s, :now)', {
        m: str(device.machineId, 20).toUpperCase(),
        d: at,
        r: JSON.stringify(strings(device.reasons, 20)),
        s: JSON.stringify(strings(device.students, 200)),
        now: nowIso()
      });
      audit(this.ctx, 'import', 'cracked_device', str(device.machineId, 20), strings(device.reasons, 20).join(' | '));
    }
    this.ctx.db.tx(() => {
      (data.results as Array<Partial<ExamResultRecord>>).slice(0, 100000).forEach((r) => {
        if (!r || !str(r.studentId, 120) || !str(r.assessmentId, 64) || isNaN(new Date(String(r.takenAt)).getTime())) return;
        const taken = new Date(String(r.takenAt)).toISOString();
        const texts = (v: unknown, max: number) => {
          const out: Record<string, string> = {};
          const o = obj(v);
          Object.keys(o).slice(0, 1000).forEach((k) => {
            if (typeof o[k] === 'string' && o[k]) out[k.slice(0, 64)] = (o[k] as string).slice(0, max);
          });
          return out;
        };
        const titles = texts(r.questionTitles, 200);
        const answers = texts(r.questionAnswers, 400);
        const key = { s: str(r.studentId, 120), a: str(r.assessmentId, 64), t: taken };
        if (this.ctx.db.scalar('SELECT 1 FROM exam_results WHERE student_id = :s AND assessment_id = :a AND taken_at = :t', key)) {
          // Already imported: a newer export may name the questions that an older one did not.
          if (Object.keys(titles).length)
            this.ctx.db.run('UPDATE exam_results SET question_titles = :qt, question_answers = :qa WHERE student_id = :s AND assessment_id = :a AND taken_at = :t', Object.assign({ qt: JSON.stringify(titles), qa: JSON.stringify(answers) }, key));
          return;
        }
        const fractions: Record<string, number> = {};
        const qf = obj(r.questionFractions);
        Object.keys(qf).slice(0, 1000).forEach((k) => (fractions[k.slice(0, 64)] = Math.max(0, Math.min(1, num(qf[k])))));
        const cats = (Array.isArray(r.categoryScores) ? r.categoryScores : [])
          .slice(0, 50)
          .filter((c) => c && typeof c.categoryName === 'string')
          .map((c) => ({ categoryName: c.categoryName.slice(0, 100), percent: Math.max(0, Math.min(100, num(c.percent))) }));
        this.ctx.db.run(
          'INSERT INTO exam_results (id, student_id, student_name, course_id, course_title, assessment_id, assessment_title, score, total_score, percent, passed, category_scores, question_fractions, question_titles, question_answers, taken_at, imported_at) ' +
            'VALUES (:id, :sid, :sn, :cid, :ct, :aid, :at, :score, :total, :pct, :passed, :cats, :qf, :qt, :qa, :taken, :now)',
          {
            id: newId(),
            sid: str(r.studentId, 120),
            sn: str(r.studentName, 100) || str(r.studentId, 120),
            cid: str(r.courseId, 64) || 'unknown',
            ct: str(r.courseTitle, 200) || 'Untitled course',
            aid: str(r.assessmentId, 64),
            at: str(r.assessmentTitle, 200) || 'Untitled assessment',
            score: num(r.score),
            total: num(r.totalScore),
            pct: Math.max(0, Math.min(100, num(r.percent))),
            passed: r.passed === true,
            cats: JSON.stringify(cats),
            qf: JSON.stringify(fractions),
            qt: JSON.stringify(titles),
            qa: JSON.stringify(answers),
            taken,
            now: nowIso()
          }
        );
        added += 1;
      });
    });
    audit(this.ctx, 'import', 'exam_results', null, added + ' results from ' + file);
    return added;
  }

  /** Lets the teacher pick result files. Returns the number of new results, null when cancelled. */
  async importResults(): Promise<number | null> {
    const files = await this.ctx.dialogs.openFiles({ title: 'Import examination results', filters: [{ name: 'Result files (*.result)', extensions: ['result', 'json'] }], multiple: true });
    if (files.length === 0) return null;
    // All files are checked before anything is added, so a wrong file adds nothing.
    files.forEach((f) => {
      const head = fs.readFileSync(f, 'utf8').slice(0, 4000);
      if (head.indexOf('slsp-results') < 0) throw new UserError('Not an examination result file (slsp-results): ' + f);
    });
    return files.reduce((sum, f) => sum + this.importFile(f), 0);
  }

  /** Devices whose Learning Explorer reported that it was cracked. */
  crackedDevices(): Array<{ machineId: string; detectedAt: string | null; reasons: string[]; students: string[]; reportedAt: string }> {
    return this.ctx.db
      .all<{ m: string; d: string | null; r: string; s: string; at: string }>('SELECT machine_id AS m, detected_at AS d, reasons AS r, students AS s, reported_at AS at FROM cracked_devices ORDER BY reported_at DESC')
      .map((x) => ({ machineId: x.m, detectedAt: x.d, reasons: parseJson<string[]>(x.r, []), students: parseJson<string[]>(x.s, []), reportedAt: x.at }));
  }

  dismissCrackedDevice(machineId: unknown): void {
    const m = String(machineId || '').toUpperCase();
    this.ctx.db.run('DELETE FROM cracked_devices WHERE machine_id = :m', { m });
    audit(this.ctx, 'delete', 'cracked_device', m, 'dismissed');
  }

  clearResults(): number {
    const n = this.count();
    this.ctx.db.run('DELETE FROM exam_results');
    audit(this.ctx, 'delete', 'exam_results', null, n + ' results');
    return n;
  }

  async exportExcel(rawFilter: unknown): Promise<string | null> {
    const data = this.generate(rawFilter);
    const target = await this.ctx.dialogs.saveFile({ title: 'Export report', defaultPath: 'report-' + nowIso().slice(0, 10) + '.xlsx', filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }] });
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
    add('Questions', data.questionAnalysis.map((q) => ({ Question: q.title, 'Correct answer': q.answer, Assessment: q.assessment, Attempts: q.attempts, Correct: q.correct, 'Correct %': q.correctRate, ID: q.questionId })));
    add('Categories', data.categories.map((c) => ({ Category: c.name, 'Average %': c.average, 'Share %': c.share })));
    add('Courses', data.topCourses.map((c) => ({ Course: c.title, Exams: c.exams, 'Average %': c.average, 'Pass rate %': c.passRate })));
    XLSX.writeFile(book, target);
    audit(this.ctx, 'export', 'report', null, target);
    return target;
  }
}
