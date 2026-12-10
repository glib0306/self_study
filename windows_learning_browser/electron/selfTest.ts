/**
 * End-to-end self-test, started with `--self-test=<folder>` (optionally
 * `--machine-id=HW-…` and `--faces=<folder with face photos>`).
 *
 * Runs against a throw-away profile inside <folder>, never the student's data.
 * Builds genuine signed and encrypted .pau packages and SLSP1 / SLSP2 license
 * tokens (the same formats the Problem Editor and the QR License Generator
 * write), then goes through the SRS 6 workflows: registration with an initial
 * learning score of 500, package import with integrity and publisher checks,
 * license verification (wrong machine, expired, payload version tampering,
 * QR-only version 2 licenses without a number, older version 1 licenses with
 * their number and a wrong number), learning, practice and assessment
 * scoring, result export, downloads and updates, encrypted storage, backup,
 * password lockout, face sign-in, and synchronisation by file exchange (sync
 * outbox, .slspsync export, signed .slspstatus import that revokes and
 * re-activates a license). Finally it screenshots every page.
 * Writes <folder>/self-test-report.json and exits 0 only if every step passed.
 */
import { BrowserWindow, nativeImage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { CourseOutline, DEFAULT_SCORE_RULES, ExamAttemptView, INITIAL_LEARNING_SCORE, StudentQuestion } from '../shared/browser';
import { PauCourseDocument } from '../shared/pau';
import { SignedSyncFile, StatusFileBody, StatusFileEntry, SYNC_ENTITIES, SYNC_FILE_FORMAT, SYNC_FILE_VERSION, SYNC_OPS, SyncFile } from '../shared/syncfile';
import { Api } from './api';
import { Db } from './db/database';
import { Ctx } from './services/context';
import { ScoreCodePayload } from '../shared/license';
import * as QRCode from 'qrcode';
import {
  deviceKeyFingerprint,
  generateDeviceKeys,
  issueScoreCode,
  issueScoreCodeV1,
  newScoreCodeId,
  scoreCodeBytesToDigits,
  scoreCodeDigitsToBytes,
  scoreCodeQrSegments,
  readPurchaseRequest, unwrapLicenseKey, verifyDeviceSignature, writeContainer, compactLicenseToken, expandLicenseToken, licenseQrSegments } from './services/pauCrypto';
import { examPoints } from './services/scoreEngine';
import { LicenseService, REVOKED_REASON } from './services/licenses';
import { decryptBackup } from './services/secureStore';
import { SettingsService } from './services/settings';
import { SyncService } from './services/sync';
import { Issuer, makeCatalog, makeDelegatedLicense, makeIssuer, makeLicense, makePublisher, makeSelfIssuer, makeStatusFile, sampleCourse, writePackage } from './testing/fixtures';
import { CatalogFile } from '../shared/catalog';
import { buildModel, rankQuestions } from '../shared/adaptive';
import { base64url, fromBase64url, newId } from './util/common';

interface Step {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const box = (x > width * 0.05 && x < width * 0.35 && y > height * 0.1 && y < height * 0.4) || (x > width * 0.6 && x < width * 0.9 && y > height * 0.55 && y < height * 0.85);
      buf[i] = box ? 230 : 250; // B
      buf[i + 1] = box ? 120 : 244; // G
      buf[i + 2] = box ? 40 : 238; // R
      buf[i + 3] = 255;
    }
  return nativeImage.createFromBitmap(buf, { width, height }).toPNG();
}

/** Converts the fixture's correct answers into the renderer's response format. */
function rendererResponse(q: StudentQuestion, right: unknown): unknown {
  const r = right as { type: string; pairs?: Array<[string, string]> };
  if (r.type === 'matching' && r.pairs) {
    const matches: Record<string, string> = {};
    r.pairs.forEach(([left, text]) => (matches[left] = 'opt:' + (q.matchOptions || []).indexOf(text)));
    return { type: 'matching', matches };
  }
  return right;
}

/** Returns a description of any correct answer left in the student view of a question. */
function answerLeak(qs: StudentQuestion[]): string {
  for (const q of qs) {
    const sp = q.spec as unknown as Record<string, unknown>;
    if (sp.correctOptionId) return q.id + ': correctOptionId';
    if (Array.isArray(sp.correctOptionIds) && sp.correctOptionIds.length) return q.id + ': correctOptionIds';
    if (Array.isArray(sp.blanks) && (sp.blanks as Array<{ acceptedAnswers: string[] }>).some((b) => b.acceptedAnswers.length)) return q.id + ': acceptedAnswers';
    if (Array.isArray(sp.regions) && (sp.regions as Array<{ correct: boolean }>).some((r) => r.correct)) return q.id + ': region';
    if (Array.isArray(sp.pairs) && (sp.pairs as Array<{ right: string }>).some((p) => p.right)) return q.id + ': pairs';
  }
  return '';
}

export async function runSelfTest(dir: string, win: BrowserWindow, ctx: Ctx, api: Api, opts: { facesDir: string }): Promise<number> {
  const steps: Step[] = [];
  const h = api.handlers;
  const fixtures = path.join(dir, 'fixtures');
  const shots = path.join(dir, 'screenshots');
  const downloadsDir = path.join(dir, 'downloads');
  [fixtures, shots, downloadsDir].forEach((d) => fs.mkdirSync(d, { recursive: true }));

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

  /**
   * A QR code as a BMP the way the QR License Number Generator saves it
   * (licenses.ts qrBmp: 24-bit, bottom-up, 4-module border, 8 px per module),
   * or in the other common BMP layouts (Paint saves 1, 8 and 32-bit too).
   */
  const qrBmpFile = (file: string, segments: unknown, bpp: 1 | 8 | 24 | 32, topDown = false): void => {
    const m = QRCode.create(segments as any, { errorCorrectionLevel: 'L' }).modules; // eslint-disable-line @typescript-eslint/no-explicit-any
    const side = (m.size + 8) * 8;
    const dark = (x: number, y: number) => {
      const r = Math.floor(y / 8) - 4;
      const c = Math.floor(x / 8) - 4;
      return r >= 0 && c >= 0 && r < m.size && c < m.size && !!m.get(r, c);
    };
    const paletteBytes = bpp <= 8 ? (1 << bpp) * 4 : 0;
    const rowBytes = Math.ceil((side * bpp) / 32) * 4;
    const offset = 54 + paletteBytes;
    const out = Buffer.alloc(offset + rowBytes * side, 0);
    out.write('BM', 0, 'ascii');
    out.writeUInt32LE(out.length, 2);
    out.writeUInt32LE(offset, 10);
    out.writeUInt32LE(40, 14);
    out.writeInt32LE(side, 18);
    out.writeInt32LE(topDown ? -side : side, 22);
    out.writeUInt16LE(1, 26);
    out.writeUInt16LE(bpp, 28);
    if (bpp <= 8) {
      // Palette: 0 = black, 1 = white (the rest unused).
      out.writeUInt32LE(2, 46);
      out.writeUInt32LE(0x00ffffff, 54 + 4);
    }
    for (let y = 0; y < side; y++) {
      const base = offset + (topDown ? y : side - 1 - y) * rowBytes;
      for (let x = 0; x < side; x++) {
        const white = !dark(x, y);
        if (bpp === 24) out.fill(white ? 255 : 0, base + x * 3, base + x * 3 + 3);
        else if (bpp === 32) out.writeUInt32LE(white ? 0xffffffff : 0xff000000, base + x * 4);
        else if (bpp === 8) out[base + x] = white ? 1 : 0;
        else if (white) out[base + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    fs.writeFileSync(file, out);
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
  /** Opens a signed .slspsync envelope as the generator does: checks the device signature, returns the body. */
  const openSyncFile = (text: string, signPublic: Buffer): { file: SyncFile; envelope: SignedSyncFile; body: string } => {
    const env = JSON.parse(text) as SignedSyncFile;
    expect(env.format === SYNC_FILE_FORMAT && env.formatVersion === SYNC_FILE_VERSION && typeof env.body === 'string', 'sync envelope format');
    const body = fromBase64url(env.body);
    expect(fromBase64url(env.deviceKey).equals(signPublic) && verifyDeviceSignature(body, fromBase64url(env.signature), signPublic), 'sync file is not signed with the device key');
    const tampered = Buffer.from(body);
    tampered[tampered.length - 3] ^= 1;
    expect(!verifyDeviceSignature(tampered, fromBase64url(env.signature), signPublic), 'a modified sync body still verifies');
    const file = JSON.parse(body.toString('utf8')) as SyncFile;
    expect(file.deviceId === env.deviceId, 'envelope and body device differ');
    return { file, envelope: env, body: body.toString('utf8') };
  };
  const rejects = async (fn: () => unknown, pattern?: RegExp): Promise<string> => {
    try {
      await fn();
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (pattern && !pattern.test(m)) throw new Error('unexpected error: ' + m);
      return m;
    }
    throw new Error('was accepted');
  };
  const js = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code, true) as Promise<T>;
  const screenshot = async (name: string) => {
    const errorText = await js<string>('(document.querySelector("[data-error-boundary]") || {}).textContent || ""');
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
    fs.writeFileSync(path.join(shots, name + '.png'), image.toPNG());
  };
  const navigate = async (page: string, params?: Record<string, unknown>) => {
    let ok = false;
    for (let i = 0; i < 20 && !ok; i += 1) {
      ok = await js<boolean>('typeof window.__leNavigate === "function" ? (window.__leNavigate(' + JSON.stringify(page) + ', ' + JSON.stringify(params || {}) + '), true) : false');
      if (!ok) await wait(300);
    }
    expect(ok, 'UI not ready (navigation hook missing)');
    await wait(1800);
  };
  const reload = async () => {
    await js('window.location.reload(), true');
    await wait(2800);
  };

  /* ---------------- fixtures ---------------- */
  const image = makePng(480, 300);
  const zipFile = path.join(fixtures, 'exercises.zip');
  await writeContainer(zipFile, [{ path: 'readme.txt', data: Buffer.from('Exercise files') }, { path: 'src/main.py', data: Buffer.from('print("hello")\n') }]);
  const zip = fs.readFileSync(zipFile);
  const publisher = makePublisher();
  const stranger = makePublisher();
  const courseA = sampleCourse(newId(), 'Python Programming', '1.0.0', image, zip);
  const pkgA1 = await writePackage(path.join(fixtures, 'python-programming-1.0.0.pau'), courseA.doc, 1000000, publisher, courseA.assets);
  const courseB = sampleCourse(newId(), 'Data Structures', '2.0.0', image, zip);
  courseB.doc.course.code = 'DS-201';
  courseB.doc.course.description = 'Arrays, lists, stacks, queues, trees and the algorithms that use them.';
  const pkgB = await writePackage(path.join(fixtures, 'data-structures-2.0.0.pau'), courseB.doc, 2000000, publisher, courseB.assets);
  const docA2: PauCourseDocument = JSON.parse(JSON.stringify(courseA.doc));
  docA2.course.versionLabel = '1.1.0';
  const pkgA2 = await writePackage(path.join(fixtures, 'python-programming-1.1.0.pau'), docA2, 1001000, publisher, courseA.assets);
  const strangerPkg = sampleCourse(newId(), 'Unknown Publisher Course', '1.0.0', image, zip);
  const pkgS = await writePackage(path.join(fixtures, 'unknown-publisher.pau'), strangerPkg.doc, 1000000, stranger, strangerPkg.assets);
  const courseId = courseA.doc.course.id;
  const machineId = ctx.machineId;

  await step('Machine ID format', () => expect(/^HW-[0-9A-F]{12}$/.test(machineId), machineId), () => machineId);
  await step('Screen: login (first run)', async () => {
    await wait(1500);
    await screenshot('00-register');
    expect(await js<boolean>('!!document.querySelector("[data-testid=register-face]")'), 'registration does not offer face sign-in');
  });

  /* ---------------- accounts ---------------- */
  const me = await step('Register student; initial learning score is 500', () => {
    const a = h.auth.register({ username: 'student1', displayName: 'Alex Student', password: 'Learn12345' });
    expect(api.score.current(a.id) === INITIAL_LEARNING_SCORE, 'score ' + api.score.current(a.id));
    return a;
  }, (a) => a.username + ' / ' + api.score.current(a.id));
  if (!me) return finish();
  await step('Weak password and duplicate username are rejected', async () => {
    await rejects(() => api.students.register({ username: 'x1', displayName: 'X', password: '123' }));
    await rejects(() => api.students.register({ username: 'student1', displayName: 'Again', password: 'Learn12345' }), /already/);
    ctx.student = me;
  });
  await step('Wrong password is rejected, right password signs in', async () => {
    h.auth.logout();
    await rejects(() => h.auth.login('student1', 'Wrong12345'));
    expect(h.auth.login('student1', 'Learn12345').id === me.id, 'login');
  });
  await step('Protected API refuses calls before sign-in', async () => {
    const { dispatch } = require('./api') as typeof import('./api');
    h.auth.logout();
    await rejects(() => dispatch(api, ctx, 'library.list', []), /sign in/);
    h.auth.login('student1', 'Learn12345');
  });

  /* ---------------- packages ---------------- */
  await step('Tampered package is rejected (integrity check)', async () => {
    const bytes = fs.readFileSync(pkgA1.file);
    const bad = path.join(fixtures, 'tampered.pau');
    const copy = Buffer.from(bytes);
    copy[Math.floor(copy.length * 0.6)] ^= 0x5a;
    fs.writeFileSync(bad, copy);
    return rejects(() => api.library.importFile(bad));
  }, (m) => m);
  await step('Package contains no plaintext course content', () => {
    const s = fs.readFileSync(pkgA1.file).toString('latin1');
    expect(s.indexOf('Variables and Types') < 0 && s.indexOf('Which types are mutable') < 0, 'plaintext found');
  });
  await step('Import .pau: publisher must be confirmed first', async () => {
    queue.push([pkgA1.file]);
    const out = await h.library.importDialog();
    expect(out.length === 1 && !!out[0].untrustedPublisher && out[0].untrustedPublisher.fingerprint === publisher.fingerprint, JSON.stringify(out));
    await rejects(() => api.library.load(courseId));
  });
  await step('Trust publisher; course stays locked without a license', async () => {
    h.library.trustPublisher(courseId);
    const m = await rejects(() => api.library.load(courseId));
    expect(h.licenses.status(courseId) === null || h.licenses.status(courseId)!.state !== 'active', 'license state');
    return m;
  }, (m) => m);
  await step('Package from another publisher is not trusted automatically', async () => {
    const r = await api.library.importFile(pkgS.file);
    expect(!!r.untrustedPublisher && r.untrustedPublisher.fingerprint === stranger.fingerprint, 'trusted');
    api.library.remove(r.courseId);
  });
  await step('Verify installed package', () => h.library.verify(courseId));

  /* ---------------- licenses ---------------- */
  await step('Purchase request (SLSP-REQ2) is signed and carries machine, course and device keys', async () => {
    const req = await h.licenses.purchaseRequest(courseId);
    expect(req.text.indexOf('SLSP-REQ2.') === 0 && req.machineId === machineId && req.courseId === courseId && req.qrDataUrl.indexOf('data:image/png') === 0, req.text);
    const keys = api.licenses.deviceKeys();
    const v = readPurchaseRequest(req.text);
    expect(v.body.m === machineId && v.body.c === courseId && v.encKey.equals(keys.encPublic) && v.signKey.equals(keys.signPublic), 'request keys');
    // Changing anything in the request (e.g. the device) breaks its signature.
    const parts = req.text.split('.');
    const forged = parts[0] + '.' + base64url(Buffer.from(fromBase64url(parts[1]).toString('utf8').replace(machineId, 'HW-000000000000'), 'utf8')) + '.' + parts[2];
    await rejects(() => readPurchaseRequest(forged), /signature/);
    const file = path.join(fixtures, 'purchase-request.txt');
    queue.push(file);
    await h.licenses.savePurchaseRequest(courseId);
    const saved = fs.readFileSync(file, 'utf8');
    expect(saved.split(/\r?\n/)[0].trim() === machineId && readPurchaseRequest(saved).body.m === machineId, 'request file');
    // The device keys survive a restart (stored DPAPI-protected, not regenerated).
    const reread = new LicenseService(ctx, api.library, api.settings, () => null).deviceKeys();
    expect(reread.encPublic.equals(keys.encPublic) && reread.signPublic.equals(keys.signPublic), 'device keys changed after reload');
    const plainDb = Buffer.from(ctx.db.exportBytes());
    expect(!plainDb.includes(keys.encPrivate) && !plainDb.includes(Buffer.from(keys.signPrivatePem.slice(40, 90), 'utf8')), 'device private key stored without DPAPI protection');
    return req.text.length;
  }, (n) => n + ' chars');
  await step('License for another computer is rejected', () => rejects(() => h.licenses.activate(makeLicense(pkgA1, publisher, { number: 'PY-1111-2222-3333-4444', bindId: 'HW-000000000000', machineBound: true }).token)), (m) => m);
  await step('Device-bound license (version 3) for another installation of this device is rejected', async () => {
    const other = generateDeviceKeys();
    const l = makeLicense(pkgA1, publisher, { number: 'PY-9999-8888-7777-6666', bindId: machineId, machineBound: true, deviceKey: other.encPublic });
    expect(JSON.parse(fromBase64url(l.token.split('.')[1]).toString('utf8')).v === 3, 'not a version 3 token');
    expect(h.licenses.inspect(l.token).problem !== null, 'inspect accepted it');
    // Even knowing the format, the content key cannot be recovered without that installation's private key.
    const p = JSON.parse(fromBase64url(l.token.split('.')[1]).toString('utf8'));
    await rejects(() => unwrapLicenseKey(p, null, api.licenses.deviceKeys()), /another installation/);
    await rejects(() => unwrapLicenseKey(Object.assign({}, p, { d: deviceKeyFingerprint(api.licenses.deviceKeys().encPublic) }), null, api.licenses.deviceKeys()), /modified|failed/i);
    return rejects(() => h.licenses.activate(l.token), /another installation/);
  }, (m) => m);
  await step('Expired license is rejected', () =>
    rejects(() => h.licenses.activate(makeLicense(pkgA1, publisher, { number: 'PY-5555-6666-7777-8888', bindId: null, machineBound: false, validUntil: new Date(Date.now() - 86400000).toISOString() }).token))
  , (m) => m);
  await step('License signed by another publisher is rejected', () =>
    rejects(() => h.licenses.activate(makeLicense(pkgA1, stranger, { number: 'PY-AAAA-BBBB-CCCC-DDDD', bindId: machineId, machineBound: true }).token))
  , (m) => m);
  // Changing the payload version (QR-only v2 <-> number-protected v1) breaks the signature.
  const withVersion = (token: string, from: number, to: number) => {
    const parts = token.split('.');
    const json = fromBase64url(parts[1]).toString('utf8');
    expect(json.indexOf('"v":' + from + ',') >= 0, 'payload is not version ' + from);
    parts[1] = base64url(Buffer.from(json.replace('"v":' + from + ',', '"v":' + to + ','), 'utf8'));
    return parts.join('.');
  };
  await step('Payload version tampering (v2 -> v1, v1 -> v2, SLSP1 and SLSP2) breaks the signature', async () => {
    const v2 = makeLicense(pkgA1, publisher, { number: 'PY-T2T2-T2T2-T2T2-T2T2', bindId: machineId, machineBound: true });
    const v1 = makeLicense(pkgA1, publisher, { number: 'PY-T1T1-T1T1-T1T1-T1T1', bindId: machineId, machineBound: true, qrOnly: false });
    const d2 = makeDelegatedLicense(pkgA1, makeIssuer(publisher), { number: 'PY-T3T3-T3T3-T3T3-T3T3', bindId: machineId, machineBound: true });
    const m1 = await rejects(() => h.licenses.activate(withVersion(v2.token, 2, 1), v2.number), /signature/);
    await rejects(() => h.licenses.activate(withVersion(v1.token, 1, 2)), /signature/);
    await rejects(() => h.licenses.inspect(withVersion(v1.token, 1, 2)), /signature/);
    await rejects(() => h.licenses.activate(withVersion(d2.token, 2, 1), d2.number), /signature/);
    expect(h.licenses.status(courseId) === null, 'a tampered license was stored');
    return m1;
  }, (m) => m);
  const goodA1 = makeLicense(pkgA1, publisher, { number: 'PY-7K2Q-9M4D-3X8B-5N6R', bindId: machineId, machineBound: true, qrOnly: false });
  await step('Older license (version 1) asks for its license number', async () => {
    expect(h.licenses.inspect(goodA1.token).needsNumber === true, 'inspect: needsNumber is not true');
    return rejects(() => h.licenses.activate(goodA1.token), /needs its license number/);
  }, (m) => m);
  await step('Wrong license number is rejected (version 1 license)', () => rejects(() => h.licenses.activate(goodA1.token, 'PY-7K2Q-9M4D-3X8B-0000'), /does not match/), (m) => m);
  await step('Garbage token is rejected', () => rejects(() => h.licenses.activate('SLSP1.not-a-license', 'PY-7K2Q-9M4D-3X8B-5N6R')), (m) => m);
  const licA = await step('Older machine-bound license (version 1) activates the course with its number', async () => {
    const info = await h.licenses.activate(goodA1.token, goodA1.number);
    expect(info.state === 'active' && info.boundToThisDevice && !info.qrOnly && !!info.maskedNumber, JSON.stringify(info));
    expect(JSON.stringify(info).indexOf('9M4D-3X8B') < 0, 'license number not masked');
    return info;
  }, (i) => i.state + ' ' + i.maskedNumber);
  await step('License QR image decodes back to the token', async () => {
    if (!licA) throw new Error('no license');
    const url = await h.licenses.tokenQr(licA.id);
    const file = path.join(fixtures, 'license-qr.png');
    fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
    // The QR carries the compact SLSP3 form (numeric mode), which expands to the same signed token.
    const scanned = api.licenses.decodeFile(file);
    expect(/^SLSP3\.[0-9]+$/.test(scanned) && expandLicenseToken(scanned) === goodA1.token, 'decoded text differs');
    queue.push(file);
    expect(expandLicenseToken((await h.licenses.readQrImage()) as string) === goodA1.token, 'readQrImage');
    expect(h.licenses.inspect(scanned).courseId === h.licenses.inspect(goodA1.token).courseId, 'inspect of the compact form');
    const before = QRCode.create(goodA1.token, { errorCorrectionLevel: 'L' }).version;
    const after = QRCode.create(licenseQrSegments(goodA1.token) as any, { errorCorrectionLevel: 'L' }).version; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(after < before, 'QR version ' + before + ' -> ' + after);
    return 'QR version ' + before + ' -> ' + after;
  }, (s) => s);
  await step('License QR saved as BMP by the generator (and 1/8/32-bit, top-down BMP) opens with "Open QR image"', async () => {
    const variants: Array<[1 | 8 | 24 | 32, boolean]> = [[24, false], [1, false], [8, false], [32, false], [24, true]];
    for (const [bpp, top] of variants) {
      const file = path.join(fixtures, 'license-qr-' + bpp + (top ? '-top' : '') + '.bmp');
      qrBmpFile(file, licenseQrSegments(goodA1.token), bpp, top);
      queue.push(file);
      const text = (await h.licenses.readQrImage()) as string;
      expect(!!text && expandLicenseToken(text) === goodA1.token, bpp + '-bit BMP not read: ' + String(text).slice(0, 40));
    }
    // A BMP that is not a picture gives a clear message instead of a crash.
    const broken = path.join(fixtures, 'broken.bmp');
    fs.writeFileSync(broken, Buffer.concat([Buffer.from('BM'), Buffer.alloc(60, 7)]));
    queue.push(broken);
    await rejects(() => h.licenses.readQrImage());
    return variants.length + ' BMP layouts read';
  }, (s) => s);
  await step('Content key is not stored in plaintext', () => {
    ctx.db.flush();
    const cek = pkgA1.cek.toString('hex');
    const row = JSON.stringify(ctx.db.all('SELECT * FROM licenses'));
    expect(row.indexOf(cek) < 0 && row.indexOf(pkgA1.cek.toString('base64')) < 0 && row.indexOf('PY-7K2Q-9M4D-3X8B-5N6R') < 0, 'secret in licenses table');
  });

  /* ---------------- learning ---------------- */
  const outline = await step('Course outline', () => h.learn.outline(courseId), (o) => o.chapters.length + ' chapters');
  const firstSection = outline ? outline.chapters[0].sections[0].id : '';
  const section = await step('Open section: answers are stripped', async () => {
    const s = await h.learn.section(courseId, firstSection);
    expect(!answerLeak(s.questions), 'answer present: ' + answerLeak(s.questions));
    expect(s.questions.length === 2 && s.materials.length === 3, 'content');
    return s;
  }, (s) => s.title + ', ' + s.questions.length + ' questions, ' + s.materials.length + ' materials');
  await step('Encrypted media is served to the page', async () => {
    if (!section) throw new Error('no section');
    const media = section.materials.filter((m) => m.kind === 'media')[0];
    const assetId = (media.body as { assetId: string }).assetId;
    const n = await js<number>('fetch("pe-asset://asset/' + assetId + '").then(r => r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))).then(b => b.byteLength)');
    expect(n === image.length, n + ' bytes, expected ' + image.length);
    return n;
  }, (n) => n + ' bytes');
  await step('Section completion raises the learning score (+5)', async () => {
    const before = api.score.current(me.id);
    await h.learn.complete(courseId, firstSection);
    const after = api.score.current(me.id);
    expect(after - before === DEFAULT_SCORE_RULES.sectionCompleted, before + ' -> ' + after);
    await h.learn.complete(courseId, firstSection);
    expect(api.score.current(me.id) === after, 'completed twice');
    return after;
  }, (s) => 'score ' + s);
  await step('Practice: correct +2, repeat counts once, wrong -1', async () => {
    if (!section) throw new Error('no section');
    const [q1, q2] = section.questions;
    const before = api.score.current(me.id);
    const r1 = await h.learn.practiceCheck(courseId, q1.id, rendererResponse(q1, courseA.answers[q1.id]));
    expect(r1.correct && r1.scoreDelta === DEFAULT_SCORE_RULES.practiceCorrect, JSON.stringify(r1));
    const r2 = await h.learn.practiceCheck(courseId, q1.id, rendererResponse(q1, courseA.answers[q1.id]));
    expect(r2.correct && r2.scoreDelta === 0, 'second attempt changed the score');
    const r3 = await h.learn.practiceCheck(courseId, q2.id, courseA.wrong[q2.id]);
    expect(!r3.correct && r3.scoreDelta === DEFAULT_SCORE_RULES.practiceWrong, JSON.stringify(r3));
    return before + ' -> ' + api.score.current(me.id);
  }, (s) => s);
  await step('Adaptive practice: Elo estimates match the shared vector (same as Android)', () => {
    const at = (s: number) => '2026-01-01T00:00:0' + s + 'Z';
    const m = buildModel(
      [
        { studentId: 's1', questionId: 'q1', fraction: 1, at: at(1) },
        { studentId: 's1', questionId: 'q2', fraction: 0, at: at(2) },
        { studentId: 's2', questionId: 'q1', fraction: 0, at: at(3) },
        { studentId: 's2', questionId: 'q2', fraction: 0.5, at: at(4) },
        { studentId: 's1', questionId: 'q1', fraction: 0, at: at(5) },
        { studentId: 's1', questionId: 'q3', fraction: 1, at: at(6) },
        { studentId: 's2', questionId: 'q3', fraction: 1, at: at(6) }
      ],
      { q1: 'easy', q2: 'hard', q3: 'medium' }
    );
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-12;
    expect(near(m.ability.s1, 0.4232126916854606) && near(m.ability.s2, 0.023536704692321664), 'abilities ' + JSON.stringify(m.ability));
    expect(near(m.difficulty.q1, -0.5255495329373808) && near(m.difficulty.q2, 0.95216350136465) && near(m.difficulty.q3, -0.9619725476349534), 'difficulties ' + JSON.stringify(m.difficulty));
    const r = rankQuestions(m, 's1', [{ id: 'q1', difficulty: 'easy' }, { id: 'q2', difficulty: 'hard' }, { id: 'q3', difficulty: 'medium' }, { id: 'q4', difficulty: 'hard' }], { q1: 1 });
    expect(r.order.join(',') === 'q3,q2,q4,q1' && r.hints.q3.recommended && r.hints.q3.expected === 0.8 && r.hints.q2.fit === 'hard' && r.hints.q1.mastered, JSON.stringify(r));
  });
  await step('Adaptive practice: the section lists open questions first, recommends one, and the learning score rules are unchanged', async () => {
    if (!section) throw new Error('no section');
    const [q1, q2] = section.questions;
    const scoreBefore = api.score.current(me.id);
    const v = await h.learn.section(courseId, firstSection);
    // q1 was answered correctly (mastered), q2 wrongly: q2 comes first and is recommended.
    expect(v.questions.map((q) => q.id).join(',') === q2.id + ',' + q1.id, 'order ' + v.questions.map((q) => q.title).join(' | '));
    expect(v.practiceHints[q2.id].recommended && !v.practiceHints[q2.id].mastered && v.practiceHints[q1.id].mastered && !v.practiceHints[q1.id].recommended, JSON.stringify(v.practiceHints));
    expect(api.score.current(me.id) === scoreBefore, 'opening the section changed the score');
    return v.practiceHints[q2.id].fit;
  }, (f) => 'next question: ' + f);
  await step('Notes and bookmarks', async () => {
    const n = h.learn.addNote(courseId, firstSection, 'Strings are immutable; lists are mutable.');
    h.learn.updateNote(n.id, 'Strings are immutable. Lists and dicts are mutable.');
    expect(h.learn.toggleBookmark(courseId, firstSection) === true, 'bookmark');
    const notes = await h.learn.notes(courseId, null);
    expect(notes.length === 1 && notes[0].text.indexOf('dicts') > 0, 'notes');
    expect(h.learn.bookmarks(courseId).indexOf(firstSection) >= 0, 'bookmarks');
  });
  await step('Complete more sections', async () => {
    if (!outline) throw new Error('no outline');
    const ids = outline.chapters.reduce((a, c) => a.concat(c.sections.map((s) => s.id)), [] as string[]).slice(1, 4);
    for (const id of ids) {
      await h.learn.section(courseId, id);
      await h.learn.complete(courseId, id);
    }
    return Object.keys(api.learning.statuses(courseId)).filter((k) => api.learning.statuses(courseId)[k] === 'completed').length;
  }, (p) => p + ' sections completed');

  /* ---------------- assessments ---------------- */
  const assessments = await step('Assessment list', () => h.exams.list(courseId), (l) => l.map((a) => a.assessment.title).join(', '));
  let attempt: ExamAttemptView | null = null;
  attempt = await step('Start assessment: answers are stripped', async () => {
    expect(!!assessments && assessments.length === 1, 'no assessment');
    const v = await h.exams.start(courseId, courseA.assessmentId);
    expect(!answerLeak(v.questions), 'answer present: ' + answerLeak(v.questions));
    expect(v.questions.length === 6 && !!v.deadlineAt, 'questions ' + v.questions.length);
    return v;
  }, (v) => v.questions.length + ' questions, deadline ' + v.deadlineAt);
  await step('Submit assessment: all correct, scored in main process', async () => {
    if (!attempt) throw new Error('no attempt');
    const responses: Record<string, unknown> = {};
    attempt.questions.forEach((q) => (responses[q.id] = rendererResponse(q, courseA.answers[q.id])));
    await h.exams.save(attempt.attemptId, responses, [], 3);
    const resumed = await h.exams.start(courseId, courseA.assessmentId);
    expect(resumed.attemptId === attempt.attemptId && Object.keys(resumed.responses).length === 6, 'resume');
    const before = api.score.current(me.id);
    const r = await h.exams.submit(attempt.attemptId, responses);
    expect(r.percent === 100 && r.passed && r.correctCount === 6, JSON.stringify(r));
    const delta = api.score.current(me.id) - before;
    const expected = examPoints(DEFAULT_SCORE_RULES, 100, true, 60);
    expect(delta === expected, 'score delta ' + delta + ', expected ' + expected);
    const scoreNow = api.score.current(me.id);
    const wrong: Record<string, unknown> = {};
    attempt.questions.forEach((q) => (wrong[q.id] = courseA.wrong[q.id]));
    const again = await h.exams.submit(attempt.attemptId, wrong);
    expect(again.percent === 100 && api.score.current(me.id) === scoreNow, 'a second submit changed the result or the score');
    return r.score + '/' + r.totalScore + ', score +' + delta;
  }, (s) => s);
  await step('Review shows correct answers after submission', async () => {
    if (!attempt) throw new Error('no attempt');
    const rv = await h.exams.review(attempt.attemptId);
    return JSON.stringify(rv).length;
  }, (n) => n + ' bytes');
  await step('Expired attempt is submitted automatically', async () => {
    const v = await h.exams.start(courseId, courseA.assessmentId);
    const q = v.questions[0];
    await h.exams.save(v.attemptId, { [q.id]: courseA.wrong[q.id] }, [q.id], 0);
    ctx.db.run('UPDATE exam_attempts SET deadline_at = :d, started_at = :s WHERE id = :id', { d: new Date(Date.now() - 600000).toISOString(), s: new Date(Date.now() - 2400000).toISOString(), id: v.attemptId });
    const after = await h.exams.view(v.attemptId);
    expect(after.status === 'submitted', after.status);
    const r = h.exams.result(v.attemptId);
    expect(!r.passed && r.percent === 0, JSON.stringify(r));
    return r.percent + '%';
  }, (s) => s);
  await step('Late answers after the deadline are not accepted', async () => {
    const v = await h.exams.start(courseId, courseA.assessmentId);
    ctx.db.run('UPDATE exam_attempts SET deadline_at = :d WHERE id = :id', { d: new Date(Date.now() - 600000).toISOString(), id: v.attemptId });
    const responses: Record<string, unknown> = {};
    v.questions.forEach((q) => (responses[q.id] = rendererResponse(q, courseA.answers[q.id])));
    const r = await h.exams.submit(v.attemptId, responses);
    expect(r.percent === 0, 'late answers counted: ' + r.percent);
  });

  /* ---------------- results ---------------- */
  await step('Results overview', () => h.results.overview(), (o) => JSON.stringify(o).length + ' bytes');
  await step('Export results file for the teacher', async () => {
    const file = path.join(fixtures, 'results.result');
    let suggested = '';
    let extensions: string[] = [];
    const saveFile = ctx.dialogs.saveFile;
    ctx.dialogs.saveFile = (o) => {
      suggested = o.defaultPath || '';
      extensions = (o.filters || []).reduce((a: string[], f) => a.concat(f.extensions), []);
      return saveFile(o);
    };
    queue.push(file);
    try {
      await h.results.exportJson();
    } finally {
      ctx.dialogs.saveFile = saveFile;
    }
    expect(/^results-student1-\d{4}-\d{2}-\d{2}\.result$/.test(suggested) && extensions.join(',') === 'result', 'file name ' + suggested + ' / ' + extensions.join(','));
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(data.format === 'slsp-results' && data.formatVersion === 1 && data.results.length === 3, 'format');
    expect(!!data.device && data.device.cracked === false && data.device.machineId === machineId, 'device state ' + JSON.stringify(data.device));
    const r = data.results[0];
    expect(r.studentId === machineId + ':student1' && typeof r.percent === 'number' && Array.isArray(r.categoryScores) && typeof r.questionFractions === 'object', JSON.stringify(r));
    // The teacher sees each question's name and correct answer, not only its ID.
    const qids = Object.keys(r.questionFractions);
    expect(qids.length > 0 && qids.every((q) => typeof r.questionTitles[q] === 'string' && r.questionTitles[q].length > 0 && r.questionTitles[q] !== q), 'question titles ' + JSON.stringify(r.questionTitles));
    expect(Object.keys(r.questionAnswers || {}).length > 0, 'correct answers ' + JSON.stringify(r.questionAnswers));
    return data.results.length;
  }, (n) => n + ' results');
  await step('Export Excel report', async () => {
    const file = path.join(fixtures, 'report.xlsx');
    queue.push(file);
    await h.results.exportExcel();
    expect(fs.statSync(file).size > 1000, 'empty');
    expect(fs.readFileSync(file).slice(0, 2).toString('latin1') === 'PK', 'not xlsx');
  });
  await step('Home data', () => h.home.data(), (d) => 'score ' + d.stats.currentScore);

  /* ---------------- settings ---------------- */
  await step('Score rules are fixed (minimum -100) and cannot be changed', async () => {
    expect(DEFAULT_SCORE_RULES.minScore === -100, 'minimum ' + DEFAULT_SCORE_RULES.minScore);
    const m = await rejects(() => h.settings.update({ scoreRules: Object.assign({}, DEFAULT_SCORE_RULES, { sectionCompleted: 7 }) }), /fixed/);
    expect(h.settings.get().scoreRules.sectionCompleted === DEFAULT_SCORE_RULES.sectionCompleted, 'rules changed');
    return m;
  }, (m) => m);

  /* ---------------- downloads and updates ---------------- */
  await step('Downloads: new package found and installed', async () => {
    fs.copyFileSync(pkgB.file, path.join(downloadsDir, path.basename(pkgB.file)));
    fs.writeFileSync(path.join(downloadsDir, 'broken.pau'), 'not a package');
    const items = (await h.downloads.scan()).items;
    const b = items.filter((i) => i.courseId === courseB.doc.course.id)[0];
    expect(!!b && b.state === 'new', JSON.stringify(items.map((i) => i.state)));
    expect(items.some((i) => i.state === 'invalid'), 'broken file not flagged');
    const r = await h.downloads.install(b.path);
    expect(!r.untrustedPublisher, 'publisher should be trusted already');
    return items.length;
  }, (n) => n + ' files');
  await step('Generator license (SLSP2): certificate checks', async () => {
    const opts = { number: 'DS-2B7C-4D9E-6F1A-8H3J', bindId: machineId, machineBound: true };
    // Certified by a publisher this device does not trust.
    await rejects(() => h.licenses.activate(makeDelegatedLicense(pkgB, makeIssuer(stranger), opts).token), /untrusted publisher/);
    // Certificate expired.
    const old = makeIssuer(publisher, { validFrom: new Date(Date.now() - 400 * 86400000).toISOString(), validUntil: new Date(Date.now() - 86400000).toISOString() });
    await rejects(() => h.licenses.activate(makeDelegatedLicense(pkgB, old, opts).token), /expired/);
    // Certificate limited to another course.
    await rejects(() => h.licenses.activate(makeDelegatedLicense(pkgB, makeIssuer(publisher, { courses: [courseA.doc.course.id] }), opts).token), /not authorised/);
    // A token re-signed with the wrong issuer key.
    const genuine = makeIssuer(publisher);
    const forged = makeDelegatedLicense(pkgB, genuine, opts).token.split('.');
    const other = makeDelegatedLicense(pkgB, makeIssuer(publisher), opts).token.split('.');
    await rejects(() => h.licenses.activate([forged[0], forged[1], other[2], forged[3], forged[4]].join('.')), /signature/);
  });
  await step('Generator license (SLSP2, device-bound version 3) activates the course without a license number', async () => {
    const l = makeDelegatedLicense(pkgB, makeIssuer(publisher, { name: 'QR License Generator' }), { number: 'DS-2B7C-4D9E-6F1A-8H3J', bindId: machineId, machineBound: true, deviceKey: api.licenses.deviceKeys().encPublic });
    expect(l.token.indexOf('SLSP2.') === 0, 'not an SLSP2 token');
    expect(JSON.parse(fromBase64url(l.token.split('.')[1]).toString('utf8')).v === 3, 'not a version 3 (device key) token');
    // Activated from its compact SLSP3 QR text; the classic signed token is what is stored.
    const compact = compactLicenseToken(l.token);
    expect(/^SLSP3\.[0-9]+$/.test(compact), 'no compact form');
    expect(h.licenses.inspect(compact).needsNumber === false, 'inspect asks for a number');
    const info = await h.licenses.activate(compact);
    expect(info.state === 'active' && info.qrOnly && info.maskedNumber === null, info.state + ': ' + info.stateReason + ' ' + JSON.stringify(info));
    const stored = ctx.db.get<{ token: string }>('SELECT token FROM licenses WHERE id = :id', { id: l.licenseId });
    expect(!!stored && stored.token === l.token, 'stored token is not the classic SLSP2 text');
    await h.learn.section(courseB.doc.course.id, (await h.learn.outline(courseB.doc.course.id)).chapters[0].sections[0].id);
    return l.token.length + ' chars as SLSP2, ' + compact.length + ' digits+prefix as SLSP3';
  }, (n) => n);
  /* ---------------- course list (.pcs) from the QR License Number Generator ---------------- */
  // The generator is not linked with the Problem Editor: it signs its own certificate, and its
  // course list tells this device which packages its licenses may open.
  const editor2 = makePublisher();
  const listGen = makeSelfIssuer('Education Center');
  const pcsDir = path.join(fixtures, 'course-list');
  fs.mkdirSync(pcsDir, { recursive: true });
  const courseC = sampleCourse(newId(), 'Web Design', '1.0.0', image, zip);
  const pkgC = await writePackage(path.join(pcsDir, 'Web Design v1.0.0.pau'), courseC.doc, 1000000, editor2, courseC.assets);
  const pcsFile = path.join(pcsDir, 'Education Center.pcs');
  fs.writeFileSync(pcsFile, JSON.stringify(makeCatalog(listGen, [{ pkg: pkgC, fileName: 'Web Design v1.0.0.pau', price: 25, code: 'WD-101' }], 'Education Center'), null, 2));
  await step('Course list (.pcs): a modified list is refused', async () => {
    const forged = JSON.parse(fs.readFileSync(pcsFile, 'utf8')) as CatalogFile;
    const fb = JSON.parse(Buffer.from(forged.body, 'base64').toString('utf8'));
    fb.courses[0].price = 0;
    forged.body = Buffer.from(JSON.stringify(fb), 'utf8').toString('base64');
    const f = path.join(fixtures, 'forged.pcs');
    fs.writeFileSync(f, JSON.stringify(forged));
    queue.push([f]);
    await rejects(() => h.library.importCatalog(), /signature/);
    expect(h.library.catalog().length === 0, 'forged list stored');
  });
  await step('Course list (.pcs): imported, its courses are shown with their prices', async () => {
    queue.push([pcsFile]);
    const r = await h.library.importCatalog();
    expect(!!r && r.courses === 1 && r.issuerFingerprint === listGen.fingerprint, JSON.stringify(r));
    const rows = h.library.catalog();
    expect(rows.length === 1 && rows[0].title === 'Web Design' && rows[0].price === 25 && rows[0].installed === null, JSON.stringify(rows));
    return rows.map((x) => x.code + ' ' + x.price + ' ' + x.currency).join(', ');
  }, (s) => s);
  await step('Install the chosen course from the course list: no publisher confirmation needed', async () => {
    const out = await h.library.installFromCatalog([pkgC.header.packageId]);
    expect(out.length === 1 && out[0].ok, JSON.stringify(out));
    expect(h.library.catalog()[0].installed === 'this', 'not marked installed');
    const c = (await h.library.list()).filter((x) => x.courseId === courseC.doc.course.id)[0];
    expect(!!c && c.publisherTrusted && !c.authorized, JSON.stringify(c && { t: c.publisherTrusted, a: c.authorized }));
    await rejects(() => api.library.load(courseC.doc.course.id));
  });
  await step('License from the course-list generator activates the course (machine ID QR)', async () => {
    const l = makeDelegatedLicense(pkgC, listGen, { number: 'WD-2B7C-4D9E-6F1A-8H3J', bindId: machineId, machineBound: true, deviceKey: api.licenses.deviceKeys().encPublic });
    const info = await h.licenses.activate(compactLicenseToken(l.token));
    expect(info.state === 'active', info.state + ': ' + info.stateReason);
    await h.learn.section(courseC.doc.course.id, (await h.learn.outline(courseC.doc.course.id)).chapters[0].sections[0].id);
  });
  await step('The course-list generator cannot unlock courses outside its list', async () => {
    const l = makeDelegatedLicense(pkgB, listGen, { number: 'DS-0000-0000-0000-0000', bindId: machineId, machineBound: true, deviceKey: api.licenses.deviceKeys().encPublic });
    return rejects(() => h.licenses.activate(l.token), /different publisher/);
  }, (m) => m);
  await step('Downloads refuse files outside watched folders', () => rejects(() => h.downloads.install(pkgA2.file)), (m) => m);
  await step('Course update: old license no longer opens the new version', async () => {
    fs.copyFileSync(pkgA2.file, path.join(downloadsDir, path.basename(pkgA2.file)));
    fs.copyFileSync(pkgA1.file, path.join(downloadsDir, path.basename(pkgA1.file)));
    const items = (await h.downloads.scan()).items;
    const up = items.filter((i) => i.version === 1001000 && i.courseId === courseId)[0];
    const old = items.filter((i) => i.version === 1000000 && i.courseId === courseId)[0];
    expect(!!up && up.state === 'update' && !!old && old.state === 'installed', JSON.stringify(items.map((i) => [i.fileName, i.state])));
    const r = await h.downloads.install(up.path);
    expect(r.replaced, 'not replaced');
    const after = (await h.downloads.scan()).items.filter((i) => i.courseId === courseId);
    expect(after.some((i) => i.version === 1000000 && i.state === 'older') && after.some((i) => i.version === 1001000 && i.state === 'installed'), JSON.stringify(after.map((i) => [i.fileName, i.state])));
    const st = h.licenses.status(courseId);
    expect(!st || st.state !== 'active', 'old license still active: ' + JSON.stringify(st));
    await rejects(() => h.learn.outline(courseId));
    return st ? st.state + ': ' + st.stateReason : 'none';
  }, (s) => s);
  await step('New QR-only license (SLSP1 version 3, device key) activates the updated course without a number; progress is kept', async () => {
    const l = makeLicense(pkgA2, publisher, { number: 'PY-3M8N-2P5Q-7R4S-9T6U', bindId: machineId, machineBound: true, deviceKey: api.licenses.deviceKeys().encPublic });
    // Scanned from a QR shown at margin 4, scale 8 and reduced to about 3.2 pixels per module, as a camera sees a screen.
    const big = await QRCode.toBuffer(licenseQrSegments(l.token) as any, { errorCorrectionLevel: 'L', margin: 4, scale: 8 }); // eslint-disable-line @typescript-eslint/no-explicit-any
    const img = nativeImage.createFromBuffer(big);
    const file = path.join(fixtures, 'license-qr-small.png');
    fs.writeFileSync(file, img.resize({ width: Math.round(img.getSize().width * 0.4), quality: 'good' }).toPNG());
    const scanned = api.licenses.decodeFile(file);
    expect(scanned === compactLicenseToken(l.token), 'reduced QR did not decode');
    expect(h.licenses.inspect(scanned).needsNumber === false, 'inspect asks for a number');
    const info = await h.licenses.activate(scanned);
    expect(info.state === 'active' && info.qrOnly && info.maskedNumber === null, info.state + ' ' + JSON.stringify(info));
    const row = ctx.db.get<{ hint: string }>('SELECT number_hint AS hint FROM licenses WHERE id = :id', { id: l.licenseId });
    expect(!!row && row.hint === '', 'a number hint was stored for a QR-only license');
    await h.learn.outline(courseId);
    const n = Object.keys(api.learning.statuses(courseId)).filter((k) => api.learning.statuses(courseId)[k] === 'completed').length;
    expect(n >= 4, 'progress lost: ' + n);
    return n;
  }, (p) => p + ' completed sections kept');

  /* ---------------- synchronisation by file exchange (shared/syncfile.ts) ---------------- */
  const courseBId = courseB.doc.course.id;
  const licenseNumbers = ['PY-7K2Q-9M4D-3X8B-5N6R', 'DS-2B7C-4D9E-6F1A-8H3J', 'PY-3M8N-2P5Q-7R4S-9T6U'];
  const outboxRows = () => ctx.db.all<{ id: number; entity: string; op: string; entityId: string; payload: string; studentId: string | null }>('SELECT id, entity, op, entity_id AS entityId, payload, student_id AS studentId FROM sync_outbox ORDER BY id');
  await step('Sync outbox records every entity (profile, license, progress, result, score)', async () => {
    h.auth.updateProfile('Alex Student');
    h.auth.register({ username: 'syncdel', displayName: 'Temporary Learner', password: 'Delete12345' });
    h.auth.deleteAccount('Delete12345');
    h.auth.login('student1', 'Learn12345');
    if (licA && h.licenses.list().some((l) => l.id === licA.id)) h.licenses.remove(licA.id);
    const rows = outboxRows();
    const has = (entity: string, op: string, pred?: (p: Record<string, unknown>) => boolean) => rows.some((r) => r.entity === entity && r.op === op && (!pred || pred(JSON.parse(r.payload))));
    const want: Array<[string, string, ((p: Record<string, unknown>) => boolean)?]> = [
      ['student', 'create'],
      ['student', 'update'],
      ['student', 'delete'],
      ['license', 'activate'],
      ['license', 'deactivate'],
      ['progress', 'upsert', (p) => p.status === 'in_progress'],
      ['progress', 'upsert', (p) => p.status === 'completed' && typeof p.completedAt === 'string'],
      ['result', 'create'],
      ['score', 'create', (p) => p.kind === 'initial'],
      ['score', 'create', (p) => p.kind === 'exam']
    ];
    const missing = want.filter((w) => !has(w[0], w[1], w[2])).map((w) => w[0] + '.' + w[1]);
    expect(missing.length === 0, 'missing: ' + missing.join(', '));
    // Same counts as the data they mirror (each recorded in the change's transaction).
    const submitted = Number(ctx.db.scalar("SELECT COUNT(*) FROM exam_attempts WHERE status = 'submitted' AND student_id = :s", { s: me.id }));
    expect(rows.filter((r) => r.entity === 'result' && r.studentId === me.id).length === submitted, 'result rows ' + submitted);
    const events = Number(ctx.db.scalar('SELECT COUNT(*) FROM score_events WHERE student_id = :s', { s: me.id }));
    expect(rows.filter((r) => r.entity === 'score' && r.studentId === me.id).length === events, 'score rows vs ' + events + ' events');
    return rows.length;
  }, (n) => n + ' outbox rows');
  let firstExport: SyncFile | null = null;
  await step('Export .slspsync: format, device, payload keys, no secrets', async () => {
    const pendingBefore = h.sync.status().pendingChanges;
    const file = path.join(fixtures, 'first.slspsync');
    let suggested = '';
    const saveFile = ctx.dialogs.saveFile;
    ctx.dialogs.saveFile = (o) => {
      suggested = o.defaultPath;
      return saveFile(o);
    };
    queue.push(file);
    const r = await h.sync.exportFile(false);
    ctx.dialogs.saveFile = saveFile;
    expect(!!r && r.changes === pendingBefore, 'exported ' + (r && r.changes) + ' of ' + pendingBefore);
    expect(new RegExp('^' + machineId + '-\\d{8}-\\d{4}\\.slspsync$').test(suggested), 'file name ' + suggested);
    const opened = openSyncFile(fs.readFileSync(file, 'utf8'), api.licenses.deviceKeys().signPublic);
    const text = opened.body;
    const f = opened.file;
    expect(f.format === SYNC_FILE_FORMAT && f.formatVersion === SYNC_FILE_VERSION && f.platform === 'windows' && f.deviceId === machineId, 'envelope ' + JSON.stringify(Object.assign({}, f, { changes: f.changes.length })));
    expect(!!f.deviceName && !!f.appVersion && !isNaN(new Date(f.exportedAt).getTime()), 'device name / version / time');
    expect(f.changes.length === pendingBefore, 'changes ' + f.changes.length);
    const keys: Record<string, string> = {
      'student.create': 'displayName,id,updatedAt,username',
      'student.update': 'displayName,id,updatedAt,username',
      'student.delete': '',
      'license.activate': 'activatedAt,courseId,deviceId,packageId,type',
      'license.deactivate': 'courseId,deviceId',
      'progress.upsert': 'completedAt,courseId,sectionId,status',
      'result.create': 'assessmentId,assessmentTitle,categoryScores,courseId,courseTitle,passed,percent,questionFractions,score,studentId,studentName,takenAt,totalScore',
      'score.create': 'at,balance,courseId,delta,description,kind,refId,seq'
    };
    let lastId = 0;
    f.changes.forEach((c) => {
      const k = c.entity + '.' + c.op;
      expect(SYNC_ENTITIES.indexOf(c.entity) >= 0 && SYNC_OPS[c.entity].indexOf(c.op) >= 0, 'unknown change ' + k);
      expect(Object.keys(c.payload).sort().join(',') === keys[k], k + ' payload keys: ' + Object.keys(c.payload).sort().join(','));
      expect(c.changeId > lastId && typeof c.entityId === 'string' && !!c.createdAt, 'change ids / fields');
      lastId = c.changeId;
      if (c.entity === 'progress') expect(c.entityId === c.studentId + ':' + c.payload.sectionId, 'progress entityId ' + c.entityId);
      if (c.entity === 'license') expect(c.payload.deviceId === machineId, 'license deviceId');
      if (c.entity === 'result') expect(c.payload.studentId === machineId + ':student1', 'result studentId ' + c.payload.studentId);
    });
    // Nothing secret anywhere in the file.
    const secrets = ['Learn12345', 'Delete12345', 'scrypt$', 'SLSP1.', 'SLSP2.', 'SLSPC1.', 'password', 'faceTemplate', 'face_template', 'faceConsent', 'protectedKey', 'protected_key', 'token'];
    licenseNumbers.forEach((n) => secrets.push(n, n.replace(/-/g, ''), n.slice(-9)));
    [pkgA1, pkgA2, pkgB].forEach((p) => secrets.push(p.cek.toString('hex'), p.cek.toString('base64'), base64url(p.cek)));
    const dk = api.licenses.deviceKeys();
    secrets.push(dk.encPrivate.toString('hex'), dk.encPrivate.toString('base64'), base64url(dk.encPrivate), dk.signPrivatePem.slice(40, 90));
    ctx.db.all<{ id: string; protectedKey: string; token: string }>('SELECT id, protected_key AS protectedKey, token FROM licenses').forEach((l) => secrets.push(l.protectedKey.slice(0, 40), l.token.slice(0, 60)));
    ctx.db.all<{ h: string }>('SELECT password_hash AS h FROM students').forEach((s) => secrets.push(s.h.split('$').pop() as string));
    const found = secrets.filter((s) => s && text.indexOf(s) >= 0);
    expect(found.length === 0, 'secret material in the sync file: ' + found.join(', '));
    const st = h.sync.status();
    expect(st.pendingChanges === 0 && !!st.lastExportAt && st.lastExportFile === 'first.slspsync', 'not marked exported: ' + JSON.stringify(st));
    firstExport = f;
    return f.changes.length + ' changes, ' + text.length + ' bytes';
  }, (s) => s);
  await step('Second export contains only the new changes; "export all again" has everything', async () => {
    if (!firstExport || !outline) throw new Error('no first export');
    const first = firstExport as SyncFile;
    await rejects(() => h.sync.exportFile(false), /no new changes/);
    const sectionIds = outline.chapters.reduce((a, c) => a.concat(c.sections.map((s) => s.id)), [] as string[]);
    const fresh = sectionIds.filter((id) => !api.learning.statuses(courseId)[id])[0];
    expect(!!fresh, 'no unvisited section left');
    await h.learn.section(courseId, fresh);
    await h.learn.complete(courseId, fresh);
    const file = path.join(fixtures, 'second.slspsync');
    queue.push(file);
    const r = await h.sync.exportFile(false);
    const f = openSyncFile(fs.readFileSync(file, 'utf8'), api.licenses.deviceKeys().signPublic).file;
    const maxFirst = Math.max.apply(null, first.changes.map((c) => c.changeId));
    expect(!!r && f.changes.length === 3 && f.changes.every((c) => c.changeId > maxFirst), 'second file: ' + f.changes.map((c) => c.entity + '.' + c.op + '#' + c.changeId).join(' '));
    expect(f.changes.map((c) => c.entity + ':' + (c.payload.status || c.payload.kind)).join(' ') === 'progress:in_progress progress:completed score:section', f.changes.map((c) => c.entity).join(' '));
    const all = path.join(fixtures, 'all.slspsync');
    queue.push(all);
    const ra = await h.sync.exportFile(true);
    const fa = openSyncFile(fs.readFileSync(all, 'utf8'), api.licenses.deviceKeys().signPublic).file;
    expect(!!ra && fa.changes.length === first.changes.length + 3, 'export all: ' + fa.changes.length);
    return f.changes.length + ' new, ' + fa.changes.length + ' in "export all"';
  }, (s) => s);
  await step('Database from before sync upgrades (schema v2) and queues its existing data once', async () => {
    const probeFile = path.join(fixtures, 'v1-probe.db');
    fs.writeFileSync(probeFile, ctx.db.exportBytes());
    const v1 = await Db.open(probeFile);
    v1.run('DROP TABLE sync_outbox');
    v1.run('DROP TABLE license_server_status');
    v1.run('DROP TABLE score_codes');
    v1.run('DROP TABLE catalog_courses');
    v1.run('DROP TABLE license_proof');
    v1.run('DROP TABLE integrity_baseline');
    v1.run('ALTER TABLE packages DROP COLUMN header_sha256');
    v1.run("DELETE FROM settings WHERE key = '_syncSeeded'");
    v1.run('PRAGMA user_version = 1');
    v1.close();
    const up = await Db.open(probeFile);
    try {
      const has = (t: string) => !!up.scalar("SELECT 1 FROM sqlite_master WHERE name = '" + t + "'");
      expect(Number(up.scalar('PRAGMA user_version')) === 5 && has('sync_outbox') && has('license_server_status') && has('score_codes') && has('catalog_courses') && has('license_proof') && has('integrity_baseline'), 'not upgraded');
      expect(Number(up.scalar('SELECT COUNT(*) FROM license_proof')) === Number(up.scalar('SELECT COUNT(*) FROM licenses')), 'existing licenses not kept as proof');
      expect(Number(up.scalar('SELECT COUNT(*) FROM students')) >= 1, 'data lost');
      const pctx = Object.assign({}, ctx, { db: up });
      const seeder = new SyncService(pctx, api.library, api.licenses, new SettingsService(pctx, fixtures, fixtures));
      const n = seeder.seedExistingData();
      const entities = up.all<{ e: string }>('SELECT DISTINCT entity AS e FROM sync_outbox').map((r) => r.e).sort().join(',');
      expect(entities === 'license,progress,result,score,student', 'seeded entities ' + entities);
      expect(seeder.seedExistingData() === 0, 'seeded twice');
      return n;
    } finally {
      up.close();
      fs.unlinkSync(probeFile);
    }
  }, (n) => n + ' existing records queued');

  const generator = makeIssuer(publisher, { name: 'QR License Generator' });
  const statusFile = (name: string, issuer: Issuer, entries: StatusFileEntry[]) => {
    const file = path.join(fixtures, name + '.slspstatus');
    fs.writeFileSync(file, JSON.stringify(makeStatusFile(issuer, entries, { name: 'QR License Generator' })));
    return file;
  };
  const importStatus = async (file: string) => {
    queue.push(file);
    const r = await h.sync.importStatus();
    if (!r) throw new Error('import cancelled');
    return r;
  };
  const licB = h.licenses.list().filter((l) => l.courseId === courseBId && l.state === 'active')[0];
  const t0 = Date.now() - 3600000;
  const at = (minutes: number) => new Date(t0 + minutes * 60000).toISOString();
  const entry = (status: StatusFileEntry['status'], minutes: number, over?: Partial<StatusFileEntry>): StatusFileEntry =>
    Object.assign({ licenseId: licB ? licB.id : 'none', courseId: courseBId, status, validUntil: null, reason: status === 'revoked' ? 'Refunded' : '', updatedAt: at(minutes) }, over || {});
  const bSection = (await api.learning.outline(courseBId).catch(() => null)) as CourseOutline | null;
  const bSectionId = bSection ? bSection.chapters[0].sections[0].id : '';
  await step('License status file revokes a license: course content and assessments are blocked', async () => {
    expect(!!licB && !!bSectionId, 'no active license for course B');
    const r = await importStatus(statusFile('revoke', generator, [entry('revoked', 10), entry('revoked', 10, { licenseId: newId() })]));
    expect(r.applied === 1 && r.unknown === 1 && r.older === 0 && r.outOfScope === 0 && r.blockedCourses.length === 1, JSON.stringify(r));
    const st = h.licenses.status(courseBId);
    expect(!!st && st.state === 'revoked' && st.serverStatus === 'revoked' && st.stateReason === REVOKED_REASON && st.serverReason === 'Refunded', JSON.stringify(st));
    await rejects(() => h.learn.section(courseBId, bSectionId), /revoked by the administrator/);
    await rejects(() => h.learn.outline(courseBId), /revoked by the administrator/);
    await rejects(() => h.exams.start(courseBId, courseB.assessmentId), /revoked by the administrator/);
    expect((await h.exams.list(courseBId)).length === 0, 'assessments still listed');
    const card = (await h.library.list()).filter((c) => c.courseId === courseBId)[0];
    expect(!!card && !card.authorized && !!card.license && card.license.state === 'revoked', 'course card still authorized');
    expect(h.sync.status().blockedLicenses === 1, 'blocked count');
    // Activating the same license again does not get around the revocation.
    const again = makeDelegatedLicense(pkgB, generator, { number: 'DS-2B7C-4D9E-6F1A-8H3J', bindId: machineId, machineBound: true, licenseId: licB.id, deviceKey: api.licenses.deviceKeys().encPublic });
    await rejects(() => h.licenses.activate(again.token), /revoked by the administrator/);
    return r.applied + ' applied, ' + r.unknown + ' not on this device';
  }, (s) => s);
  await step('An older status file does not undo the revocation', async () => {
    const file = statusFile('older', generator, [entry('activated', 5)]);
    const r = await importStatus(file);
    expect(r.applied === 0 && r.older === 1, JSON.stringify(r));
    const same = await importStatus(statusFile('same', generator, [entry('activated', 10)]));
    expect(same.applied === 0 && same.older === 1, 'same time applied: ' + JSON.stringify(same));
    const st = h.licenses.status(courseBId);
    expect(!!st && st.state === 'revoked', 'unblocked by an older file');
  });
  await step('Status files from an untrusted issuer, with a modified body or a wrong signature are rejected', async () => {
    await rejects(() => importStatus(statusFile('untrusted', makeIssuer(stranger), [entry('activated', 20)])), /trusted/);
    const good = makeStatusFile(generator, [entry('activated', 20)]);
    const body = JSON.parse(fromBase64url(good.body).toString('utf8')) as StatusFileBody;
    body.licenses[0].reason = 'changed';
    const tampered = path.join(fixtures, 'tampered.slspstatus');
    fs.writeFileSync(tampered, JSON.stringify(Object.assign({}, good, { body: base64url(Buffer.from(JSON.stringify(body), 'utf8')) })));
    await rejects(() => importStatus(tampered), /signature/);
    const other = makeStatusFile(makeIssuer(publisher), [entry('activated', 20)]);
    const forged = path.join(fixtures, 'forged.slspstatus');
    fs.writeFileSync(forged, JSON.stringify(Object.assign({}, other, { certificate: generator.certificate })));
    await rejects(() => importStatus(forged), /signature/);
    const st = h.licenses.status(courseBId);
    expect(!!st && st.state === 'revoked', 'unblocked by a rejected file');
  });
  await step('Entries outside the generator certificate\'s course scope are ignored', async () => {
    const scoped = makeIssuer(publisher, { courses: [courseId] });
    const r = await importStatus(statusFile('scope', scoped, [entry('activated', 30), entry('activated', 30, { courseId })]));
    expect(r.applied === 0 && r.outOfScope === 2, JSON.stringify(r));
    const st = h.licenses.status(courseBId);
    expect(!!st && st.state === 'revoked', 'unblocked by an out-of-scope entry');
  });
  await step('A newer "activated" entry unblocks the course', async () => {
    const r = await importStatus(statusFile('reactivate', generator, [entry('activated', 40)]));
    expect(r.applied === 1 && r.blockedCourses.length === 0, JSON.stringify(r));
    const st = h.licenses.status(courseBId);
    expect(!!st && st.state === 'active' && st.serverStatus === 'activated', JSON.stringify(st));
    await h.learn.section(courseBId, bSectionId);
    expect((await h.exams.list(courseBId)).length === 1, 'assessment not listed');
    expect(h.sync.status().blockedLicenses === 0, 'blocked count');
    return st ? st.state : '';
  }, (s) => s);

  /* ---------------- storage, backup, lockout ---------------- */
  await step('Database file is encrypted at rest', () => {
    ctx.db.flush();
    const head = fs.readFileSync(ctx.db.file).slice(0, 16).toString('latin1');
    expect(head.indexOf('SQLite format') < 0 && ctx.db.encrypted, 'plain SQLite on disk');
    return ctx.db.integrityCheck();
  }, (s) => 'integrity ' + s);
  await step('Encrypted backup round trip', async () => {
    const file = path.join(fixtures, 'backup.lebak');
    queue.push(file);
    await h.settings.backup('Backup-pass-1');
    const plain = decryptBackup(fs.readFileSync(file), 'Backup-pass-1');
    expect(plain.slice(0, 15).toString('latin1') === 'SQLite format 3', 'backup content');
    await rejects(() => decryptBackup(fs.readFileSync(file), 'wrong-pass'));
    return plain.length;
  }, (n) => n + ' bytes');
  await step('Storage information', () => h.settings.storage(), (s) => s.coursesBytes + ' bytes of courses');
  await step('Five wrong passwords lock the account', async () => {
    h.auth.register({ username: 'learner2', displayName: 'Second Learner', password: 'Second12345' });
    h.auth.logout();
    for (let i = 0; i < 5; i += 1) await rejects(() => h.auth.login('learner2', 'Wrong-pass' + i));
    const m = await rejects(() => h.auth.login('learner2', 'Second12345'), /Too many/);
    h.auth.login('student1', 'Learn12345');
    return m;
  }, (m) => m);

  /* ---------------- face sign-in ---------------- */
  const faceFiles = opts.facesDir && fs.existsSync(opts.facesDir) ? fs.readdirSync(opts.facesDir).filter((f) => /\.(jpe?g|png)$/i.test(f)).map((f) => path.join(opts.facesDir, f)) : [];
  if (faceFiles.length) {
    const faces = await step('Face descriptors computed in the renderer (offline models)', async () => {
      let ready = false;
      for (let i = 0; i < 20 && !ready; i += 1) {
        ready = await js<boolean>('typeof window.__leFace === "function"');
        if (!ready) await wait(300);
      }
      expect(ready, 'face hook missing');
      const out: number[][] = [];
      for (const file of faceFiles) {
        const url = 'data:image/' + (/png$/i.test(file) ? 'png' : 'jpeg') + ';base64,' + fs.readFileSync(file).toString('base64');
        const d = await js<number[][]>('window.__leFace(' + JSON.stringify(url) + ')');
        if (d.length) out.push(d[0]);
      }
      expect(out.length >= 2 && out[0].length === 128, 'faces: ' + out.length);
      return out;
    }, (d) => d.length + ' photos with a face');
    if (faces) {
      await step('Face enrollment requires consent', () => rejects(() => h.auth.enrollFace([faces[0], faces[0], faces[0]], false), /consent/));
      await step('Enroll face with consent', () => {
        const a = h.auth.enrollFace([faces[0], faces[0], faces[0]], true);
        expect(a.hasFace, 'not enrolled');
        const raw = JSON.stringify(ctx.db.all('SELECT face_template FROM students'));
        expect(raw.indexOf(String(Math.round(faces[0][0] * 1e6) / 1e6)) < 0, 'template stored in plaintext');
      });
      await step('Face sign-in: same person accepted', () => {
        h.auth.logout();
        return h.auth.faceLogin('student1', faces[0]).username;
      }, (u) => u);
      await step('Face sign-in: different person rejected', async () => {
        h.auth.logout();
        await rejects(() => h.auth.faceLogin('student1', faces[1]));
        h.auth.login('student1', 'Learn12345');
      });
    }
  } else {
    steps.push({ name: 'Face sign-in (skipped: no --faces folder)', ok: true, detail: '', ms: 0 });
  }

  /* ---------------- screens ---------------- */
  await reload();
  const pages = ['courses', 'learning', 'assessments', 'results', 'license', 'settings', 'about'];
  for (let i = 0; i < pages.length; i += 1) {
    await step('Screen: ' + pages[i], async () => {
      await navigate(pages[i], pages[i] === 'learning' ? { courseId } : {});
      await screenshot(String(i + 1).padStart(2, '0') + '-' + pages[i]);
    });
  }
  await step('Screen: My Courses offers the course list import and shows its courses', async () => {
    await navigate('courses');
    await wait(900);
    expect(await js<boolean>('!!document.querySelector("[data-testid=import-catalog]") && !!document.querySelector("[data-testid=catalog] [data-package]")'), 'course list not shown');
    await screenshot('05b-course-list');
  });

  await step('Screen: menu has no Home or Downloads page', async () => {
    const t = await js<string>('(document.querySelector(".nav") || document.querySelector("aside") || document.body).textContent');
    expect(t.indexOf('Home') < 0 && t.indexOf('Downloads') < 0 && t.indexOf('My Courses') >= 0, 'menu: ' + t);
  });
  await step('Screen: Activate License asks for a number only for older (version 1) licenses', async () => {
    const setToken = (token: string) =>
      js(
        '(() => { const ta = document.querySelector("[data-testid=token]"); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(ta, ' +
          JSON.stringify(token) +
          '); ta.dispatchEvent(new Event("input", { bubbles: true })); return true; })()'
      );
    const ui = () =>
      js<{ token: boolean; number: boolean; note: boolean; result: boolean; button: string; enabled: boolean; text: string }>(
        '(() => { const b = document.querySelector("[data-testid=activate]"); return { token: !!document.querySelector("[data-testid=token]"), number: !!document.querySelector("[data-testid=license-number]"), note: !!document.querySelector("[data-testid=older-license-note]"), result: !!document.querySelector("[data-testid=inspect-result]"), button: b ? b.textContent.trim() : "", enabled: !!b && !b.disabled, text: document.body.textContent }; })()'
      );
    await navigate('about');
    await navigate('license', { tab: 'activate', courseId });
    let s = await ui();
    expect(s.token && !s.number && !s.note, 'before a QR code: ' + JSON.stringify({ number: s.number, note: s.note }));
    expect(s.text.indexOf('given to you separately') < 0, 'old "separately" text is still shown');
    // Older version 1 license: the number field and its note appear.
    const v1 = makeLicense(pkgA2, publisher, { number: 'PY-U1U1-U1U1-U1U1-U1U1', bindId: machineId, machineBound: true, qrOnly: false });
    await setToken(v1.token);
    await wait(1200);
    s = await ui();
    expect(s.result && s.number && s.note && !s.enabled, 'version 1: ' + JSON.stringify({ result: s.result, number: s.number, note: s.note, enabled: s.enabled }));
    await screenshot('21-activate-v1');
    // QR-only version 2 license: no number field, the button simply activates.
    const v2 = makeLicense(pkgA2, publisher, { number: 'PY-U2U2-U2U2-U2U2-U2U2', bindId: machineId, machineBound: true, deviceKey: api.licenses.deviceKeys().encPublic });
    await setToken(v2.token);
    await wait(1200);
    s = await ui();
    expect(s.result && !s.number && !s.note && s.enabled && s.button === 'Activate', 'version 2: ' + JSON.stringify({ result: s.result, number: s.number, note: s.note, enabled: s.enabled, button: s.button }));
    await screenshot('22-activate-v2');
    await js('document.querySelector("[data-testid=activate]").click(), true');
    let mine = null as ReturnType<typeof h.licenses.list>[number] | null;
    for (let i = 0; i < 20 && !mine; i += 1) {
      await wait(400);
      mine = h.licenses.list().filter((l) => l.id === v2.licenseId)[0] || null;
    }
    expect(!!mine && mine.state === 'active' && mine.qrOnly, 'not activated from the UI: ' + JSON.stringify(mine));
    return mine ? mine.state : '';
  }, (st) => 'v2 activated from the UI: ' + st);
  await step('Screen: synchronization card and a course revoked by the administrator', async () => {
    await importStatus(statusFile('screen-revoke', generator, [entry('revoked', 50)]));
    await navigate('about');
    await navigate('settings', { tab: 'sync' });
    expect(await js<boolean>('!!document.querySelector("[data-testid=sync-status]")'), 'synchronization card missing');
    await screenshot('18-settings-sync');
    await navigate('license');
    expect(await js<boolean>('!!document.querySelector("[data-testid=license-blocked]")'), 'no revocation notice on the License page');
    await screenshot('19-license-revoked');
    await navigate('courses');
    expect(await js<boolean>('document.body.textContent.indexOf("Revoked by the administrator") >= 0'), 'course card does not show the revocation');
    await screenshot('20-courses-revoked');
    const r = await importStatus(statusFile('screen-activate', generator, [entry('activated', 60)]));
    const st = h.licenses.status(courseBId);
    expect(r.applied === 1 && !!st && st.state === 'active', 'not unblocked');
  });

  /* ---------------- score lock and score codes ---------------- */
  const scoreCode = (issuer: Issuer, over: Partial<ScoreCodePayload> = {}) =>
    issueScoreCode(Object.assign({ v: 2, id: newScoreCodeId(), b: machineId, u: null, pts: 150, i: new Date().toISOString() }, over), issuer.privateKey, issuer.certificate);
  await step('Score of 0 or less locks studying; the score stops at -100', async () => {
    const sid = ctx.student!.id;
    // Exactly 0 locks; 1 point is enough to study.
    api.score.apply(sid, 'adjust', -api.score.current(sid), null, null, 'self-test: score to 0');
    expect(api.score.current(sid) === 0 && h.score.status().blocked, 'score 0 is not locked');
    api.score.apply(sid, 'adjust', 1, null, null, 'self-test: score to 1');
    expect(!h.score.status().blocked, 'score 1 is locked');
    api.score.apply(sid, 'adjust', -5000, null, null, 'self-test: drive score negative');
    expect(api.score.current(sid) === -100, 'score ' + api.score.current(sid));
    const st = h.score.status();
    expect(st.blocked && st.deviceId === machineId, JSON.stringify(st));
    const s0 = outline!.chapters[0].sections[0].id;
    await rejects(() => h.learn.section(courseId, s0), /0 or less/);
    await rejects(() => h.learn.complete(courseId, s0), /0 or less/);
    await rejects(() => h.exams.start(courseB.doc.course.id, courseB.assessmentId), /0 or less/);
    return st.score;
  }, (s) => 'score ' + s + ', section / complete / assessment refused');
  await step('Screen: learning is locked and shows the device ID', async () => {
    await navigate('about');
    await navigate('learning', { courseId });
    const ui = await js<{ lock: boolean; id: string }>('(() => { const d = document.querySelector("[data-testid=lock-device-id]"); return { lock: !!document.querySelector("[data-testid=score-lock]"), id: d ? d.textContent.trim() : "" }; })()');
    expect(ui.lock && ui.id === machineId, JSON.stringify(ui));
    await screenshot('23-score-locked');
    await navigate('assessments');
    expect(await js<boolean>('!!document.querySelector("[data-testid=score-lock]")'), 'assessments not locked');
  });
  await step('Score codes for another device or student, modified, untrusted or with an expired certificate are rejected', async () => {
    const msgs = [
      await rejects(() => h.score.redeem(scoreCode(generator, { b: 'HW-000000000000' })), /another device/),
      await rejects(() => h.score.redeem(scoreCode(generator, { u: 'someone-else' })), /student/),
      await rejects(() => h.score.redeem(scoreCode(makeIssuer(stranger)))),
      await rejects(() => h.score.redeem(scoreCode(makeIssuer(publisher, { validFrom: new Date(Date.now() - 2 * 86400000).toISOString(), validUntil: new Date(Date.now() - 86400000).toISOString() })))),
      await rejects(() => h.score.redeem(scoreCode(generator, { pts: 5000 }))),
      await rejects(() => {
        // Points raised inside the signed bytes (after version, length and 17 payload bytes).
        const bytes = scoreCodeDigitsToBytes(scoreCode(generator).slice('SLSPS2.'.length))!;
        bytes.writeUInt16BE(1000, 2 + 16);
        return h.score.redeem('SLSPS2.' + scoreCodeBytesToDigits(bytes));
      }, /signature is invalid/),
      await rejects(() => {
        const c = scoreCode(generator);
        return h.score.redeem(c.slice(0, 60) + ((Number(c[60]) + 1) % 10) + c.slice(61));
      }),
      await rejects(() => h.score.redeem(scoreCode(generator).slice(0, -15)), /damaged/),
      await rejects(() => h.score.redeem('SLSPS2.1234'), /damaged/),
      await rejects(() => h.score.redeem('SLSPS1.garbage'))
    ];
    expect(h.score.status().blocked, 'unlocked by a bad code');
    return msgs;
  }, (m) => m.length + ' rejected: ' + m.join(' | ').slice(0, 300));
  const goodScore = scoreCode(generator, { u: ctx.student!.username });
  await step('Screen: entering a valid score code adds the points and unlocks learning', async () => {
    await navigate('about');
    await navigate('learning', { courseId });
    await js(
      '(() => { const ta = document.querySelector("[data-testid=score-code]"); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(ta, ' +
        JSON.stringify(goodScore) +
        '); ta.dispatchEvent(new Event("input", { bubbles: true })); return true; })()'
    );
    await wait(500);
    await screenshot('24-score-code-entered');
    await js('document.querySelector("[data-testid=redeem-score-code]").click(), true');
    let unlocked = false;
    for (let i = 0; i < 20 && !unlocked; i += 1) {
      await wait(400);
      unlocked = await js<boolean>('!document.querySelector("[data-testid=score-lock]")');
    }
    expect(unlocked, 'lock panel still shown');
    const sid = ctx.student!.id;
    expect(api.score.current(sid) === 50 && !h.score.status().blocked, 'score ' + api.score.current(sid));
    await wait(800);
    await screenshot('25-score-unlocked');
    await h.learn.section(courseId, outline!.chapters[0].sections[0].id);
    return api.score.current(sid);
  }, (s) => '-100 + 150 = ' + s + ', learning opens again');
  await step('A used score code cannot be used again', () => rejects(() => h.score.redeem(goodScore), /already used/), (m) => m);
  await step('Score code QR is small (numeric SLSPS2) and reads from a reduced, smoothed image', async () => {
    const segments = scoreCodeQrSegments(goodScore) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const version = QRCode.create(segments, { errorCorrectionLevel: 'L' }).version;
    const old = issueScoreCodeV1({ v: 1, id: newId(), b: machineId, u: null, pts: 150, i: new Date().toISOString() }, generator.privateKey, generator.certificate);
    const oldVersion = QRCode.create(old, { errorCorrectionLevel: 'L' }).version;
    expect(version <= 12, 'QR version ' + version);
    // The generator shows margin 4, scale 8; shrink it to about 3.2 pixels per module (SLSPS1 codes no longer read there) with smoothing, as a camera frame does.
    const fresh = scoreCode(generator);
    const big = await QRCode.toBuffer(scoreCodeQrSegments(fresh) as any, { errorCorrectionLevel: 'L', margin: 4, scale: 8 }); // eslint-disable-line @typescript-eslint/no-explicit-any
    const img = nativeImage.createFromBuffer(big);
    const small = img.resize({ width: Math.round(img.getSize().width * 0.4), quality: 'good' });
    const file = path.join(fixtures, 'score-code-small.png');
    fs.writeFileSync(file, small.toPNG());
    const text = api.licenses.decodeFile(file);
    expect(text === fresh, 'decoded text differs');
    const before = api.score.current(ctx.student!.id);
    expect((await h.score.redeem(text)).added === 150 && api.score.current(ctx.student!.id) === before + 150, 'not redeemed');
    return { version, oldVersion, px: small.getSize().width };
  }, (r) => 'QR version ' + r.version + ' (SLSPS1: ' + r.oldVersion + '), decoded from ' + r.px + ' px and redeemed');
  await step('Score code saved as BMP by the generator opens on the lock screen and adds its points', async () => {
    const fresh = scoreCode(generator);
    const file = path.join(fixtures, 'score-code.bmp');
    qrBmpFile(file, scoreCodeQrSegments(fresh), 24);
    queue.push(file);
    const text = (await h.score.readQrImage()) as string;
    expect(text === fresh, 'BMP score code not read');
    const before = api.score.current(ctx.student!.id);
    expect((await h.score.redeem(text)).added === 150 && api.score.current(ctx.student!.id) === before + 150, 'not redeemed');
    return '+150';
  }, (s) => s);
  await step('Older SLSPS1 score codes are still accepted', async () => {
    const old = issueScoreCodeV1({ v: 1, id: newId(), b: machineId, u: null, pts: 25, i: new Date().toISOString() }, generator.privateKey, generator.certificate);
    const r = await h.score.redeem(old);
    await rejects(() => h.score.redeem(old), /already used/);
    return r.added;
  }, (p) => '+' + p);
  await step('Screen: settings show the score rules read-only', async () => {
    await navigate('about');
    await navigate('settings', { tab: 'learning' });
    const r = await js<{ n: number; ro: number }>('(() => { const i = Array.from(document.querySelectorAll("[data-testid=score-rules] input")); return { n: i.length, ro: i.filter((x) => x.readOnly || x.disabled).length }; })()');
    expect(r.n > 0 && r.n === r.ro, JSON.stringify(r));
    await screenshot('26-score-rules-fixed');
    return r.n;
  }, (n) => n + ' read-only fields');
  await step('Screen: practice shows the recommended question first with its fit', async () => {
    await navigate('about');
    await navigate('learning', { courseId, sectionId: firstSection, tab: 'practice' });
    let found = false;
    for (let i = 0; i < 20 && !found; i += 1) {
      await wait(250);
      found = await js<boolean>('!!document.querySelector("[data-testid=practice-recommended]")');
    }
    expect(found, 'no recommended badge on the practice tab');
    const first = await js<string>('(document.querySelector(".practice-item") || { getAttribute: function () { return ""; } }).getAttribute("data-question")');
    const v = await h.learn.section(courseId, firstSection);
    expect(first === v.questions[0].id && v.practiceHints[first].recommended, 'the first practice item is not the recommended one');
    expect(await js<boolean>('!!document.querySelector(".practice-item .fit-chip")'), 'no fit label');
    await screenshot('10c-adaptive-practice');
  });
  await step('Screen: learning (course picker)', async () => {
    await navigate('about');
    await navigate('learning', { courseId: courseB.doc.course.id });
    await screenshot('10-learning-b');
  });
  await step('Screen: the sidebar score card shows the current learning score', async () => {
    await wait(1200);
    const shown = await js<string>('(document.querySelector("[data-testid=score-badge-value]") || {}).textContent || ""');
    const score = h.score.status().score;
    expect(Number(shown) === score, 'card shows ' + shown + ', score is ' + score);
    await screenshot('10b-score-card');
    return score;
  }, (n) => n + ' points');
  await step('Screen: assessment in progress', async () => {
    const v = await h.exams.start(courseB.doc.course.id, courseB.assessmentId);
    await navigate('about');
    await navigate('assessments', { attemptId: v.attemptId });
    await screenshot('11-assessment');
  });
  await step('Screen: dark theme', async () => {
    h.settings.update({ theme: 'dark' });
    await reload();
    await navigate('courses');
    await screenshot('12-courses-dark');
    await navigate('results');
    await screenshot('13-results-dark');
    h.settings.update({ theme: 'light' });
  });
  await step('Screen: Chinese (zh-CN)', async () => {
    h.settings.update({ language: 'zh-CN' });
    await reload();
    await navigate('about');
    await screenshot('14-about-zh');
    await navigate('courses');
    await screenshot('15-courses-zh');
    h.settings.update({ language: 'en' });
  });
  /* ---------------- cracked Learning Explorer (services/integrity.ts) ---------------- */
  const hx = machineId.replace(/^HW-/, 'HX-');
  const count = (t: string) => Number(ctx.db.scalar('SELECT COUNT(*) FROM ' + t));
  const history = () => ['section_progress', 'exam_attempts', 'practice_attempts', 'notes', 'score_events'].map((t) => t + '=' + count(t)).join(',');
  let historyBefore = '';
  let scoreBefore = 0;
  await step('Integrity: a genuine device with licensed study is not flagged', () => {
    const s = api.integrity.check(api.licenses.tamperedCourses());
    expect(!s.cracked, JSON.stringify(s.reasons));
    expect(h.app.info().machineId === machineId, 'machine id changed');
  });
  await step('Cracked: a course studied without a license is detected at results export; every student is reset; the file reports HX-', async () => {
    // What a cracked build leaves behind: study on a course whose license check was skipped (no signed license on record).
    const before = count('section_progress');
    historyBefore = history();
    scoreBefore = h.score.status().score;
    ctx.db.run('DELETE FROM license_proof WHERE course_id = :c', { c: courseC.doc.course.id });
    const file = path.join(fixtures, 'cracked.result');
    queue.push(file);
    await h.results.exportJson();
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const d = data.device || {};
    expect(d.cracked === true && d.machineId === hx && Array.isArray(d.reasons) && d.reasons.some((r: string) => r.indexOf('Web Design') >= 0), JSON.stringify(d));
    expect(Array.isArray(d.students) && d.students.indexOf('student1') >= 0, 'students not listed');
    expect(before > 0 && count('section_progress') === 0 && count('exam_attempts') === 0 && count('practice_attempts') === 0 && count('notes') === 0 && count('score_events') === 0, 'history not reset');
    expect(count('students') >= 2, 'accounts were removed');
    expect(h.app.info().machineId === hx, 'app shows ' + h.app.info().machineId);
    return d.reasons.join(' | ');
  }, (s) => s);
  await step('Cracked: learning, license activation and purchase requests are locked; the lock screen shows HX-', async () => {
    await rejects(() => api.library.load(courseId), /locked/);
    const l = makeDelegatedLicense(pkgC, listGen, { number: 'WD-0000-0000-0000-0001', bindId: machineId, machineBound: true, deviceKey: api.licenses.deviceKeys().encPublic });
    await rejects(() => h.licenses.activate(l.token), /locked/);
    const st = h.score.status();
    expect(st.blocked && st.cracked === true && st.deviceId === hx, JSON.stringify(st));
    const req = await h.licenses.purchaseRequest(courseId);
    expect(req.machineId === hx && req.text === hx, 'purchase request ' + req.machineId);
    await reload();
    await navigate('learning');
    await wait(900);
    const shown = await js<string>('(document.querySelector("[data-testid=lock-device-id]") || {}).textContent || ""');
    expect(shown.trim() === hx && (await js<boolean>('!!document.querySelector("[data-testid=cracked-alert]")')), 'lock screen: ' + shown);
    await screenshot('18-cracked-lock');
  });
  await step('Cracked: the lock survives an edited database; ordinary score codes are refused', async () => {
    ctx.db.run("DELETE FROM settings WHERE key = 'deviceIntegrity'");
    expect(api.integrity.cracked, 'lock lost with the database setting');
    await rejects(() => Promise.resolve().then(() => h.score.redeem(scoreCode(listGen, {}))), /locked/);
  });
  await step('Unlock code (#unlock, 300 points) restores the study history, adds the points and opens the device again', async () => {
    const r = h.score.redeem(scoreCode(listGen, { u: '#unlock', pts: 300 }));
    expect(r.unlocked === true && !r.cracked && !r.blocked && r.deviceId === machineId && r.added === 300 && (r.restored || 0) > 0, JSON.stringify(r));
    const restoredHistory = history().replace(/score_events=\d+/, '');
    expect(restoredHistory === historyBefore.replace(/score_events=\d+/, ''), 'history ' + restoredHistory + ' (before ' + historyBefore + ')');
    expect(r.score === scoreBefore + 300, 'score ' + r.score + ' (before ' + scoreBefore + ')');
    expect(!api.integrity.check(api.licenses.tamperedCourses()).cracked, 'restored history flagged again');
    expect(!ctx.db.scalar("SELECT 1 FROM settings WHERE key = 'deviceIntegrityBackup'"), 'backup left');
    expect(!fs.existsSync(path.join(ctx.userDataDir, 'device-lock.json')), 'lock file left');
    expect(h.app.info().machineId === machineId, 'still HX');
    await api.library.load(courseId);
    await rejects(() => Promise.resolve().then(() => h.score.redeem(scoreCode(listGen, { u: '#unlock', pts: 300 }))), /not needed/);
    return historyBefore;
  }, (x) => x);
  await step('Screen: sign-in', async () => {
    h.auth.logout();
    await reload();
    const enabled = await js<boolean>('(() => { const b = document.querySelector("[data-testid=face-signin]"); return !!b && !b.disabled; })()');
    expect(enabled, 'face sign-in button is missing or disabled');
    await screenshot('16-login');
    // An account without a face template: the button explains that the face is set up after one password sign-in.
    await js('(() => { const c = Array.from(document.querySelectorAll(".account-chip")).find((x) => x.textContent.indexOf("Second Learner") >= 0); c && c.click(); return true; })()');
    await wait(300);
    await js('document.querySelector("[data-testid=face-signin]").click(), true');
    await wait(500);
    const info = await js<string>('(document.querySelector(".login-card .alert.info") || {}).textContent || ""');
    expect(/password once/.test(info), 'no setup hint: ' + info);
    await screenshot('17-login-face-setup');
  });
  return finish();

  function finish(): number {
    const failed = steps.filter((s) => !s.ok);
    fs.writeFileSync(path.join(dir, 'self-test-report.json'), JSON.stringify({ passed: steps.length - failed.length, failed: failed.length, steps }, null, 2));
    return failed.length === 0 ? 0 : 1;
  }
}
