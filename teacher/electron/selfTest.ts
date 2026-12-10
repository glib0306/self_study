/**
 * End-to-end self-test of the packaged Teacher app:
 *   Teacher.exe --self-test=<folder>
 * Runs on a fresh profile inside <folder>, drives the real window (clicks,
 * typing, the renderer's IPC bridge), writes self-test-report.json and
 * screenshots, and exits with 0 only when every step passed.
 */
import { BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as XLSX from 'xlsx';
import { Ctx } from './services/context';

interface Step {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PASSWORD = 'Teach2026x';

/** A deterministic pseudo-random face descriptor (128 numbers, like face-api's). */
function descriptor(seed: number, noise = 0): number[] {
  let s = seed * 9301 + 49297;
  const rnd = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
  return Array.from({ length: 128 }, (_, i) => Math.round(((rnd() - 0.5) * 0.36 + (noise ? Math.sin(i + seed) * noise : 0)) * 1e6) / 1e6);
}

export async function runSelfTest(dir: string, win: BrowserWindow, ctx: Ctx): Promise<number> {
  const steps: Step[] = [];
  const fixtures = path.join(dir, 'fixtures');
  const shots = path.join(dir, 'screenshots');
  [fixtures, shots].forEach((d) => fs.mkdirSync(d, { recursive: true }));

  // Scripted file dialogs: each call takes the next queued answer.
  const queue: Array<string[] | string | null> = [];
  ctx.dialogs = {
    openFiles: async () => {
      const next = queue.shift();
      return Array.isArray(next) ? next : next ? [next] : [];
    },
    saveFile: async () => {
      const next = queue.shift();
      return typeof next === 'string' ? next : null;
    }
  };

  const step = async <T>(name: string, fn: () => Promise<T> | T, describe?: (v: T) => string): Promise<T | null> => {
    const started = Date.now();
    try {
      const v = await fn();
      steps.push({ name, ok: true, detail: describe ? describe(v) : '', ms: Date.now() - started });
      return v;
    } catch (e) {
      steps.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e), ms: Date.now() - started });
      return null;
    }
  };
  const expect = (cond: boolean, message: string) => {
    if (!cond) throw new Error(message);
  };
  const js = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code, true) as Promise<T>;
  /** Calls the main process through the page's own bridge, exactly as the UI does. */
  const call = async <T>(channel: string, ...args: unknown[]): Promise<T> => {
    const r = await js<{ ok: boolean; value?: T; error?: string }>('window.teacherApp.invoke(' + JSON.stringify(channel) + ', ' + JSON.stringify(args) + ')');
    if (!r.ok) throw new Error(r.error || 'failed');
    return r.value as T;
  };
  const rejects = async (fn: () => Promise<unknown>, pattern?: RegExp): Promise<string> => {
    try {
      await fn();
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (pattern && !pattern.test(m)) throw new Error('unexpected error: ' + m);
      return m;
    }
    throw new Error('was accepted');
  };
  const text = () => js<string>('document.body.innerText');
  const waitFor = async (code: string, what: string, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await js<boolean>('!!(' + code + ')')) return;
      await wait(150);
    }
    throw new Error('timed out waiting for ' + what + '; screen: ' + (await text()).slice(0, 300).replace(/\s+/g, ' '));
  };
  const waitText = (t: string, ms?: number) => waitFor('document.body.innerText.indexOf(' + JSON.stringify(t) + ') >= 0', JSON.stringify(t), ms);
  const screenshot = async (name: string) => {
    const err = await js<string>('(document.querySelector("[data-error-boundary]") || {}).textContent || ""');
    expect(!err, 'render error: ' + err);
    let image = await win.webContents.capturePage();
    for (let i = 0; i < 4 && image.isEmpty(); i += 1) {
      win.showInactive();
      await wait(800);
      image = await win.webContents.capturePage();
    }
    expect(!image.isEmpty(), 'screenshot is empty');
    fs.writeFileSync(path.join(shots, name + '.png'), image.toPNG());
  };
  /** Types into a React-controlled input the way a keyboard does (native setter + input event). */
  const type = (selector: string, value: string) =>
    js<boolean>(
      '(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); if (!el) return false;' +
        ' Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ' + JSON.stringify(value) + ');' +
        ' el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()'
    ).then((ok) => expect(ok, 'input ' + selector + ' not found'));
  const click = (selector: string) =>
    js<boolean>('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); if (!el || el.disabled) return false; el.click(); return true; })()').then((ok) =>
      expect(ok, 'cannot click ' + selector)
    );
  const clickText = (tag: string, label: string) =>
    js<boolean>(
      '(() => { const el = Array.from(document.querySelectorAll(' + JSON.stringify(tag) + ')).find((b) => b.textContent.trim() === ' + JSON.stringify(label) + '); if (!el || el.disabled) return false; el.click(); return true; })()'
    ).then((ok) => expect(ok, 'cannot click "' + label + '"'));

  await waitFor('document.querySelector("[data-testid=login-card]")', 'login screen', 15000);

  /* ---------------- first start and password sign-in ---------------- */
  await step('First start asks for a teacher account (no default credentials)', async () => {
    await waitText('Create your teacher account');
    expect((await call<{ needsSetup: boolean }>('auth.status')).needsSetup, 'needsSetup is false');
    await rejects(() => call('auth.login', 'admin', 'admin'), /incorrect/);
    await screenshot('01-first-start');
  });

  await step('Reports are refused before sign-in', () => rejects(() => call('reports.count'), /sign in/));

  await step('A weak password is refused when creating the account', async () => {
    await type('input[name=displayName]', 'Ms Rivera');
    await type('input[name=username]', 'rivera');
    await type('input[name=password]', 'short1');
    await type('input[name=confirm]', 'short1');
    await clickText('button', 'Create account');
    await waitText('8-128 characters');
  });

  await step('Teacher account created in the UI and signed in', async () => {
    await type('input[name=password]', PASSWORD);
    await type('input[name=confirm]', PASSWORD);
    await clickText('button', 'Create account');
    await waitText('No examination results for this selection');
    const me = await call<{ username: string } | null>('auth.current');
    expect(!!me && me.username === 'rivera', 'not signed in');
    await screenshot('02-reports-empty');
  });

  await step('A second first-start setup is refused', () => rejects(() => call('auth.setup', { username: 'other', displayName: 'X', password: PASSWORD }), /already exists/));

  await step('The password is stored only as a scrypt hash', () => {
    ctx.db.saveNow();
    const raw = fs.readFileSync(ctx.db.file).toString('latin1');
    expect(raw.indexOf(PASSWORD) < 0, 'plaintext password in the database');
    expect(/scrypt\$16384\$8\$1\$/.test(raw), 'no scrypt hash');
  });

  /* ---------------- importing results ---------------- */
  const now = Date.now();
  const iso = (daysAgo: number, h = 10) => new Date(now - daysAgo * 86400000 + h * 60000).toISOString();
  const rec = (student: string, name: string, course: string, assessment: string, percent: number, daysAgo: number, fr: Record<string, number>, extra: object = {}) =>
    Object.assign(
      {
        studentId: 'HW-AAAA00000001:' + student,
        studentName: name,
        courseId: course,
        courseTitle: course === 'course-py' ? 'Python Basics' : 'Data Structures',
        assessmentId: assessment,
        assessmentTitle: assessment === 'exam-1' ? 'Final Exam' : 'Quiz 1',
        score: percent / 10,
        totalScore: 10,
        percent,
        passed: percent >= 60,
        categoryScores: [
          { categoryName: 'Logic', percent: percent >= 60 ? 90 : 40 },
          { categoryName: 'Syntax', percent: 45 }
        ],
        questionFractions: fr,
        takenAt: iso(daysAgo)
      },
      extra
    );
  // Windows Learning Explorer .result file (with question titles) and an older Android export saved as .json (ids only): both import.
  const windowsFile = path.join(fixtures, 'results-anna.result');
  const androidFile = path.join(fixtures, 'results-ben.json');
  const badFile = path.join(fixtures, 'not-results.result');
  fs.writeFileSync(
    windowsFile,
    '﻿' +
      JSON.stringify({
        format: 'slsp-results',
        formatVersion: 1,
        results: [
          rec('anna', 'Anna Lee', 'course-py', 'exam-1', 90, 2, { q1: 1, q2: 1, q3: 0.5 }, { questionTitles: { q1: 'Variables', q2: 'Loops', q3: 'Functions' }, questionAnswers: { q1: 'B. x = 5' } }),
          rec('anna', 'Anna Lee', 'course-ds', 'quiz-1', 70, 5, { d1: 1, d2: 0 }),
          rec('anna', 'Anna Lee', 'course-py', 'exam-1', 50, 200, { q1: 0, q2: 1, q3: 0 })
        ]
      })
  );
  fs.writeFileSync(
    androidFile,
    JSON.stringify({
      format: 'slsp-results',
      formatVersion: 1,
      results: [rec('ben', 'Ben Park', 'course-py', 'exam-1', 40, 1, { q1: 0, q2: 1, q3: 0 }), { studentId: 'broken' }, rec('ben', 'Ben Park', 'course-py', 'exam-1', 40, 1, { q1: 0, q2: 1, q3: 0 })]
    })
  );
  fs.writeFileSync(badFile, JSON.stringify({ format: 'something-else', results: [] }));

  await step('A file that is not a result file is refused and nothing is imported', async () => {
    queue.push([windowsFile, badFile]);
    await click('[data-testid=import-results]');
    await waitText('Not an examination result file');
    expect((await call<number>('reports.count')) === 0, 'results were added');
  });

  await step('Result files from Windows and Android are imported in the UI (invalid rows and duplicates skipped)', async () => {
    queue.push([windowsFile, androidFile]);
    await click('[data-testid=import-results]');
    await waitText('4 examination result(s) imported');
    expect((await call<number>('reports.count')) === 4, 'count is not 4');
    await waitText('Anna Lee', 4000).catch(() => undefined);
    await screenshot('03-overview');
  });

  await step('Importing the same files again adds nothing', async () => {
    queue.push([windowsFile, androidFile]);
    expect((await call<number>('reports.importResults')) === 0, 'duplicates added');
  });

  await step('A cracked Learning Explorer reported in a result file is shown to the teacher', async () => {
    const f = path.join(fixtures, 'results-cracked.result');
    fs.writeFileSync(
      f,
      JSON.stringify({
        format: 'slsp-results',
        formatVersion: 1,
        device: { machineId: 'HX-0A1B2C3D4E5F', cracked: true, detectedAt: new Date().toISOString(), reasons: ['Course "Web Design" was studied without an activated license.'], students: ['carl', 'dana'] },
        results: []
      })
    );
    queue.push([f]);
    await click('[data-testid=import-results]');
    await waitText('Cracked Learning Explorer reported');
    const list = await call<Array<{ machineId: string; students: string[]; reasons: string[] }>>('reports.crackedDevices');
    expect(list.length === 1 && list[0].machineId === 'HX-0A1B2C3D4E5F' && list[0].students.join(',') === 'carl,dana' && list[0].reasons.length === 1, JSON.stringify(list));
    expect((await call<number>('reports.count')) === 4, 'results changed');
    await screenshot('03b-cracked-device');
    await call('reports.dismissCrackedDevice', 'HX-0A1B2C3D4E5F');
    expect((await call<unknown[]>('reports.crackedDevices')).length === 0, 'not dismissed');
  });

  type Report = {
    students: { value: number };
    examsTaken: { value: number };
    averageScore: { value: number };
    passRate: { value: number };
    highest: number;
    lowest: number;
    distribution: Array<{ label: string; count: number }>;
    weakAreas: string[];
    studentRows: Array<{ name: string; exams: number; average: number }>;
    questionAnalysis: Array<{ questionId: string; title: string; answer: string; assessment: string; attempts: number; correct: number; correctRate: number }>;
    examAnalysis: Array<{ assessmentTitle: string; attempts: number; hardestQuestion: string }>;
  };
  await step('Report figures are correct for all time', async () => {
    const r = await call<Report>('reports.generate', { periodDays: 0 });
    expect(r.students.value === 2 && r.examsTaken.value === 4, 'students/exams ' + r.students.value + '/' + r.examsTaken.value);
    expect(r.averageScore.value === 62.5 && r.passRate.value === 50, 'average/pass ' + r.averageScore.value + '/' + r.passRate.value);
    expect(r.highest === 90 && r.lowest === 40, 'highest/lowest');
    expect(r.distribution.map((d) => d.count).join(',') === '1,1,0,1,0,1', 'distribution ' + r.distribution.map((d) => d.count).join(','));
    expect(r.weakAreas.indexOf('Syntax') >= 0, 'weak areas');
    const anna = r.studentRows.filter((s) => s.name === 'Anna Lee')[0];
    expect(!!anna && anna.exams === 3 && anna.average === 70, 'Anna row');
    const q1 = r.questionAnalysis.filter((q) => q.questionId === 'q1')[0];
    expect(!!q1 && q1.title === 'Variables' && q1.attempts === 3 && q1.correct === 1 && q1.correctRate === 33.3, 'q1 ' + JSON.stringify(q1));
    expect(!!q1 && q1.answer === 'B. x = 5' && q1.assessment === 'Final Exam', 'q1 answer ' + JSON.stringify(q1));
    const d2 = r.questionAnalysis.filter((q) => q.questionId === 'd2')[0];
    expect(!!d2 && d2.title === 'd2' && d2.answer === '', 'question without a title shows its id');
    const exam = r.examAnalysis.filter((e) => e.assessmentTitle === 'Final Exam')[0];
    expect(!!exam && exam.attempts === 3 && exam.hardestQuestion === 'Functions', 'exam analysis ' + JSON.stringify(exam));
    return r;
  }, (r) => r.examsTaken.value + ' exams, average ' + r.averageScore.value + '%');

  await step('Filters: last 30 days, course and assessment', async () => {
    const d30 = await call<Report>('reports.generate', { periodDays: 30 });
    expect(d30.examsTaken.value === 3, '30 days: ' + d30.examsTaken.value);
    const courses = await call<Array<{ id: string; title: string }>>('reports.courses');
    expect(courses.map((c) => c.title).join('|') === 'Data Structures|Python Basics', 'courses ' + JSON.stringify(courses));
    const py = await call<Report>('reports.generate', { courseId: 'course-py', periodDays: 0 });
    expect(py.examsTaken.value === 3, 'course filter');
    const assessments = await call<Array<{ id: string }>>('reports.assessments', 'course-ds');
    expect(assessments.length === 1 && assessments[0].id === 'quiz-1', 'assessments');
    const quiz = await call<Report>('reports.generate', { courseId: 'course-ds', assessmentId: 'quiz-1', periodDays: 0 });
    expect(quiz.examsTaken.value === 1 && quiz.averageScore.value === 70, 'assessment filter');
    await rejects(() => call('reports.generate', { courseId: "x' OR 1=1 --" }), /Invalid/);
  });

  await step('Every report tab displays in the UI', async () => {
    await js('(() => { const s = document.querySelectorAll("select.select")[2]; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "0"); s.dispatchEvent(new Event("change", { bubbles: true })); })()');
    await wait(600);
    const tabs: Array<[string, string]> = [
      ['Student Performance', 'Ben Park'],
      ['Exam Analysis', 'Final Exam'],
      ['Question Analysis', 'Variables'],
      ['Course Usage', 'Data Structures'],
      ['Overview', 'Score Distribution']
    ];
    for (let i = 0; i < tabs.length; i += 1) {
      await clickText('button.tab', tabs[i][0]);
      await waitText(tabs[i][1], 4000);
      await screenshot('04-tab-' + (i + 1) + '-' + tabs[i][0].toLowerCase().replace(/\s+/g, '-'));
    }
  });

  await step('Excel export contains every sheet', async () => {
    const file = path.join(fixtures, 'report.xlsx');
    queue.push(file);
    expect((await call<string>('reports.exportExcel', { periodDays: 0 })) === file, 'path');
    const book = XLSX.readFile(file);
    expect(['Overview', 'Score distribution', 'Students', 'Exam analysis', 'Questions', 'Categories', 'Courses'].every((s) => book.SheetNames.indexOf(s) >= 0), 'sheets ' + book.SheetNames.join(','));
    const students = XLSX.utils.sheet_to_json<Record<string, unknown>>(book.Sheets.Students);
    expect(students.length === 2, 'student rows');
  });

  await step('PDF export writes a PDF of the report', async () => {
    const file = path.join(fixtures, 'report.pdf');
    queue.push(file);
    expect((await call<string>('reports.exportPdf')) === file, 'path');
    expect(fs.readFileSync(file).slice(0, 5).toString() === '%PDF-' && fs.statSync(file).size > 10000, 'not a PDF');
  });

  /* ---------------- sign-out, password sign-in, lockout ---------------- */
  await step('Sign out, wrong password refused, sign in with the password in the UI', async () => {
    await click('[data-testid=logout]');
    await waitFor('document.querySelector("[data-testid=tab-password]")', 'sign-in screen');
    await rejects(() => call('reports.count'), /sign in/);
    await type('input[name=username]', 'rivera');
    await type('input[name=password]', 'Wrong2026x');
    await clickText('button', 'Sign in');
    await waitText('The username or password is incorrect.');
    await screenshot('05-wrong-password');
    await type('input[name=username]', 'rivera');
    await type('input[name=password]', PASSWORD);
    await clickText('button', 'Sign in');
    await waitText('Import Results');
  });

  await step('Five wrong passwords lock the account', async () => {
    await call('auth.addTeacher', { username: 'kim', displayName: 'Mr Kim', password: PASSWORD });
    for (let i = 0; i < 5; i += 1) await rejects(() => call('auth.login', 'kim', 'Wrong2026x'), /incorrect/);
    await rejects(() => call('auth.login', 'kim', PASSWORD), /Too many failed attempts/);
    await call('auth.login', 'rivera', PASSWORD);
  });

  /* ---------------- face sign-in ---------------- */
  await step('Face recognition models load offline from the app files', async () => {
    await waitFor('typeof window.__tcFace === "function"', 'face test hook', 20000);
    const blank = await js<string>('(() => { const c = document.createElement("canvas"); c.width = 320; c.height = 240; const g = c.getContext("2d"); g.fillStyle = "#888"; g.fillRect(0, 0, 320, 240); return c.toDataURL("image/png"); })()');
    const found = await js<number[][]>('window.__tcFace(' + JSON.stringify(blank) + ')');
    expect(Array.isArray(found) && found.length === 0, 'faces found in a blank image: ' + (found && found.length));
    return js<string>('window.faceapi.tf.getBackend()');
  }, (b) => 'backend ' + b);

  const me = descriptor(7);
  const other = descriptor(31);
  await step('Face enrollment needs consent and consistent samples', async () => {
    await rejects(() => call('auth.enrollFace', [me, me, me], false), /consent/);
    await rejects(() => call('auth.enrollFace', [me, other, me], true), /differ too much/);
    await rejects(() => call('auth.enrollFace', [me.slice(0, 10)], true), /Invalid face data/);
  });

  await step('Face template is enrolled and stored encrypted', async () => {
    const a = await call<{ hasFace: boolean }>('auth.enrollFace', [me, descriptor(7, 0.005), descriptor(7, 0.008)], true);
    expect(a.hasFace, 'hasFace false');
    ctx.db.saveNow();
    const raw = fs.readFileSync(ctx.db.file).toString('latin1');
    expect(raw.indexOf(String(me[0])) < 0 && raw.indexOf(String(me[1])) < 0, 'template stored in plaintext');
  });

  await step('Account page shows face sign-in as set up', async () => {
    // Reloaded so the page reads the account as the main process now has it.
    await js('window.location.reload(), true');
    await waitFor('typeof window.__tcNavigate === "function"', 'signed-in shell', 15000);
    await js('window.__tcNavigate("account"), true');
    await waitText('Teachers on this computer');
    await waitText('Face sign-in is set up');
    await screenshot('06-account');
  });

  await step('The same face cannot be enrolled for another teacher', async () => {
    await call('auth.logout');
    await call('auth.addTeacher', { username: 'x', displayName: 'x', password: PASSWORD }).then(
      () => {
        throw new Error('signed out but addTeacher worked');
      },
      () => undefined
    );
    await call('auth.login', 'rivera', PASSWORD);
    await call('auth.addTeacher', { username: 'lopez', displayName: 'Ms Lopez', password: PASSWORD });
    await call('auth.login', 'lopez', PASSWORD);
    await rejects(() => call('auth.enrollFace', [descriptor(7, 0.003), descriptor(7, 0.004), descriptor(7, 0.002)], true), /already registered/);
    await call('auth.logout');
  });

  await step('Face sign-in identifies the enrolled teacher', async () => {
    const a = await call<{ username: string }>('auth.faceLogin', descriptor(7, 0.01));
    expect(a.username === 'rivera', 'signed in as ' + a.username);
    await call('auth.logout');
  });

  await step('An unknown face is refused, and repeated misses pause face sign-in', async () => {
    await rejects(() => call('auth.faceLogin', other), /not recognised/);
    for (let i = 0; i < 4; i += 1) await rejects(() => call('auth.faceLogin', descriptor(100 + i)), /not recognised/);
    await rejects(() => call('auth.faceLogin', descriptor(7, 0.01)), /Too many unrecognised/);
    expect((await call<unknown>('auth.current')) === null, 'signed in after refusals');
  });

  await step('Sign-in screen offers face recognition with the camera', async () => {
    await js('window.location.reload(), true');
    await waitFor('document.querySelector("[data-testid=tab-face]")', 'sign-in tabs', 15000);
    await click('[data-testid=tab-face]');
    await waitFor('document.querySelector(".camera")', 'camera view', 15000);
    // Either the camera streams (a real webcam) or the page says why it cannot.
    await waitFor('(() => { const v = document.querySelector(".camera video"); return (v && v.videoWidth > 0) || document.querySelector(".camera-error"); })()', 'camera stream or camera error', 20000);
    await wait(1500);
    await screenshot('07-face-sign-in');
    const camera = await js<string>('(() => { const v = document.querySelector(".camera video"); return v && v.videoWidth ? "camera streaming " + v.videoWidth + "x" + v.videoHeight : document.querySelector(".camera-error").textContent; })()');
    const status = await js<string>('(document.querySelector("[data-testid=face-status]") || {}).textContent || ""');
    return camera + '; ' + status.trim();
  }, (s) => s);

  await step('Password sign-in still works and face data can be deleted', async () => {
    await call('auth.login', 'rivera', PASSWORD);
    const a = await call<{ hasFace: boolean }>('auth.removeFace');
    expect(!a.hasFace, 'face still set');
    expect(!(await call<{ faceEnrolled: boolean }>('auth.status')).faceEnrolled, 'status still reports face');
  });

  await step('Password change requires the current password', async () => {
    await rejects(() => call('auth.changePassword', 'nope', 'Newpass2026'), /current password/);
    await call('auth.changePassword', PASSWORD, 'Newpass2026');
    await call('auth.logout');
    await rejects(() => call('auth.login', 'rivera', PASSWORD), /incorrect/);
    await call('auth.login', 'rivera', 'Newpass2026');
  });

  await step('Clearing results empties the reports', async () => {
    expect((await call<number>('reports.clearResults')) === 4, 'cleared count');
    expect(!(await call<{ hasData: boolean }>('reports.generate', {})).hasData, 'still has data');
  });

  await step('Audit log records sign-ins, imports and exports', () => {
    const actions = ctx.db.all<{ action: string }>('SELECT DISTINCT action FROM audit_log').map((r) => r.action);
    ['setup', 'login', 'login_failed', 'import', 'export', 'face_enroll', 'face_remove', 'password_change', 'delete'].forEach((a) => expect(actions.indexOf(a) >= 0, 'missing ' + a));
  });

  const failed = steps.filter((s) => !s.ok).length;
  fs.writeFileSync(path.join(dir, 'self-test-report.json'), JSON.stringify({ app: 'Teacher', version: ctx.appVersion, passed: steps.length - failed, failed, steps }, null, 2));
  return failed === 0 ? 0 : 1;
}
