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
import { constants as cryptoConstants, createHash, generateKeyPairSync, privateDecrypt } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ApiHandlers } from './api';
import { Ctx } from './services/context';
import { PAU_ENTRIES, PauHeader } from '../shared/pau';
import { KeyStore } from './services/keyStore';
import { ContainerReader, writeContainer } from './services/pauCrypto';
import { newId } from './util/common';
import { AuthService, lockDuration } from './services/auth';
import { DB_KEY_FILE, DB_MAGIC, isPlainSqlite } from './services/dbCodec';
import { PRODUCT_ESCROW_FINGERPRINT } from './services/productKey';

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
  await step('Sign-in lockout survives a restart and is released by a password reset', () => {
    const victim = api.users.create('locktest', 'Lock Test', 'course_creator', 'Locktest123');
    api.auth.logout();
    for (let i = 0; i < 5; i += 1) {
      try {
        api.auth.login('locktest', 'wrong-password' + i);
      } catch (e) {
        /* expected */
      }
    }
    // A fresh AuthService behaves like the editor after a restart: no memory of the failures.
    const restarted = new AuthService(ctx);
    let message = '';
    try {
      restarted.login('locktest', 'Locktest123');
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(/Too many failed attempts/.test(message), 'lock lost after restart: ' + (message || 'signed in'));
    const until = String(ctx.db.scalar('SELECT locked_until FROM users WHERE id = :id', { id: victim.id }) || '');
    const secs = (new Date(until).getTime() - Date.now()) / 1000;
    expect(secs > 20 && secs <= 30, 'first lockout should be 30 s, is ' + secs);
    restarted.logout();
    api.auth.login('admin', 'Admin12345');
    api.users.resetPassword(victim.id, 'Locktest456');
    api.auth.logout();
    api.auth.login('locktest', 'Locktest456');
    expect(Number(ctx.db.scalar('SELECT lockouts FROM users WHERE id = :id', { id: victim.id })) === 0, 'lock counter not cleared');
    api.auth.logout();
    api.auth.login('admin', 'Admin12345');
    expect(lockDuration(2) === 60000 && lockDuration(20) === 30 * 60 * 1000, 'lock doubling');
  });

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
          { type: 'blockquote', attrs: { tone: 'green', shape: 'rounded' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Tip: name variables after what they hold.' }] }] },
          { type: 'blockquote', attrs: { tone: 'url(x)', shape: 'javascript' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Unknown box style' }] }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Unsafe link', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] }
        ]
      }
    })
  );
  await step('Unsafe content is stripped', () => {
    const s = api.sections.get(s22.id);
    expect(JSON.stringify(s.doc).indexOf('javascript:') < 0, 'javascript: link kept');
  });
  await step('Quote boxes keep their colour and shape; unknown styles are dropped', () => {
    const boxes = (api.sections.get(s22.id).doc.content || []).filter((n) => n.type === 'blockquote');
    expect(boxes.length === 2, 'boxes ' + boxes.length);
    expect(!!boxes[0].attrs && boxes[0].attrs.tone === 'green' && boxes[0].attrs.shape === 'rounded', 'style lost: ' + JSON.stringify(boxes[0].attrs));
    expect(!boxes[1].attrs, 'unknown style kept: ' + JSON.stringify(boxes[1].attrs));
    return 'green rounded kept';
  }, (s) => s);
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

  }

  await step('Every .pau carries its content key for the QR License Number Generator (no link, no .paukey)', async () => {
    const p = (await api.packages.list()).filter((x) => fs.existsSync(x.filePath))[0];
    expect(!!p, 'no package');
    expect(!fs.existsSync(p.filePath.replace(/\.pau$/i, '.paukey')), 'a .paukey file was written');
    const reader = await ContainerReader.open(p.filePath);
    try {
      const header = JSON.parse((await reader.read(PAU_ENTRIES.header, 16 * 1024 * 1024)).toString('utf8')) as PauHeader;
      expect(!!header.escrow && header.escrow.recipientFingerprint === PRODUCT_ESCROW_FINGERPRINT && Buffer.from(header.escrow.wrappedKey, 'base64').length === 384, 'header escrow ' + JSON.stringify(header.escrow));
    } finally {
      reader.close();
    }
    return path.basename(p.filePath);
  }, (n) => n);
  if (course)
    await step('With an organisation key, new packages are wrapped only for that key; removing it returns to the product key', async () => {
      const org = generateKeyPairSync('rsa', { modulusLength: 3072 });
      const der = org.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
      const orgFile = path.join(fixtures, 'licensing-office.slsporg');
      const fp = createHash('sha256').update(der).digest('hex');
      fs.writeFileSync(orgFile, JSON.stringify({ format: 'slsp-organization-key', formatVersion: 1, name: 'Licensing Office', algorithm: 'RSA-OAEP-SHA256', publicKey: der.toString('base64'), fingerprint: fp, createdAt: new Date().toISOString() }));
      const bad = path.join(fixtures, 'bad.slsporg');
      fs.writeFileSync(bad, JSON.stringify({ format: 'slsp-organization-key', formatVersion: 1, name: 'X', publicKey: der.toString('base64'), fingerprint: '00'.repeat(32) }));
      queue.push(bad);
      let refused = false;
      try {
        await api.packages.importOrganizationKey();
      } catch (e) {
        refused = /damaged/.test((e as Error).message);
      }
      expect(refused && !api.packages.organizationKey(), 'a key file with a wrong fingerprint was accepted');
      queue.push(orgFile);
      const info = await api.packages.importOrganizationKey();
      expect(!!info && info.fingerprint === fp && info.name === 'Licensing Office', 'import ' + JSON.stringify(info));
      const headerOf = async (file: string): Promise<PauHeader> => {
        const reader = await ContainerReader.open(file);
        try {
          return JSON.parse((await reader.read(PAU_ENTRIES.header, 16 * 1024 * 1024)).toString('utf8')) as PauHeader;
        } finally {
          reader.close();
        }
      };
      const build = (label: string) =>
        api.packages.build({ courseId: course.id, versionLabel: label, authMode: 'qr_offline', includeMaterials: false, includeCodeAndZip: false, includeQuestions: true, sectionIds: null, compress: true, publish: false });
      const built = await build('1.2.0');
      const h = await headerOf(built.filePath);
      expect(!!h.escrow && h.escrow.recipientFingerprint === fp, 'not wrapped for the organisation: ' + JSON.stringify(h.escrow));
      const cek = privateDecrypt({ key: org.privateKey, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(h.escrow!.wrappedKey, 'base64'));
      expect(cek.length === 32, 'the organisation private key does not open the content key');
      await api.packages.verify(built.id);
      api.packages.removeOrganizationKey();
      const again = await headerOf((await build('1.3.0')).filePath);
      expect(!!again.escrow && again.escrow.recipientFingerprint === PRODUCT_ESCROW_FINGERPRINT, 'product key not used again');
      return info ? info.name : '';
    }, (n) => String(n));
  await step('The database file is encrypted at rest', () => {
    ctx.db.saveNow();
    const bytes = fs.readFileSync(ctx.db.file);
    expect(ctx.db.encrypted && bytes.slice(0, DB_MAGIC.length).equals(DB_MAGIC), 'database file is not sealed');
    expect(!isPlainSqlite(bytes) && bytes.indexOf(Buffer.from('Java Basics')) < 0 && bytes.indexOf(Buffer.from('locktest')) < 0, 'plaintext visible in the database file');
    expect(fs.existsSync(path.join(ctx.userDataDir, 'keys', DB_KEY_FILE)), 'database key file missing');
  });
  const backup = await step('Backup now', () => api.maintenance.backupNow(), (b) => b.sizeBytes + ' bytes');
  if (backup)
    await step('The backup holds the encrypted database together with its key', async () => {
      const r = await ContainerReader.open(backup.file);
      try {
        const names = r.names();
        expect(names.indexOf('keys/' + DB_KEY_FILE) >= 0, 'key not in backup: ' + names.join(','));
        const db = await r.read('database/problem_editor.db');
        expect(db.slice(0, DB_MAGIC.length).equals(DB_MAGIC), 'backup database is plain');
      } finally {
        r.close();
      }
    });
  await step('Database integrity check', () => expect(api.maintenance.integrityCheck() === 'ok', 'integrity'));

  // Screenshots of every screen.
  const pages = ['courses', 'content', 'questions', 'assessments', 'packages', 'media', 'settings'];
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
  // The equation editor: open the Formula tab, insert a gallery equation and check that it renders.
  await step('Screen: equation editor', async () => {
    await win.webContents.executeJavaScript('window.__peNavigate("content")');
    await wait(1800);
    const js = (code: string) => win.webContents.executeJavaScript('(function () {' + code + '})()');
    const pick = (selector: string, text: string) =>
      'var el = Array.prototype.filter.call(document.querySelectorAll(' + JSON.stringify(selector) + '), function (b) { return b.textContent.trim() === ' + JSON.stringify(text) + '; })[0]; if (!el) return false; el.click(); return true;';
    expect((await js(pick('button.tab', 'Formula'))) === true, 'Formula tab not found');
    await wait(600);
    expect((await js(pick('button.eq-tab', 'Equations'))) === true, 'equation gallery tab not found');
    await wait(400);
    expect((await js('var c = document.querySelector("button.eq-card"); if (!c) return false; c.click(); return true;')) === true, 'gallery card not found');
    await wait(800);
    const state = await js('var t = document.querySelector(".eq-textarea"); return { latex: t ? t.value : "", rendered: !!document.querySelector(".eq-preview .katex"), error: !!document.querySelector(".eq-error") };');
    expect(state.latex.indexOf('\\frac') >= 0 && state.rendered && !state.error, 'equation not inserted or not rendered: ' + JSON.stringify(state));
    const image = await win.webContents.capturePage();
    expect(!image.isEmpty(), 'screenshot is empty (window was hidden)');
    fs.writeFileSync(path.join(shots, 'formula.png'), image.toPNG());
  });
  await step('Screen: Settings has no QR Generator link section', async () => {
    await win.webContents.executeJavaScript('window.__peNavigate("settings")');
    await wait(1200);
    const t = await win.webContents.executeJavaScript('Array.prototype.map.call(document.querySelectorAll("button.tab"), function (x) { return x.textContent.trim(); }).join("|")');
    expect(t.indexOf('QR Generator') < 0 && t.indexOf('Licensing') < 0, 'sections: ' + t);
  });
  await step('Screen: Package & Export has no license mode, version history or export tiles', async () => {
    const js = (code: string) => win.webContents.executeJavaScript('(function () {' + code + '})()');
    await win.webContents.executeJavaScript('window.__peNavigate("packages")');
    await wait(1800);
    const t = await js('return { radios: document.querySelectorAll(".radio-card").length, text: document.body.innerText };');
    expect(t.radios === 0 && t.text.indexOf('QR code (offline)') < 0, 'license mode choice still shown');
    expect(['Version History', 'Export & Distribution', 'paukey', 'Set to Draft'].every((w) => t.text.indexOf(w) < 0), 'removed parts still shown');
  });
  await step('Screen: Content Editor has no Export to .pau, Preview or Version History', async () => {
    await win.webContents.executeJavaScript('window.__peNavigate("content")');
    await wait(1800);
    const text = String(await win.webContents.executeJavaScript('document.body.innerText'));
    expect(text.indexOf('Content Properties') >= 0, 'content editor not shown');
    expect(['Export to .pau', 'Version History', 'Save version', 'Preview'].every((w) => text.indexOf(w) < 0), 'removed parts still shown');
  });
  await step('Screen: Box button puts a paragraph in a coloured box, changes its shape and removes it', async () => {
    const js = (code: string) => win.webContents.executeJavaScript('(function () {' + code + '})()');
    const click = (sel: string) => js('var e = document.querySelector(' + JSON.stringify(sel) + '); if (!e) return false; e.click(); return true;');
    await js('document.querySelector(".ProseMirror").focus(); return true;');
    expect(await click('button[title="Box: colour and shape"]'), 'Box button missing');
    await wait(300);
    expect(String(await js('var m = document.querySelector(".tb-box-menu"); return m ? m.innerText : "";')).indexOf('Put this paragraph in a box') >= 0, 'box menu not shown');
    expect(await click('.tb-swatch[data-tone="green"]'), 'green swatch missing');
    await wait(300);
    expect(await js('return !!document.querySelector(\'.ProseMirror blockquote[data-tone="green"]\');'), 'paragraph not boxed in green');
    expect(await click('.tb-shape[data-shape="rounded"]'), 'rounded shape missing');
    await wait(300);
    expect(await js('return !!document.querySelector(\'.ProseMirror blockquote[data-tone="green"][data-shape="rounded"]\');'), 'shape not applied');
    fs.writeFileSync(path.join(shots, 'box-menu.png'), (await win.webContents.capturePage()).toPNG());
    expect(await click('.tb-box-remove'), 'Remove box missing');
    await wait(300);
    expect(await js('return !document.querySelector(".ProseMirror blockquote");'), 'box not removed');
    return 'green rounded box added and removed';
  }, (s) => s);
  await step('No QR license functions in the editor API', () => expect(!(api as unknown as Record<string, unknown>).licenses, 'api.licenses still exists'));
  await step('Screen: interface language English / Chinese', async () => {
    const js = (code: string) => win.webContents.executeJavaScript('(function () {' + code + '})()');
    await win.webContents.executeJavaScript('window.__peNavigate("settings")');
    await wait(1200);
    expect((await js('var b = Array.prototype.filter.call(document.querySelectorAll("button.tab"), function (x) { return x.textContent.trim() === "Language"; })[0]; if (!b) return false; b.click(); return true;')) === true, 'Language section not found');
    await wait(600);
    const choose = (value: string) => js('var s = document.querySelector("[data-testid=ui-language]"); if (!s) return false; s.value = ' + JSON.stringify(value) + '; s.dispatchEvent(new Event("change", { bubbles: true })); return true;');
    expect((await choose('zh-CN')) === true, 'language selector not found');
    await wait(1500);
    fs.writeFileSync(path.join(shots, 'settings-zh.png'), (await win.webContents.capturePage()).toPNG());
    const zh = await js('var t = document.body.innerText; return { settings: t.indexOf("设置") >= 0, language: t.indexOf("界面语言") >= 0, english: t.indexOf("Interface language") >= 0, lang: document.documentElement.lang };');
    expect(zh.settings && zh.language && !zh.english && zh.lang === 'zh-CN', 'Chinese not shown: ' + JSON.stringify(zh));
    // Other pages are translated as they appear.
    await win.webContents.executeJavaScript('window.__peNavigate("packages")');
    await wait(1500);
    const pk = await js('return document.body.innerText.indexOf("课程包与导出") >= 0;');
    expect(pk === true, 'package page not translated');
    fs.writeFileSync(path.join(shots, 'packages-zh.png'), (await win.webContents.capturePage()).toPNG());
    const gone = await js('var t = document.querySelector(".nav").innerText; return t.indexOf("Dashboard") < 0 && t.indexOf("Licensing") < 0 && t.indexOf("仪表") < 0 && t.indexOf("许可证 (QR)") < 0 && t.indexOf("许可") < 0;');
    expect(gone === true, 'Dashboard or Licensing still in the menu');
    await win.webContents.executeJavaScript('window.__peNavigate("settings")');
    await wait(1200);
    await js('var b = Array.prototype.filter.call(document.querySelectorAll("button.tab"), function (x) { return x.textContent.trim() === "语言"; })[0]; if (b) b.click(); return true;');
    await wait(600);
    expect((await choose('en')) === true, 'language selector not found (Chinese)');
    await wait(1500);
    const en = await js('var t = document.body.innerText; return { english: t.indexOf("Interface language") >= 0, chinese: t.indexOf("界面语言") >= 0 };');
    expect(en.english && !en.chinese, 'English not restored: ' + JSON.stringify(en));
    return zh.lang;
  });
  return finish();

  function finish(): number {
    const failed = steps.filter((s) => !s.ok);
    fs.writeFileSync(path.join(dir, 'self-test-report.json'), JSON.stringify({ passed: steps.length - failed.length, failed: failed.length, steps }, null, 2));
    return failed.length === 0 ? 0 : 1;
  }
}
