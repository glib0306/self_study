/**
 * End-to-end self-test, started with `--self-test=<folder>`.
 *
 * Runs against a throw-away profile inside <folder> (never the user's data):
 * creates an administrator, a course with all content types and all seven
 * question types, builds, verifies and re-imports an encrypted .pau, issues
 * and validates QR-only licenses (and older number-based ones), runs code, makes a backup, then screenshots every
 * screen. Writes <folder>/self-test-report.json and exits 0 only if all passed.
 */
import { BrowserWindow, nativeImage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { ApiHandlers } from './api';
import { Ctx } from './services/context';
import { generateKeyPairSync } from 'crypto';
import { KeyStore } from './services/keyStore';
import {
  buildPurchaseRequest,
  DeviceKeys,
  generateDeviceKeys,
  issueLicenseToken,
  parseLicenseToken,
  unwrapLicenseKey,
  verifyIssuerCertificate,
  writeContainer
} from './services/pauCrypto';
import { newId } from './util/common';

interface Step {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makePng(file: string, width: number, height: number): void {
  const buf = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const sky = y < height * 0.55;
      const mountain = Math.abs(x - width / 2) < (y - height * 0.2) * 0.9 && !sky ? true : Math.abs(x - width / 2) < (y - height * 0.2) * 0.9;
      buf[i] = mountain ? 90 : sky ? 235 : 60; // B
      buf[i + 1] = mountain ? 110 : sky ? 200 : 150; // G
      buf[i + 2] = mountain ? 120 : sky ? 140 : 70; // R
      buf[i + 3] = 255;
    }
  fs.writeFileSync(file, nativeImage.createFromBitmap(buf, { width, height }).toPNG());
}

function makeWav(file: string, seconds: number): void {
  const rate = 8000;
  const n = rate * seconds;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8, 'latin1');
  h.write('fmt ', 12, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

export async function runSelfTest(dir: string, win: BrowserWindow, ctx: Ctx, api: ApiHandlers, keys: KeyStore): Promise<number> {
  const steps: Step[] = [];
  const fixtures = path.join(dir, 'fixtures');
  const shots = path.join(dir, 'screenshots');
  fs.mkdirSync(fixtures, { recursive: true });
  fs.mkdirSync(shots, { recursive: true });

  // Scripted dialogs: each call takes the next queued answer.
  const queue: Array<string[] | string | null> = [];
  ctx.dialogs = {
    openFiles: async () => {
      const next = queue.shift();
      return Array.isArray(next) ? next : next ? [next] : [];
    },
    saveFile: async () => {
      const next = queue.shift();
      return typeof next === 'string' ? next : null;
    },
    openDirectory: async () => {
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

  const png = path.join(fixtures, 'mountain.png');
  const wav = path.join(fixtures, 'lesson01.wav');
  const zip = path.join(fixtures, 'resources.zip');
  const java = path.join(fixtures, 'Main.java');
  makePng(png, 480, 300);
  makeWav(wav, 2);
  fs.writeFileSync(java, 'public class Main {\n  public static void main(String[] args) {\n    int a = 5;\n    int b = 3;\n    System.out.println(a + b);\n  }\n}\n');
  await writeContainer(zip, [
    { path: 'readme.txt', data: Buffer.from('Course resources') },
    { path: 'src/Main.java', file: java }
  ]);

  await step('Create first administrator', () => api.auth.setup('admin', 'Administrator', 'Admin12345'), (u) => u.username);
  await step('Wrong password is rejected', async () => {
    api.auth.logout();
    let rejected = false;
    try {
      api.auth.login('admin', 'wrong-password1');
    } catch (e) {
      rejected = true;
    }
    expect(rejected, 'wrong password accepted');
    api.auth.login('admin', 'Admin12345');
  });
  await step('Create course creator account', () => api.users.create('editor1', 'Editor One', 'course_creator', 'Editor12345'), (u) => u.role);

  const course = await step('Create course', () =>
    api.courses.create({ title: 'Computer Programming', code: 'CP001', description: 'A complete course for learning computer programming from basics to practical projects.' })
  );
  if (!course) return finish();
  await step('Update course objectives', () =>
    api.courses.update(course.id, {
      objectives: ['Understand programming fundamentals', 'Master Java programming', 'Apply object-oriented concepts', 'Build practical projects'],
      status: 'in_progress'
    })
  );
  const ch1 = await step('Create chapters', () => api.chapters.create(course.id, 'Chapter 1: Introduction'));
  const ch2 = await step('Create chapter 2', () => api.chapters.create(course.id, 'Chapter 2: Java Basics'));
  if (!ch1 || !ch2) return finish();
  const s11 = await step('Create sections', () => api.sections.create(ch1.id, 'Section 1.1 Overview'));
  await step('Create section 1.2', () => api.sections.create(ch1.id, 'Section 1.2 Environment Setup'));
  const s21 = await step('Create section 2.1', () => api.sections.create(ch2.id, 'Section 2.1 Syntax'));
  const s22 = await step('Create section 2.2', () => api.sections.create(ch2.id, 'Section 2.2 Variables'));
  if (!s11 || !s21 || !s22) return finish();
  await step('Move and rename (CRUD)', () => {
    api.sections.move(s21.id, ch2.id, 1);
    const tmp = api.chapters.create(course.id, 'Temporary chapter');
    api.chapters.rename(tmp.id, 'Renamed chapter');
    api.chapters.remove(tmp.id);
    const tree = api.courses.tree();
    expect(tree[0].chapters.length === 2, 'expected 2 chapters');
    expect(tree[0].chapters[1].sections[1].id === s21.id, 'move did not reorder');
    api.sections.move(s21.id, ch2.id, 0);
  });

  queue.push(png);
  const image = await step('Upload image (type detected by content)', () => api.media.upload(null, 'image', false).then((a) => a[0]), (a) => a.mimeType + ' ' + a.width + 'x' + a.height);
  queue.push(wav);
  const audio = await step('Upload audio', () => api.media.upload(null, 'audio', false).then((a) => a[0]));
  queue.push(zip);
  const zipAsset = await step('Upload ZIP (integrity validated)', () => api.media.upload(null, 'zip', false).then((a) => a[0]));
  queue.push(java);
  const code = await step('Upload source code', () => api.media.upload(null, 'code', false).then((a) => a[0]));
  if (!image || !audio || !zipAsset || !code) return finish();
  await step('Reject a file whose content does not match its type', async () => {
    const fake = path.join(fixtures, 'fake.png');
    fs.writeFileSync(fake, 'not really an image');
    queue.push(fake);
    let rejected = false;
    try {
      await api.media.upload(null, 'image', false);
    } catch (e) {
      rejected = true;
    }
    expect(rejected, 'fake image accepted');
  });
  await step('Validate ZIP attachment', () => api.media.validateZip(zipAsset.id), (v) => (v.valid ? 'valid, ' : 'INVALID, ') + v.entryCount + ' entries');

  await step('Write section document (text, code, table, formula, image)', () =>
    api.sections.update(s22.id, {
      tags: ['java', 'variable', 'basic'],
      doc: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '2.2 Variables' }] },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'A ' },
              { type: 'text', text: 'variable', marks: [{ type: 'textStyle', attrs: { color: '#2563eb' } }] },
              { type: 'text', text: ' is a named memory location used to store data that can change during program execution.' }
            ]
          },
          { type: 'codeBlock', attrs: { language: 'java' }, content: [{ type: 'text', text: 'int age = 18;\ndouble price = 19.99;\nString name = "Student";' }] },
          {
            type: 'table',
            content: [
              { type: 'tableRow', content: ['Data Type', 'Description', 'Example'].map((t) => ({ type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })) },
              { type: 'tableRow', content: ['int', 'Stores an integer value', 'int count = 10;'].map((t) => ({ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })) },
              { type: 'tableRow', content: ['double', 'Stores a floating-point value', 'double pi = 3.14;'].map((t) => ({ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })) }
            ]
          },
          { type: 'paragraph', content: [{ type: 'text', text: 'Mathematical formula:' }] },
          { type: 'mathBlock', attrs: { latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}' } },
          { type: 'image', attrs: { assetId: image.id, alt: 'Mountain' } },
          { type: 'paragraph', content: [{ type: 'text', text: 'Unsafe link', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] }
        ]
      }
    })
  );
  await step('Unsafe content is stripped', () => {
    const s = api.sections.get(s22.id);
    expect(JSON.stringify(s.doc).indexOf('javascript:') < 0, 'javascript: link kept');
  });
  await step('Save revision (version history)', () => api.sections.saveRevision(s22.id), (r) => (r ? 'saved' : 'unchanged'));
  await step('Attach code, media and ZIP materials', () => {
    api.media.linkToSection(code.id, s22.id);
    api.media.linkToSection(image.id, s22.id);
    api.media.linkToSection(zipAsset.id, s22.id);
    return api.materials.list(s22.id).length;
  }, (n) => n + ' materials');

  await step('Run Python code (sandboxed process)', async () => {
    const r = await api.code.runPython('print(sum(range(1, 11)))', '');
    expect(r.stdout.trim() === '55', 'stdout=' + r.stdout + ' stderr=' + r.stderr);
    return r;
  }, (r) => r.durationMs + ' ms');
  await step('Python timeout kills runaway code', async () => {
    api.settings.update({ codeTimeoutSeconds: 2 });
    const r = await api.code.runPython('while True: pass', '');
    api.settings.update({ codeTimeoutSeconds: 10 });
    expect(r.timedOut, 'not timed out');
  });
  if (api.code.environment().java) {
    await step('Run Java code', async () => {
      const r = await api.code.runJava(fs.readFileSync(java, 'utf8'), '');
      expect(r.stdout.trim() === '8', 'stdout=' + r.stdout + ' stderr=' + r.stderr);
    });
  }

  // Seven question types.
  const q = (type: string, title: string, spec: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    step('Question: ' + title, () => {
      const created = api.questions.create(s22.id, type, title);
      return api.questions.update(created.id, Object.assign({ spec: Object.assign({ type }, spec), weight: 10, categoryId: 'cat-application', difficulty: 'medium' }, extra));
    });
  const o = (text: string) => ({ id: newId(), text, imageAssetId: null });
  const sc = [o('5'), o('3'), o('8'), o('53')];
  await q('single_choice', 'Figure: Select Output', { options: sc, correctOptionId: sc[2].id, shuffle: false }, {
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Select the correct output of the following Java program.' }] }, { type: 'codeBlock', attrs: { language: 'java' }, content: [{ type: 'text', text: fs.readFileSync(java, 'utf8') }] }] }
  });
  const mc = [o('int'), o('String'), o('double'), o('boolean')];
  await q('multiple_choice', 'Primitive Types', { options: mc, correctOptionIds: [mc[0].id, mc[2].id, mc[3].id], shuffle: true }, { categoryId: 'cat-theory', scoringMode: 'partial' });
  await q('fill_blank', 'Fill in: Variable Value', { template: 'int x = 5; x += 2; // x is now [[1]]', blanks: [{ id: '1', acceptedAnswers: ['7'], caseSensitive: false }] }, { categoryId: 'cat-math', difficulty: 'easy' });
  await q('matching', 'Data Type Matching', { pairs: [{ id: newId(), left: 'int', right: '42' }, { id: newId(), left: 'double', right: '3.14' }, { id: newId(), left: 'String', right: '"Hi"' }], distractors: ['true'] }, { categoryId: 'cat-theory' });
  await q('figure_selection', 'Figure: Find the Peak', { imageAssetId: image.id, regions: [{ id: newId(), label: 'Peak', x: 0.4, y: 0.1, width: 0.2, height: 0.3, correct: true }, { id: newId(), label: 'Sky', x: 0, y: 0, width: 0.3, height: 0.3, correct: false }] }, { categoryId: 'cat-creativity' });
  const au = [o('A 440 Hz tone'), o('Speech'), o('Silence')];
  await q('audio_listening', 'Listen: Code Explanation', { audioAssetId: audio.id, maxPlays: 2, answerMode: 'single_choice', options: au, correctOptionIds: [au[0].id], acceptedAnswers: [], caseSensitive: false });
  await q('jigsaw', 'Jigsaw: Program Puzzle', { imageAssetId: image.id, rows: 3, cols: 3, timeLimitSeconds: 120 }, { difficulty: 'hard', weight: 15, categoryId: 'cat-creativity' });

  const all = api.questions.list({ courseId: course.id });
  await step('All seven question types valid', () => expect(all.length === 7 && new Set(all.map((x) => x.type)).size === 7, all.length + ' questions'));
  await step('Custom assessment category', () => api.categories.create('Logical Thinking', 'Reasoning about program flow'));
  const assessment = await step('Create assessment', () => {
    const a = api.assessments.create(course.id, 'Midterm Exam');
    return api.assessments.update(a.id, { type: 'midterm', durationMinutes: 90, totalScore: 100, passingScore: 60, questionIds: all.map((x) => x.id), scoringMethod: 'comprehensive', status: 'published' });
  });
  await step('Question bank export/import', async () => {
    const out = path.join(fixtures, 'questions.json');
    queue.push(out);
    await api.questions.exportFile(all.map((x) => x.id));
    queue.push(out);
    const n = await api.questions.importFile(s11.id);
    expect(n === 7, 'imported ' + n);
  });

  api.courses.update(course.id, { status: 'ready' });
  const pkg = await step('Build encrypted .pau (collect, encrypt, package, verify)', () =>
    api.packages.build({ courseId: course.id, versionLabel: '1.0.0', authMode: 'qr_offline', includeMaterials: true, includeCodeAndZip: true, includeQuestions: true, sectionIds: null, compress: true, publish: true })
  , (p) => p.fileName + ' ' + p.size + ' bytes, verified=' + p.verified);
  if (pkg) {
    await step('Verify package integrity', async () => {
      const r = await api.packages.verify(pkg.id);
      expect(r.ok, JSON.stringify(r.checks.filter((c) => !c.ok)));
      return r;
    }, (r) => r.checks.length + ' checks passed');
    await step('Tampered package is rejected', async () => {
      const bad = path.join(fixtures, 'tampered.pau');
      const bytes = fs.readFileSync(pkg.filePath);
      bytes[Math.floor(bytes.length / 2)] ^= 0xff;
      fs.writeFileSync(bad, bytes);
      queue.push(bad);
      const r = await api.packages.verifyFile();
      expect(!!r && !r.ok, 'tampering not detected');
    });
    await step('Package does not contain plaintext content', () => {
      const bytes = fs.readFileSync(pkg.filePath).toString('latin1');
      expect(bytes.indexOf('named memory location') < 0 && bytes.indexOf('Data Type Matching') < 0, 'plaintext found in package');
    });
    await step('Import .pau as a new course', async () => {
      queue.push(pkg.filePath);
      const r = await api.courses.importCourse();
      expect(!!r && api.questions.list({ courseId: r.courseId }).length === 14, 'import incomplete');
      return r;
    }, (r) => (r ? r.title : ''));
    await step('Build v1.1.0 draft', () => api.packages.build({ courseId: course.id, versionLabel: '1.1.0', authMode: 'qr_offline', includeMaterials: true, includeCodeAndZip: true, includeQuestions: true, sectionIds: null, compress: true, publish: false }));

    // Learning Explorer installations: their device keys and signed purchase requests (SLSP-REQ2).
    const deviceKeys: Record<string, DeviceKeys> = {};
    const keysOf = (machine: string) => (deviceKeys[machine] = deviceKeys[machine] || generateDeviceKeys());
    const request = (machine: string, packageId = pkg.id) =>
      buildPurchaseRequest({ courseId: (course as { id: string }).id, packageId, machineId: machine, courseTitle: 'Computer Programming' }, keysOf(machine));
    const failsWith = (fn: () => unknown, pattern: RegExp) => {
      try {
        fn();
      } catch (e) {
        expect(pattern.test(e instanceof Error ? e.message : String(e)), 'unexpected error: ' + String(e));
        return;
      }
      throw new Error('was accepted (expected ' + pattern + ')');
    };
    const machines = ['HW-9C4A2E7B1D8F', 'HW-3F7D8C5E2A90', 'HW-A12E9F4C7B66', 'HW-6B3C1D9E8A77', 'HW-11AA22BB33CC'];
    const licenses = await step('Generate machine-bound QR licenses from purchase requests', () =>
      api.licenses.generate({ packageId: pkg.id, licenseType: 'machine_bound', quantity: 5, prefix: 'CP', validityDays: 0, requests: machines.map((m) => request(m)), buyerName: 'Test buyer', buyerContact: '', price: 49, currency: 'USD', notes: '' })
    );
    await step('Machine identifiers alone, unsigned, changed and other-package requests are refused', () => {
      const gen = (requests: string[]) => api.licenses.generate({ packageId: pkg.id, licenseType: 'machine_bound', quantity: requests.length, prefix: 'CP', validityDays: 0, requests, buyerName: '', buyerContact: '', price: 0, currency: 'USD', notes: '' });
      const before = api.licenses.stats().total;
      failsWith(() => gen(['HW-9C4A2E7B1D8F']), /device ID alone/);
      failsWith(() => gen(['SLSP-REQ1.' + Buffer.from(JSON.stringify({ v: 1, c: 'x', p: pkg.id, m: 'HW-9C4A2E7B1D8F' })).toString('base64').replace(/=+$/, '')]), /older Learning Explorer/);
      const parts = request('HW-F0F0F0F0F0F0').split('.');
      const body = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
      body.m = 'HW-0A0A0A0A0A0A';
      failsWith(() => gen([parts[0] + '.' + Buffer.from(JSON.stringify(body)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '.' + parts[2]]), /signature is invalid/);
      failsWith(() => gen([request('HW-F0F0F0F0F0F0', 'another-package-id')]), /another course package/);
      failsWith(() => api.licenses.bind((licenses as Array<{ id: string }>)[2].id, 'HW-ABCDEF123456'), /device ID alone/);
      expect(api.licenses.stats().total === before, 'licenses created by a refused request');
    });
    await step('Generate unbound licenses', () => api.licenses.generate({ packageId: pkg.id, licenseType: 'machine_bound', quantity: 3, prefix: 'CP', validityDays: 365, requests: [], buyerName: '', buyerContact: '', price: 49, currency: 'USD', notes: '' }));
    if (licenses) {
      await step('Activate, revoke, rebind licenses', () => {
        api.licenses.activate(licenses[0].id);
        api.licenses.activate(licenses[1].id);
        api.licenses.revoke(licenses[4].id);
        api.licenses.bind(licenses[2].id, request('HW-ABCDEF123456'));
        const st = api.licenses.stats();
        expect(st.total === 8 && st.activated === 2 && st.revoked === 1 && st.unbound === 3, JSON.stringify(st));
      });
      const publisherDer = () => keys.publisher().publicKeyDer;
      await step('QR license validates and unlocks the key on the requesting machine only (no number needed)', async () => {
        const qr = await api.licenses.qr(licenses[0].id);
        const ok = api.licenses.validate(qr.text, null, 'HW-9C4A2E7B1D8F');
        expect(ok.valid, JSON.stringify(ok.checks));
        expect(ok.checks.some((c) => c.label === 'Encrypted to the device key' && c.ok), 'device key not checked');
        const payload = parseLicenseToken(qr.text, publisherDer());
        expect(unwrapLicenseKey(payload, null, keysOf('HW-9C4A2E7B1D8F')).length === 32, 'QR alone did not unlock the key on its machine');
        failsWith(() => unwrapLicenseKey(payload, null, generateDeviceKeys()), /another installation/);
        const withNumber = api.licenses.validate(qr.text, qr.licenseNumber, 'HW-9C4A2E7B1D8F');
        expect(withNumber.valid, JSON.stringify(withNumber.checks));
        const wrongMachine = api.licenses.validate(qr.text, null, 'HW-000000000000');
        expect(!wrongMachine.valid, 'other machine accepted');
        const otherNumber = api.licenses.validate(qr.text, 'CP-0000-0000-0000-0000', 'HW-9C4A2E7B1D8F');
        expect(!otherNumber.valid, 'a license number of another license was reported as matching');
        const revokedQr = await api.licenses.qr(licenses[4].id);
        expect(!api.licenses.validate(revokedQr.text, null, '').valid, 'revoked license accepted');
        expect(qr.text.indexOf(qr.licenseNumber) < 0, 'license number exposed in QR');
      });
      await step('Machine-bound licenses are QR-only version 3 (device key), floating ones version 2', async () => {
        const qr = await api.licenses.qr(licenses[0].id);
        const payload = parseLicenseToken(qr.text, publisherDer());
        expect(payload.v === 3 && !!payload.x && !!payload.d, 'payload version ' + payload.v);
        expect(!qr.needsNumber, 'QR reported as needing the number');
        failsWith(() => unwrapLicenseKey(payload), /.+/);
        const floating = api.licenses.generate({ packageId: pkg.id, licenseType: 'floating', quantity: 1, prefix: 'CP', validityDays: 0, requests: [], buyerName: '', buyerContact: '', price: 0, currency: 'USD', notes: '' })[0];
        const fp = parseLicenseToken((await api.licenses.qr(floating.id)).text, publisherDer());
        expect(fp.v === 2 && unwrapLicenseKey(fp).length === 32, 'floating license is not version 2');
        api.licenses.remove(floating.id);
        return payload.v + ' / ' + fp.v;
      }, (v) => 'payload v' + v);

      // An older (version 1) license as stored by earlier editor versions.
      const plantV1 = (licenseId: string) => {
        const r = ctx.db.get<{ n: string; c: string; p: string; t: string; b: string | null; v: string | null; pk: string; k: string }>(
          'SELECT l.license_number AS n, l.course_id AS c, l.package_id AS p, l.license_type AS t, l.bind_id AS b, l.valid_until AS v, ck.protected_key AS pk, ck.key_id AS k ' +
            'FROM licenses l JOIN course_keys ck ON ck.package_id = l.package_id WHERE l.id = :id',
          { id: licenseId }
        );
        if (!r) throw new Error('license or content key missing');
        const token = issueLicenseToken(
          { licenseId, licenseNumber: r.n, courseId: r.c, packageId: r.p, keyId: r.k, machineBound: r.t === 'machine_bound', bindId: r.b, validUntil: r.v, issuedAt: new Date().toISOString(), qrOnly: false },
          keys.unprotectKey(r.pk),
          keys.publisher().privateKey
        );
        ctx.db.run('UPDATE licenses SET qr_payload = :qr WHERE id = :id', { qr: token, id: licenseId });
        return token;
      };
      await step('Older v1 license still needs its number; a wrong number is rejected', async () => {
        const token = plantV1(licenses[3].id);
        const qr = await api.licenses.qr(licenses[3].id);
        expect(qr.text === token && qr.needsNumber, 'v1 token not kept');
        expect(parseLicenseToken(token, publisherDer()).v === 1, 'not a v1 token');
        const ok = api.licenses.validate(token, qr.licenseNumber, 'HW-6B3C1D9E8A77');
        expect(ok.valid && ok.checks.some((c) => c.label === 'License number unlocks content key' && c.ok), JSON.stringify(ok.checks));
        const wrongNumber = api.licenses.validate(token, 'CP-0000-0000-0000-0000', 'HW-6B3C1D9E8A77');
        expect(!wrongNumber.valid, 'wrong license number accepted');
        let rejected = false;
        try {
          unwrapLicenseKey(parseLicenseToken(token, publisherDer()));
        } catch (e) {
          rejected = true;
        }
        expect(rejected, 'v1 key unwrapped without the number');
      });
      await step('Rebind and validity change reissue older licenses as QR-only version 3', async () => {
        const before = (await api.licenses.qr(licenses[3].id)).text;
        api.licenses.bind(licenses[3].id, request('HW-77EE88FF99AA'));
        const rebound = await api.licenses.qr(licenses[3].id);
        const p1 = parseLicenseToken(rebound.text, publisherDer());
        expect(rebound.text !== before && p1.v === 3 && p1.b === 'HW-77EE88FF99AA' && !rebound.needsNumber, 'rebind did not issue a v3 token');
        expect(unwrapLicenseKey(p1, null, keysOf('HW-77EE88FF99AA')).length === 32, 'rebound key not recovered');
        failsWith(() => unwrapLicenseKey(p1, null, keysOf('HW-6B3C1D9E8A77')), /another installation/);
        expect(api.licenses.validate(rebound.text, null, 'HW-77EE88FF99AA').valid, 'rebound QR not valid');
        plantV1(licenses[1].id);
        api.licenses.extend(licenses[1].id, new Date(Date.now() + 400 * 86400000).toISOString());
        const extended = await api.licenses.qr(licenses[1].id);
        const p2 = parseLicenseToken(extended.text, publisherDer());
        expect(p2.v === 3 && !!p2.e && unwrapLicenseKey(p2, null, keysOf('HW-3F7D8C5E2A90')).length === 32, 'extend did not issue a v3 token');
        expect(api.licenses.validate(extended.text, null, 'HW-3F7D8C5E2A90').valid, 'extended QR not valid');
        // A license bound before device keys existed cannot be reissued until it is bound again from a request.
        ctx.db.run('UPDATE licenses SET device_key = NULL WHERE id = :id', { id: licenses[1].id });
        failsWith(() => api.licenses.extend(licenses[1].id, null), /Bind it again with a purchase request/);
        api.licenses.bind(licenses[1].id, request('HW-3F7D8C5E2A90'));
        api.licenses.extend(licenses[1].id, null);
        return p1.v;
      }, (v) => 'rebind/extend -> v' + v);
    }
  }

  await step('Link a QR License Number Generator (issuer certificate)', async () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const reqFile = path.join(fixtures, 'generator.slspreq');
    fs.writeFileSync(
      reqFile,
      JSON.stringify({
        format: 'slsp-issuer-request',
        formatVersion: 1,
        name: 'QR License Generator',
        issuerKey: (ec.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64'),
        escrowKey: rsa.publicKey.export({ type: 'spki', format: 'pem' }),
        createdAt: new Date().toISOString()
      })
    );
    const certFile = path.join(fixtures, 'generator.slspcert');
    queue.push(reqFile);
    queue.push(certFile);
    const r = await api.packages.linkGenerator({ validityYears: 3 });
    if (!r) throw new Error('cancelled');
    const f = JSON.parse(fs.readFileSync(certFile, 'utf8'));
    const cert = verifyIssuerCertificate(f.certificate, Buffer.from(f.publisherKey, 'base64'));
    if (cert.key !== (ec.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64')) throw new Error('certificate for the wrong key');
    if (JSON.stringify(f).indexOf('PRIVATE') >= 0) throw new Error('private key in certificate file');
    if (api.packages.licenseServerKey() !== f.escrowFingerprint) throw new Error('escrow key not installed');
    return cert.na;
  }, (na) => 'valid until ' + String(na).slice(0, 10));
  await step('Import examination results (test data)', async () => {
    const results = path.join(fixtures, 'results.json');
    const cats = (a: number, b: number, c: number, d: number) => [
      { categoryName: 'Application Ability', percent: a },
      { categoryName: 'Creativity', percent: b },
      { categoryName: 'Theoretical Ability', percent: c },
      { categoryName: 'Mathematical Talent', percent: d }
    ];
    const qf = (v: number) => {
      const m: Record<string, number> = {};
      all.forEach((x, i) => (m[x.id] = Math.max(0, Math.min(1, v - i * 0.07))));
      return m;
    };
    const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
    const people = [['S001', 'Student A', 92], ['S002', 'Student B', 78], ['S003', 'Student C', 64], ['S004', 'Student D', 45], ['S005', 'Student E', 88], ['S006', 'Student F', 71]];
    const rows = people.map((p, i) => ({
      studentId: p[0], studentName: p[1], courseId: course.id, courseTitle: course.title,
      assessmentId: assessment ? assessment.id : 'a', assessmentTitle: 'Midterm Exam',
      score: p[2], totalScore: 100, percent: p[2], passed: (p[2] as number) >= 60,
      categoryScores: cats((p[2] as number) + 3, (p[2] as number) - 8, (p[2] as number) + 1, (p[2] as number) - 15),
      questionFractions: qf((p[2] as number) / 100 + 0.1), takenAt: day(i * 4 + 1)
    }));
    fs.writeFileSync(results, JSON.stringify({ format: 'slsp-results', formatVersion: 1, results: rows }));
    queue.push([results]);
    const n = await api.reports.importResults();
    expect(n === people.length, 'imported ' + n);
    const report = api.reports.generate({ periodDays: 30 });
    expect(report.examsTaken.value === people.length, 'report count');
  });
  await step('Permission check: course creator cannot manage licenses', () => {
    const me = ctx.session.user;
    api.auth.logout();
    api.auth.login('editor1', 'Editor12345');
    const { dispatch } = require('./api') as typeof import('./api');
    return dispatch(api, ctx, 'licenses.stats', [])
      .then(() => {
        throw new Error('allowed');
      })
      .catch((e: Error) => {
        expect(/role/.test(e.message), e.message);
      })
      .then(() => {
        api.auth.logout();
        api.auth.login('admin', 'Admin12345');
        expect(!!me, 'session');
      });
  });
  await step('Backup now', () => api.maintenance.backupNow(), (b) => b.sizeBytes + ' bytes');
  await step('Database integrity check', () => expect(api.maintenance.integrityCheck() === 'ok', 'integrity'));

  // Screenshots of every screen.
  const pages = ['dashboard', 'courses', 'content', 'questions', 'assessments', 'packages', 'media', 'licensing', 'reports', 'settings'];
  await win.webContents.executeJavaScript('window.location.reload()');
  await wait(2500);
  // The UI can take longer to mount on a busy machine: wait for its navigation hook.
  for (let i = 0; i < 60; i += 1) {
    const ready = await win.webContents.executeJavaScript('typeof window.__peNavigate === "function"').catch(() => false);
    if (ready === true) break;
    await wait(500);
  }
  for (const page of pages) {
    await step('Screen: ' + page, async () => {
      const ok = await win.webContents.executeJavaScript('typeof window.__peNavigate === "function" ? (window.__peNavigate(' + JSON.stringify(page) + '), true) : false');
      expect(ok === true, 'UI not ready (navigation hook missing)');
      await wait(1800);
      const errorText = await win.webContents.executeJavaScript('(document.querySelector("[data-error-boundary]") || {}).textContent || ""');
      expect(!errorText, 'render error: ' + errorText);
      // capturePage returns an empty image while the window is minimized or hidden.
      let image = await win.webContents.capturePage();
      for (let attempt = 0; attempt < 4 && image.isEmpty(); attempt += 1) {
        if (win.isMinimized()) win.restore();
        win.showInactive();
        await wait(800);
        image = await win.webContents.capturePage();
      }
      expect(!image.isEmpty(), 'screenshot is empty (window was hidden)');
      fs.writeFileSync(path.join(shots, page + '.png'), image.toPNG());
    });
  }
  return finish();

  function finish(): number {
    const failed = steps.filter((s) => !s.ok);
    fs.writeFileSync(path.join(dir, 'self-test-report.json'), JSON.stringify({ passed: steps.length - failed.length, failed: failed.length, steps }, null, 2));
    return failed.length === 0 ? 0 : 1;
  }
}
