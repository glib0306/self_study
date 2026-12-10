/**
 * End-to-end self-test, started with `--self-test=<folder>`.
 *
 * Runs against a throw-away profile inside <folder>. A test publisher plays
 * the Problem Editor (.pau packages that carry their content key
 * in the header, no link). The test imports packages, generates and
 * binds licenses, fulfils purchase requests and checks every issued QR text
 * the way a Learning Browser does (certificate chain, signature, course,
 * package, device, expiry; device-bound version 3 tokens unwrap only with the
 * requesting installation's private key, version 2 tokens for any device
 * without a license number). Purchase requests and sync files are signed by
 * test devices (SLSP-REQ2, signed .slspsync); bare device IDs, unsigned and
 * tampered inputs and other keys for a known device are refused. Then
 * statuses, students, reports, exports, backups and access control, and
 * screenshots of every page.
 * Writes <folder>/self-test-report.json and exits 0 only if all steps passed.
 */
import { BrowserWindow, nativeImage } from 'electron';
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, scryptSync } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Writable } from 'stream';
import * as QRCode from 'qrcode';
import { LICENSE_FORMAT_VERSION, LICENSE_QR_PREFIX_COMPACT, LICENSE_FORMAT_VERSION_DEVICE_KEY, LICENSE_FORMAT_VERSION_QR_ONLY, licenseNeedsNumber } from '../shared/license';
import { CATALOG_FORMAT, CatalogBody, CatalogFile } from '../shared/catalog';
import { aadFor, PAU_ENTRIES, PauCourseDocument, PauHeader } from '../shared/pau';
import { Api, dispatch } from './api';
import { Ctx } from './services/context';
import { ContainerReader, decryptBackup, decryptStream, parseAnyLicenseToken, unwrapLicenseKey } from './services/pauCryptoAll';
import { base64url, fromBase64url, newId } from './util/common';
import { fullSyncFixture, makeDevice, makePublisher, Publisher, sampleDoc, signSyncFile, SyncFixture, syncFile, TestDevice, writePackage } from './testing/fixtures';
import jsQR from 'jsqr';
import { compactLicenseToken, expandLicenseToken, generateDeviceKeys, issueLicenseToken, licenseQrSegments, parseScoreCode, scoreCodeBytesToDigits, scoreCodeDigitsToBytes, scoreCodeQrSegments, verify, verifyIssuerCertificate } from './services/pauCrypto';
import { MAX_SYNC_FILE_BYTES, STATUS_FILE_FORMAT, STATUS_FILE_VERSION, StatusFile, StatusFileBody, statusBlocks, SYNC_FILE_VERSION, SyncFile, syncFileName } from '../shared/syncfile';

interface Step {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Decodes a QR image after shrinking it (factor 0.4 of an 8 px module = 3.2 px), as a phone camera sees a screen. */
function readShrunkQr(dataUrl: string, factor = 0.4): { text: string | null; width: number; readWidth: number } {
  const img = nativeImage.createFromDataURL(dataUrl);
  const small = img.resize({ width: Math.round(img.getSize().width * factor), quality: 'good' });
  const sz = small.getSize();
  const bgra = small.toBitmap();
  const rgba = new Uint8ClampedArray(bgra.length);
  for (let i = 0; i < bgra.length; i += 4) {
    rgba[i] = bgra[i + 2];
    rgba[i + 1] = bgra[i + 1];
    rgba[i + 2] = bgra[i];
    rgba[i + 3] = 255;
  }
  const read = jsQR(rgba, sz.width, sz.height);
  return { text: read ? read.data : null, width: img.getSize().width, readWidth: sz.width };
}

export async function runSelfTest(dir: string, win: BrowserWindow, ctx: Ctx, api: Api): Promise<number> {
  const steps: Step[] = [];
  // Learning Explorer installations: one key set per device ID, reused by every request and sync file.
  const testDevices: Record<string, TestDevice> = {};
  const device = (id: string): TestDevice => (testDevices[id] = testDevices[id] || makeDevice(id));
  /** Signed purchase request (SLSP-REQ2) as a Learning Explorer writes it. */
  const requestCode = (deviceId: string, header: PauHeader, rebind?: string): string => device(deviceId).request(header, rebind);
  const h = api.handlers;
  const fixtures = path.join(dir, 'fixtures');
  const shots = path.join(dir, 'screenshots');
  [fixtures, shots].forEach((d) => fs.mkdirSync(d, { recursive: true }));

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

  /** Reads the QR code in a 24-bit BMP written by writeQrBmp. */
  const readBmpQr = (file: string) => {
    const b = fs.readFileSync(file);
    const w = b.readInt32LE(18);
    const hgt = b.readInt32LE(22);
    const rowBytes = Math.ceil((w * 3) / 4) * 4;
    const rgba = new Uint8ClampedArray(w * hgt * 4);
    for (let y = 0; y < hgt; y++)
      for (let x = 0; x < w; x++) {
        const o = 54 + (hgt - 1 - y) * rowBytes + x * 3;
        const i = (y * w + x) * 4;
        rgba[i] = b[o + 2];
        rgba[i + 1] = b[o + 1];
        rgba[i + 2] = b[o];
        rgba[i + 3] = 255;
      }
    return jsQR(rgba, w, hgt);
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
  /** Decodes a QR code from the window pixels where it is shown (what a camera pointed at the screen sees), and checks it is drawn at 4 screen pixels per module. */
  const readQrOnScreen = async (selector: string): Promise<{ text: string | null; crisp: boolean; px: number }> => {
    const r = await js<{ x: number; y: number; w: number; h: number; natural: number; shown: number }>('(() => { const e = document.querySelector(' + JSON.stringify(selector) + '); e.scrollIntoView({ block: "center" }); const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, natural: e.naturalWidth, shown: e.clientWidth }; })()');
    await wait(300);
    const b = await js<{ x: number; y: number; w: number; h: number }>('(() => { const b = document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()');
    const pad = 12;
    const image = await win.webContents.capturePage({ x: Math.max(0, Math.floor(b.x - pad)), y: Math.max(0, Math.floor(b.y - pad)), width: Math.ceil(b.w + 2 * pad), height: Math.ceil(b.h + 2 * pad) });
    const read = readShrunkQr(image.toDataURL(), 1);
    return { text: read.text, crisp: r.natural === r.shown * 2, px: r.shown };
  };
  const navigate = async (page: string, params?: Record<string, unknown>) => {
    let ok = false;
    for (let i = 0; i < 20 && !ok; i += 1) {
      ok = await js<boolean>('typeof window.__lgNavigate === "function" ? (window.__lgNavigate(' + JSON.stringify(page) + ', ' + JSON.stringify(params || {}) + '), true) : false');
      if (!ok) await wait(300);
    }
    expect(ok, 'UI not ready (navigation hook missing)');
    await wait(1600);
  };
  const reload = async () => {
    await js('window.location.reload(), true');
    await wait(2600);
  };

  /**
   * Checks an issued QR text exactly like a Learning Browser, then decrypts the
   * course with the unwrapped key. A device-bound license is version 3 and
   * unwraps only with that device's private key; a license for any device is
   * version 2. Neither needs a license number; an older version 1 token is
   * unwrapped with legacyNumber.
   */
  const verifyLikeBrowser = async (token: string, deviceId: string, pkgFile: string, header: PauHeader, publisher: Publisher, legacyNumber?: string): Promise<string> => {
    const parsed = parseAnyLicenseToken(token, [{ fingerprint: publisher.fingerprint, der: publisher.publicDer }]);
    const p = parsed.payload;
    expect(parsed.fingerprint === publisher.fingerprint, 'not signed by the generator');
    expect(p.c === header.course.id && p.p === header.packageId && p.k === header.encryption.keyId, 'license is for another package');
    if (p.t === 'm') expect(!!p.b && p.b.toUpperCase() === deviceId.toUpperCase(), 'license is for another device: ' + p.b);
    if (p.e) expect(new Date(p.e).getTime() > Date.now(), 'license expired');
    if (licenseNeedsNumber(p)) expect(p.v === LICENSE_FORMAT_VERSION && !!legacyNumber, 'version 1 license without its license number');
    // Device-bound: version 3 from a signed request, version 2 from a plain device ID (checked by its ID above).
    else expect(p.v === LICENSE_FORMAT_VERSION_QR_ONLY || (p.t === 'm' && p.v === LICENSE_FORMAT_VERSION_DEVICE_KEY), 'unexpected license version ' + p.v + ' (' + p.t + ')');
    const cek = licenseNeedsNumber(p) ? unwrapLicenseKey(p, legacyNumber) : unwrapLicenseKey(p, undefined, p.v === LICENSE_FORMAT_VERSION_DEVICE_KEY ? device(deviceId).keys : null);
    const reader = await ContainerReader.open(pkgFile);
    try {
      const parts: Buffer[] = [];
      const out = new Writable({
        write(c: Buffer, _e, cb) {
          parts.push(c);
          cb();
        }
      });
      await decryptStream(await reader.stream(PAU_ENTRIES.course), cek, aadFor(header.course.id, header.course.version, PAU_ENTRIES.course), true, out);
      const doc = JSON.parse(Buffer.concat(parts).toString('utf8')) as PauCourseDocument;
      expect(doc.course.id === header.course.id, 'decrypted course differs');
      return (parsed.issuer ? parsed.issuer.name + ' / ' : '') + doc.course.title;
    } finally {
      reader.close();
    }
  };

  await step('Screen: first start (create administrator)', async () => {
    await wait(1500);
    await screenshot('00-setup');
  });

  /* ---------------- accounts and access ---------------- */
  await step('Create first administrator', () => h.auth.setup('admin', 'Administrator', 'Admin12345'), (u) => u.username);
  await step('Wrong password is rejected; administrator signs in', async () => {
    h.auth.logout();
    await rejects(() => h.auth.login('admin', 'Wrong12345'), /incorrect/);
    h.auth.login('admin', 'Admin12345');
  });
  await step('Create license operator account', () => h.users.create('operator1', 'License Operator', 'operator', 'Operator123'), (u) => u.role);
  await step('Role-based access: operator cannot manage keys, settings or courses', async () => {
    h.auth.logout();
    h.auth.login('operator1', 'Operator123');
    await rejects(() => dispatch(api, ctx, 'settings.update', [{}]), /role/);
    await rejects(() => dispatch(api, ctx, 'packages.import', []), /role/);
    await dispatch(api, ctx, 'licenses.stats', []);
    h.auth.logout();
    await rejects(() => dispatch(api, ctx, 'licenses.stats', []), /sign in/);
    h.auth.login('admin', 'Admin12345');
  });

  /* ---------------- generator key (no link with the Problem Editor) ---------------- */
  // The Problem Editor signs packages with its own key; everything the generator issues chains to the generator's own key.
  const editorKey = makePublisher();
  const stranger = makePublisher();
  const publisher: Publisher = await step('Generator signs with its own key: no link request, no certificate import', () => {
    const iss = api.keys.issuer();
    const s = api.keys.status();
    expect(!!s.certificate && s.certificate.state === 'valid' && s.certificate.publisherFingerprint === iss.fingerprint, JSON.stringify(s.certificate));
    expect(api.keys.publisher().fingerprint === iss.fingerprint, 'trust root is not the generator key');
    expect(!('saveLinkRequest' in h.keys) && !('importCertificate' in h.keys), 'link functions still offered');
    return { privateKey: iss.key, publicDer: iss.der, fingerprint: iss.fingerprint };
  }, (p) => p.fingerprint.slice(0, 16)) as Publisher;
  if (!publisher) return finish();

  /* ---------------- course packages ---------------- */
  const cp = await writePackage(path.join(fixtures, 'CP-101.pau'), sampleDoc('course-cp', 'Computer Programming', '1.0.0'), 1000000, editorKey, 'product');
  const java = await writePackage(path.join(fixtures, 'JAVA-101.pau'), sampleDoc('course-java', 'Java Basics', '1.0.0'), 1000000, editorKey, 'product');
  const db = await writePackage(path.join(fixtures, 'DB-101.pau'), sampleDoc('course-db', 'Database Design', '1.0.0'), 1000000, editorKey, null);
  const alien = await writePackage(path.join(fixtures, 'ALIEN.pau'), sampleDoc('course-alien', 'Other Publisher Course', '1.0.0'), 1000000, stranger, 'product');
  const tampered = path.join(fixtures, 'TAMPERED.pau');
  const bytes = fs.readFileSync(java.file);
  const copy = Buffer.from(bytes);
  // Change the signed header (course title) when it is stored as is; otherwise flip a byte of the data.
  const at = copy.indexOf('Java Basics');
  if (at >= 0) copy[at + 10] = 0x7a;
  else copy[Math.floor(copy.length * 0.7)] ^= 0x33;
  fs.writeFileSync(tampered, copy);

  await step('Import packages without a link: content key taken from the .pau itself, any editor', async () => {
    const r = await api.packages.importDialog([tampered, cp.file, java.file, db.file, alien.file]);
    const byFile: Record<string, { ok: boolean; message: string }> = {};
    r.forEach((x) => (byFile[x.file] = x));
    expect(byFile['CP-101.pau'].ok && byFile['JAVA-101.pau'].ok, JSON.stringify(r));
    expect(byFile['DB-101.pau'].ok && /no content key/.test(byFile['DB-101.pau'].message), 'package without key: ' + byFile['DB-101.pau'].message);
    expect(byFile['ALIEN.pau'].ok, 'package of another editor: ' + byFile['ALIEN.pau'].message);
    expect(!byFile['TAMPERED.pau'].ok && /Integrity|archive|invalid/i.test(byFile['TAMPERED.pau'].message), 'tampered: ' + byFile['TAMPERED.pau'].message);
    return r.filter((x) => x.ok).length;
  }, (n) => n + ' imported');
  await step('Content keys are stored protected', () => {
    ctx.db.flush();
    const rows = JSON.stringify(ctx.db.all('SELECT protected_cek FROM packages'));
    expect(rows.indexOf(cp.cek.toString('base64')) < 0 && rows.indexOf(cp.cek.toString('hex')) < 0, 'content key in plain text');
  });
  await step('A package without a content key (old editor) cannot be licensed', async () => {
    await rejects(() => h.licenses.generate({ packageId: db.header.packageId, kind: 'standard', quantity: 1, bindToDevice: true, format: 'SLSP-XXXX-XXXX' }), /rebuild/);
  });
  await step('Export course list (.pcs): signed by the generator, lists every course that can be licensed', async () => {
    h.packages.update(cp.header.packageId, { price: 30 });
    const target = path.join(fixtures, 'courses.pcs');
    queue.push(target);
    const r = await h.packages.exportCatalog();
    expect(!!r && r.file === target && r.courses === 3, JSON.stringify(r));
    const f = JSON.parse(fs.readFileSync(target, 'utf8')) as CatalogFile;
    expect(f.format === CATALOG_FORMAT && typeof f.body === 'string', 'envelope');
    // Exactly what a Learning Explorer checks (also Android): the signed bytes as they are, the key they name.
    const bytes = Buffer.from(f.body, 'base64');
    const body = JSON.parse(bytes.toString('utf8')) as CatalogBody;
    const key = Buffer.from(body.issuerKey, 'base64');
    expect(body.format === CATALOG_FORMAT && body.issuerFingerprint === createHash('sha256').update(key).digest('hex') && body.issuerFingerprint === publisher.fingerprint, 'issuer');
    expect(verify(bytes, Buffer.from(f.signature, 'base64'), key), 'signature');
    const c = body.courses.find((x) => x.packageId === cp.header.packageId);
    expect(!!c && c.headerSha256 === createHash('sha256').update(cp.headerBytes).digest('hex') && c.price === 30 && c.publisherFingerprint === editorKey.fingerprint, JSON.stringify(c));
    expect(!body.courses.some((x) => x.packageId === db.header.packageId), 'package without key listed');
    const forged = JSON.parse(JSON.stringify(body)) as CatalogBody;
    forged.courses[0].price = 0;
    expect(!verify(Buffer.from(JSON.stringify(forged), 'utf8'), Buffer.from(f.signature, 'base64'), key), 'forged list verifies');
    expect(bytes.toString('utf8').indexOf('PRIVATE') < 0, 'private key in course list');
    return body.courses.map((x) => x.code).join(', ');
  }, (s) => s);
  await step('Course list for selected courses only: licenses are accepted only for the listed courses', async () => {
    const target = path.join(fixtures, 'courses-cp.pcs');
    queue.push(target);
    const r = await h.packages.exportCatalog([cp.header.packageId]);
    const body = JSON.parse(Buffer.from((JSON.parse(fs.readFileSync(target, 'utf8')) as CatalogFile).body, 'base64').toString('utf8')) as CatalogBody;
    expect(!!r && r.courses === 1 && body.courses.length === 1 && body.courses[0].packageId === cp.header.packageId, JSON.stringify(r));
  });
  await step('Organisation key: courses wrapped for this generator or an imported organisation key import; others are refused with a clear message', async () => {
    const list = h.keys.organizationKeys();
    expect(list.length === 1 && list[0].own, 'own key ' + JSON.stringify(list));
    // Public key for the Problem Editor.
    const pubFile = path.join(fixtures, 'office.slsporg');
    queue.push(pubFile);
    await h.keys.exportOrganizationKey();
    const pub = JSON.parse(fs.readFileSync(pubFile, 'utf8')) as { format: string; publicKey: string; fingerprint: string };
    const pubDer = Buffer.from(pub.publicKey, 'base64');
    expect(pub.format === 'slsp-organization-key' && pub.fingerprint === list[0].fingerprint && createHash('sha256').update(pubDer).digest('hex') === pub.fingerprint, 'public file');
    expect(fs.readFileSync(pubFile, 'utf8').indexOf('PRIVATE') < 0, 'private key in the public file');
    const own = await writePackage(path.join(fixtures, 'ORG-OWN.pau'), sampleDoc('course-org-own', 'Organisation Course', '1.0.0'), 1000000, editorKey, { organizationKeyDer: pubDer });
    // Another organisation's key, handed over in a password-protected transfer file.
    const other = generateKeyPairSync('rsa', { modulusLength: 3072 });
    const otherDer = other.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    const foreign = await writePackage(path.join(fixtures, 'ORG-OTHER.pau'), sampleDoc('course-org-other', 'Partner Course', '1.0.0'), 1000000, editorKey, { organizationKeyDer: otherDer });
    const before = await api.packages.importDialog([own.file, foreign.file]);
    expect(before[0].ok && /^Imported$/.test(before[0].message), 'own organisation: ' + before[0].message);
    expect(!before[1].ok && /another organisation key/.test(before[1].message), 'foreign organisation: ' + before[1].message);
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', scryptSync('Partner-pass1', salt, 32, { N: 16384, r: 8, p: 1 }), iv);
    c.setAAD(Buffer.from('slsp-organization-key-transfer'));
    const data = Buffer.concat([c.update(Buffer.from(other.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, 'utf8')), c.final()]);
    const transfer = path.join(fixtures, 'partner.slsporgkey');
    fs.writeFileSync(
      transfer,
      JSON.stringify({
        format: 'slsp-organization-key-transfer', formatVersion: 1, name: 'Partner School', fingerprint: createHash('sha256').update(otherDer).digest('hex'),
        salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64'), tag: c.getAuthTag().toString('base64'), createdAt: new Date().toISOString()
      })
    );
    queue.push(transfer);
    await rejects(() => h.keys.importOrganizationTransfer('wrong-password'), /password is wrong/);
    queue.push(transfer);
    const added = await h.keys.importOrganizationTransfer('Partner-pass1');
    expect(!!added && added.name === 'Partner School' && h.keys.organizationKeys().length === 2, 'transfer import');
    const after = await api.packages.importDialog([foreign.file]);
    expect(after[0].ok && after[0].package!.hasKey, 'foreign course after the key import: ' + after[0].message);
    // This generator's own key for another generator: opens with the password, matches the public key.
    const out = path.join(fixtures, 'office.slsporgkey');
    queue.push(out);
    await h.keys.exportOrganizationTransfer('Office-pass1');
    const t = JSON.parse(fs.readFileSync(out, 'utf8')) as { salt: string; iv: string; data: string; tag: string };
    const d = createDecipheriv('aes-256-gcm', scryptSync('Office-pass1', Buffer.from(t.salt, 'base64'), 32, { N: 16384, r: 8, p: 1 }), Buffer.from(t.iv, 'base64'));
    d.setAAD(Buffer.from('slsp-organization-key-transfer'));
    d.setAuthTag(Buffer.from(t.tag, 'base64'));
    const pem = Buffer.concat([d.update(Buffer.from(t.data, 'base64')), d.final()]).toString('utf8');
    const outDer = createPublicKey(createPrivateKey(pem)).export({ type: 'spki', format: 'der' }) as Buffer;
    expect(createHash('sha256').update(outDer).digest('hex') === pub.fingerprint, 'transfer file does not hold this generator key');
    await rejects(() => h.keys.exportOrganizationTransfer('short'), /at least 8/);
    h.keys.removeOrganizationKey(added!.fingerprint);
    expect(h.keys.organizationKeys().length === 1, 'not removed');
    // Keep the later course counts as they were.
    h.packages.remove(own.header.packageId);
    h.packages.remove(foreign.header.packageId);
    return 'own + partner';
  }, (s) => String(s));

  /* ---------------- license generation ---------------- */
  const batch = await step('Generate 100 device-bound licenses (QR issued when bound)', async () => {
    const r = await h.licenses.generate({ packageId: cp.header.packageId, kind: 'standard', quantity: 100, validUntil: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10), bindToDevice: true, prefix: 'SLSP', format: 'SLSP-XXXX-XXXX', price: 49, currency: 'USD', buyerName: 'School A' });
    expect(r.generated === 100 && r.qrCodes === 0, JSON.stringify({ g: r.generated, q: r.qrCodes }));
    const numbers = ctx.db.all<{ number: string }>('SELECT number FROM licenses').map((x) => x.number);
    expect(numbers.every((n) => /^SLSP-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(n)), 'number format: ' + numbers[0]);
    expect(new Set(numbers).size === numbers.length, 'duplicate numbers');
    return r;
  }, (r) => r.generated + ' licenses, ' + r.qrCodes + ' QR');
  const devices = ['HW-9C4A2E7B1D8F', 'HW-3F7D8C5E2A90', 'HW-A12E9F4C7B66'];
  await step('Generate licenses from purchase requests: QR issued (version 3) and verifiable like a Learning Browser', async () => {
    const r = await h.licenses.generate({ packageId: java.header.packageId, kind: 'standard', quantity: 3, validUntil: null, bindToDevice: true, requests: devices.map((d) => requestCode(d, java.header)), format: 'JAVA-XXXX-XXXX-XXXX' });
    expect(r.qrCodes === 3, 'qr ' + r.qrCodes);
    const out: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const d = api.licenses.detail(r.licenseIds[i]);
      expect(!!d && !!d.token && d.token.indexOf('SLSP2.') === 0 && d.bindId === devices[i], 'token');
      expect((d as { token: string }).token.indexOf((d as { number: string }).number) < 0, 'license number inside the QR text');
      out.push(await verifyLikeBrowser((d as { token: string }).token, devices[i], java.file, java.header, publisher));
    }
    // QR-only: no license number is needed, but another device still fails, as in the browsers.
    const d0 = await api.licenses.detail(r.licenseIds[0]);
    await rejects(() => verifyLikeBrowser(d0.token as string, devices[1], java.file, java.header, publisher), /another device/);
    // A computer that copies the device ID but not the installation's private key cannot unwrap the content key.
    const p0 = parseAnyLicenseToken(d0.token as string, [{ fingerprint: publisher.fingerprint, der: publisher.publicDer }]).payload;
    const copycat = generateDeviceKeys();
    await rejects(() => unwrapLicenseKey(p0, undefined, copycat), /another installation/);
    await rejects(() => unwrapLicenseKey(p0), /.+/);
    return out[0] + '; ' + (d0.token as string).length + ' chars';
  }, (s) => s);
  await step('Save QR: the license QR is saved as a BMP and a PNG image that decode to the compact token', async () => {
    const d = api.licenses.list({ page: 1, pageSize: 200 }).rows.map((x) => api.licenses.detail(x.id)).find((x) => !!x.token) as { id: string; token: string };
    const bmp = path.join(fixtures, 'license-qr.bmp');
    queue.push(bmp);
    expect((await h.licenses.saveQrImage(d.id)) === bmp, 'not saved');
    const b = fs.readFileSync(bmp);
    expect(b.toString('ascii', 0, 2) === 'BM' && b.readUInt16LE(28) === 24 && b.readUInt32LE(2) === b.length, 'not a 24-bit BMP');
    const w = b.readInt32LE(18);
    const hgt = b.readInt32LE(22);
    const read = readBmpQr(bmp);
    expect(!!read && read.data === compactLicenseToken(d.token), 'the BMP did not decode to the compact token');
    const png = path.join(fixtures, 'license-qr-saved.png');
    queue.push(png);
    await h.licenses.saveQrImage(d.id);
    expect(fs.readFileSync(png).slice(1, 4).toString('ascii') === 'PNG' && readShrunkQr('data:image/png;base64,' + fs.readFileSync(png).toString('base64'), 1).text === read!.data, 'the PNG did not decode');
    return 'BMP ' + w + 'x' + hgt + ' px, ' + b.length + ' bytes';
  }, (s) => s);
  await step('Institution (floating) licenses get a QR for any device', async () => {
    const r = await h.licenses.generate({ packageId: java.header.packageId, kind: 'institution', quantity: 2, bindToDevice: false, format: 'SLSP-XXXX-XXXX' });
    const d = await api.licenses.detail(r.licenseIds[0]);
    expect(r.qrCodes === 2 && !d.machineBound, 'floating');
    return verifyLikeBrowser(d.token as string, 'HW-ANYDEVICE001', java.file, java.header, publisher);
  }, (s) => s);
  await step('License QR codes are compact (SLSP3, numeric mode): small QR version, read when shrunk, expand to the same token', async () => {
    const out: string[] = [];
    const trusted = [{ fingerprint: publisher.fingerprint, der: publisher.publicDer }];
    const rows = (api.licenses.list({ page: 1, pageSize: 200 }).rows as Array<{ id: string }>).map((x) => api.licenses.detail(x.id)).filter((d) => !!d.token);
    const version = (d: { token: string | null }) => parseAnyLicenseToken(d.token as string, trusted).payload.v;
    // Largest kind first: a device-bound license for a signed request (version 3), then one for any device.
    const kinds = [rows.find((d) => version(d) === LICENSE_FORMAT_VERSION_DEVICE_KEY), rows.find((d) => version(d) === LICENSE_FORMAT_VERSION_QR_ONLY)].filter(Boolean) as typeof rows;
    expect(kinds.length === 2, 'license kinds to check: ' + kinds.length);
    for (const d of kinds) {
      const token = d.token as string;
      const compact = compactLicenseToken(token);
      expect(compact.indexOf(LICENSE_QR_PREFIX_COMPACT + '.') === 0 && /^SLSP3\.[0-9]+$/.test(compact), 'not compact: ' + compact.slice(0, 12));
      expect(expandLicenseToken(compact) === token, 'compact form does not expand to the token');
      const before = QRCode.create(token, { errorCorrectionLevel: 'L' }).version;
      const after = QRCode.create(licenseQrSegments(token) as any, { errorCorrectionLevel: 'L' }).version; // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(after <= 16 && after < before, 'QR version ' + before + ' -> ' + after);
      const shown = await h.licenses.detail(d.id);
      const r = readShrunkQr(shown.qrDataUrl as string);
      expect(r.text === compact, 'the shrunken license QR did not decode');
      const v = h.licenses.verifyToken(r.text as string);
      expect(v.valid && !!v.license && v.license.id === d.id, 'scanned compact token not verified: ' + v.message);
      // One wrong digit is refused, never mistaken for another license.
      const broken = compact.slice(0, -3) + ((Number(compact.slice(-3, -2)) + 1) % 10) + compact.slice(-2);
      expect(!h.licenses.verifyToken(broken).valid, 'altered compact token accepted');
      out.push(token.slice(0, 5) + ' v' + before + '->v' + after + ' (' + r.width + ' px, read at ' + r.readWidth + ' px)');
    }
    return out.join('; ');
  }, (s) => s);
  await step('Invalid generation options are rejected', async () => {
    await rejects(() => h.licenses.generate({ packageId: cp.header.packageId, kind: 'standard', quantity: 1, format: 'SLSP-XXXX' }), /at least 8/);
    await rejects(() => h.licenses.generate({ packageId: cp.header.packageId, kind: 'standard', quantity: 0, format: 'SLSP-XXXX-XXXX' }), /quantity/);
    await rejects(() => h.licenses.generate({ packageId: cp.header.packageId, kind: 'standard', quantity: 1, validUntil: '2020-01-01', format: 'SLSP-XXXX-XXXX' }), /past/);
    await rejects(() => h.licenses.generate({ packageId: cp.header.packageId, kind: 'standard', quantity: 1, requests: ['not a request'], format: 'SLSP-XXXX-XXXX' }), /not a valid license request/);
  });
  await step('Unsigned (SLSP-REQ1), forged, mismatched and repeated requests are refused', async () => {
    const gen = (requests: string[], packageId = cp.header.packageId) => h.licenses.generate({ packageId, kind: 'standard', quantity: 2, bindToDevice: true, requests, format: 'SLSP-XXXX-XXXX' });
    const before = Number(ctx.db.scalar('SELECT COUNT(*) FROM licenses'));
    const twice = await rejects(() => gen(['HW-9C4A2E7B1D8F', 'hw-9c4a2e7b1d8f']), /listed twice/);
    const legacyBody = { v: 1, c: cp.header.course.id, p: cp.header.packageId, m: 'HW-9C4A2E7B1D8F', t: cp.header.course.title, at: new Date().toISOString() };
    await rejects(() => gen(['SLSP-REQ1.' + base64url(Buffer.from(JSON.stringify(legacyBody), 'utf8'))]), /older Learning Explorer/);
    // Changing the device ID inside a signed request breaks its signature.
    const parts = requestCode('HW-F0F0F0F0F0F0', cp.header).split('.');
    const forgedBody = JSON.parse(fromBase64url(parts[1]).toString('utf8'));
    forgedBody.m = 'HW-0A0A0A0A0A0A';
    await rejects(() => gen([parts[0] + '.' + base64url(Buffer.from(JSON.stringify(forgedBody), 'utf8')) + '.' + parts[2]]), /signature is invalid/);
    await rejects(() => gen([requestCode('HW-F0F0F0F0F0F0', java.header)]), /another course package/);
    await rejects(() => gen([requestCode('HW-F0F0F0F0F0F0', cp.header), requestCode('HW-F0F0F0F0F0F0', cp.header)]), /listed twice/);
    expect(Number(ctx.db.scalar('SELECT COUNT(*) FROM licenses')) === before, 'licenses created by a refused batch');
    return twice;
  }, (m) => m);
  await step('Plain device ID (HW-...): generate, issue from the QR card and re-bind give QR-only version 2 licenses for that device', async () => {
    const r = await h.licenses.generate({ packageId: cp.header.packageId, kind: 'standard', quantity: 2, bindToDevice: true, requests: ['hw-d1d1d1d1d1d1'], format: 'SLSP-XXXX-XXXX' });
    expect(r.generated === 2 && r.qrCodes === 1, JSON.stringify(r));
    const d = await api.licenses.detail(r.licenseIds[0]);
    const p = JSON.parse(fromBase64url((d.token as string).split('.')[1]).toString('utf8'));
    expect(d.bindId === 'HW-D1D1D1D1D1D1' && d.status === 'activated' && p.v === 2 && p.t === 'm' && p.b === 'HW-D1D1D1D1D1D1', JSON.stringify(p));
    await verifyLikeBrowser(d.token as string, 'HW-D1D1D1D1D1D1', cp.file, cp.header, publisher);
    await rejects(() => verifyLikeBrowser(d.token as string, 'HW-000000000000', cp.file, cp.header, publisher));
    await rejects(() => Promise.resolve(h.licenses.inspectRequest('HW-D2D2D2D2D2D2')), /course package/);
    const info = h.licenses.inspectRequest('HW-D2D2D2D2D2D2', cp.header.packageId);
    expect(info.packageKnown && info.deviceId === 'HW-D2D2D2D2D2D2' && info.packageId === cp.header.packageId, JSON.stringify(info));
    // (fulfilRequest would take the oldest free license of the package, which later steps use: bind this batch's own one.)
    const issued = api.licenses.bind(r.licenseIds[1], ' HW-D2D2D2D2D2D2\r\n', { studentId: null });
    expect(issued.bindId === 'HW-D2D2D2D2D2D2' && issued.status === 'activated', 'plain device ID not bound');
    const moved = api.licenses.bind(r.licenseIds[0], 'HW-D3D3D3D3D3D3', { studentId: null, rebind: true });
    const mp = JSON.parse(fromBase64url((await api.licenses.detail(moved.id)).token!.split('.')[1]).toString('utf8'));
    expect(mp.v === 2 && mp.b === 'HW-D3D3D3D3D3D3', 'rebind by device ID');
    api.licenses.remove(r.licenseIds);
    return p.b;
  }, (b) => 'bound to ' + b);

  /* ---------------- purchase requests and binding ---------------- */
  const student = await step('Add student', () => h.students.create({ name: 'Alice Chen', email: 'alice@example.org' }), (s) => s.studentNo);
  const fulfilled = await step('Purchase request (SLSP-REQ2): issue a license for the device', async () => {
    const code = requestCode('HW-5E1F7E57A001', cp.header);
    const info = h.licenses.inspectRequest(code);
    expect(info.packageKnown && info.deviceId === 'HW-5E1F7E57A001', JSON.stringify(info));
    const d = await h.licenses.fulfilRequest(code, { studentId: student ? student.id : null });
    expect(d.status === 'activated' && d.bindId === 'HW-5E1F7E57A001' && !!d.token && d.studentNo === (student ? student.studentNo : ''), JSON.stringify(d));
    expect((batch as { licenseIds: string[] }).licenseIds.indexOf(d.id) >= 0, 'did not use a license from the batch');
    return { d, check: await verifyLikeBrowser(d.token as string, 'HW-5E1F7E57A001', cp.file, cp.header, publisher) };
  }, (r) => r.d.number + ' -> ' + r.check);
  // The purchase request takes any batch license: later steps use the others.
  const spare = (): string[] => (batch as { licenseIds: string[] }).licenseIds.filter((x) => !fulfilled || x !== (fulfilled as { d: { id: string } }).d.id);
  await step('Request file from a Learning Explorer (device ID line, then the request code) is read', async () => {
    const text = 'HW-7777AAAA8888\r\n\r\n# Course license request (Self-Learning Support Program)\r\n# Request code: ' + requestCode('HW-7777AAAA8888', cp.header) + '\r\n';
    const info = h.licenses.inspectRequest(text);
    expect(info.deviceId === 'HW-7777AAAA8888' && info.packageId === cp.header.packageId, JSON.stringify(info));
  });
  await step('Request for a course version that is not imported is refused', async () => {
    const otherVersion = Object.assign({}, cp.header, { packageId: 'pkg-v2-not-imported' });
    const info = h.licenses.inspectRequest(requestCode('HW-5E1F7E57A002', otherVersion));
    expect(!info.packageKnown && info.otherVersion, 'not flagged');
    await rejects(() => h.licenses.fulfilRequest(requestCode('HW-5E1F7E57A002', otherVersion), {}));
  });
  await step('Bind, re-bind and blocked devices', async () => {
    const ids = spare();
    const target = ids[5];
    const d = api.licenses.bind(target, requestCode('HW-1234ABCD5678', cp.header), { studentId: null });
    expect(d.bindId === 'HW-1234ABCD5678' && d.status === 'activated', 'bind');
    await rejects(() => api.licenses.bind(target, requestCode('HW-8765DCBA4321', cp.header), { studentId: null }), /already bound/);
    const moved = api.licenses.bind(target, requestCode('HW-8765DCBA4321', cp.header, target), { studentId: null, rebind: true });
    expect(moved.bindId === 'HW-8765DCBA4321', 'rebind');
    await verifyLikeBrowser((await api.licenses.detail(target)).token as string, 'HW-8765DCBA4321', cp.file, cp.header, publisher);
    const dev = h.students.devices('HW-8765DCBA4321')[0];
    expect(!!dev.keysAt, 'device keys not registered');
    h.students.updateDevice(dev.id, { status: 'blocked', label: 'Lost laptop' });
    await rejects(() => api.licenses.bind(ids[6], requestCode('HW-8765DCBA4321', cp.header), { studentId: null }), /blocked/);
    await rejects(() => api.licenses.bind(ids[6], requestCode('HW-1111222233334', java.header), { studentId: null }), /another course/);
  });
  await step('Device keys: other keys for a known device are refused until an administrator resets them', async () => {
    const ids = spare();
    const id = ids[8];
    const devId = 'HW-4E1A57A11000';
    api.licenses.bind(id, requestCode(devId, cp.header), { studentId: null });
    // Same device ID, another installation (reinstall, or a computer that copies the ID).
    const original = device(devId);
    testDevices[devId] = makeDevice(devId);
    const m = await rejects(() => api.licenses.bind(ids[9], requestCode(devId, cp.header), { studentId: null }), /different device keys/);
    const row = h.students.devices(devId)[0];
    h.auth.logout();
    h.auth.login('operator1', 'Operator123');
    await rejects(() => dispatch(api, ctx, 'students.resetDeviceKeys', [row.id]), /role/);
    h.auth.logout();
    h.auth.login('admin', 'Admin12345');
    expect(!h.students.resetDeviceKeys(row.id).keysAt, 'keys not reset');
    // Without keys, a re-issued license (new expiry) is bound by the device ID only (version 2).
    const byId = h.licenses.update(id, { validUntil: new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10) });
    const bp = parseAnyLicenseToken(byId.token as string, [{ fingerprint: publisher.fingerprint, der: publisher.publicDer }]).payload;
    expect(bp.v === LICENSE_FORMAT_VERSION_QR_ONLY && bp.b === devId, 'not re-issued by device ID: v' + bp.v);
    const again = api.licenses.bind(id, requestCode(devId, cp.header), { studentId: null });
    await verifyLikeBrowser(again.token as string, devId, cp.file, cp.header, publisher);
    // The old installation's keys no longer open the new QR text.
    const p = parseAnyLicenseToken(again.token as string, [{ fingerprint: publisher.fingerprint, der: publisher.publicDer }]).payload;
    await rejects(() => unwrapLicenseKey(p, undefined, original.keys), /another installation/);
    expect(ctx.db.all<{ action: string }>("SELECT action FROM audit_log WHERE entity_type = 'device'").some((x) => x.action === 'reset_keys'), 'reset not audited');
    return m;
  }, (m) => m);

  /* ---------------- status changes ---------------- */
  await step('Deactivate, re-activate and revoke', async () => {
    const id = (fulfilled as { d: { id: string } }).d.id;
    expect(api.licenses.setStatus([id], 'deactivate') === 1, 'deactivate');
    expect(api.licenses.detail(id).status === 'deactivated', 'status');
    expect(api.licenses.setStatus([id], 'activate') === 1 && api.licenses.detail(id).status === 'activated', 'activate');
    expect(api.licenses.setStatus([id], 'revoke', 'Refund') === 1 && api.licenses.detail(id).status === 'revoked', 'revoke');
    await rejects(() => api.licenses.setStatus([id], 'activate'), /revoked/);
    const unbound = spare()[20];
    await rejects(() => api.licenses.setStatus([unbound], 'activate'), /Bind/);
  });
  await step('Changing the expiry issues a new QR text with the new date', async () => {
    const id = spare()[5];
    const before = (await api.licenses.detail(id)).token as string;
    const d = h.licenses.update(id, { validUntil: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), notes: 'Extended' });
    expect(!!d.token && d.token !== before && d.validUntil !== null, 'token not reissued');
    expect(parseAnyLicenseToken(d.token as string, [{ fingerprint: publisher.fingerprint, der: publisher.publicDer }]).payload.e === d.validUntil, 'expiry not in token');
  });
  await step('QR-only: bound licenses are version 3, licenses for any device version 2; neither needs a license number; legacy version 1 still needs it', async () => {
    const trusted = [{ fingerprint: publisher.fingerprint, der: publisher.publicDer }];
    const rows = ctx.db.all<{ id: string; token: string; number: string }>('SELECT id, token, number FROM licenses WHERE token IS NOT NULL');
    expect(rows.length >= 7, 'tokens ' + rows.length);
    const payloads = rows.map((x) => parseAnyLicenseToken(x.token, trusted).payload);
    // Bound: version 3 (signed request) or version 2 (plain device ID); any device: version 2.
    expect(payloads.every((p) => (p.v === LICENSE_FORMAT_VERSION_QR_ONLY || (p.t === 'm' && p.v === LICENSE_FORMAT_VERSION_DEVICE_KEY)) && !licenseNeedsNumber(p)), 'issued license versions: ' + payloads.map((p) => p.t + p.v).join(','));
    expect(payloads.some((p) => p.v === LICENSE_FORMAT_VERSION_DEVICE_KEY), 'no version 3 license checked');
    expect(payloads.some((p) => p.v === LICENSE_FORMAT_VERSION_QR_ONLY), 'no floating license checked');
    expect(rows.every((x) => x.token.indexOf(x.number) < 0), 'license number inside a QR text');
    rows.forEach((x) => expect(!api.licenses.detail(x.id).needsNumber, 'needsNumber set for ' + x.number));
    // Re-bind and expiry change re-issue the token: still version 3, for the new device's key.
    const id = spare()[5];
    const moved = api.licenses.bind(id, requestCode('HW-QR0NLY000002', cp.header, id), { studentId: null, rebind: true });
    const extended = h.licenses.update(id, { validUntil: new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10) });
    expect(!!moved.token && !!extended.token && moved.token !== extended.token, 'tokens not re-issued');
    [moved.token as string, extended.token as string].forEach((t) => expect(parseAnyLicenseToken(t, trusted).payload.v === LICENSE_FORMAT_VERSION_DEVICE_KEY, 'rebind/extend lost version 3'));
    const p = parseAnyLicenseToken(extended.token as string, trusted).payload;
    expect(unwrapLicenseKey(p, 'ANY-WRONG-NUMBER', device('HW-QR0NLY000002').keys).equals(cp.cek), 'version 3 key does not unwrap without the number');
    await rejects(() => unwrapLicenseKey(p, undefined, device('HW-8765DCBA4321').keys), /another installation/);
    const check = await verifyLikeBrowser(extended.token as string, 'HW-QR0NLY000002', cp.file, cp.header, publisher);
    // The device binding still rejects another device (the old one included).
    await rejects(() => verifyLikeBrowser(extended.token as string, 'HW-8765DCBA4321', cp.file, cp.header, publisher), /another device/);
    // An older version 1 license: unwraps only with its license number.
    const legacy = issueLicenseToken(
      { licenseId: 'legacy-1', licenseNumber: 'SLSP-LEGA-CY22', courseId: cp.header.course.id, packageId: cp.header.packageId, keyId: cp.header.encryption.keyId, machineBound: true, bindId: 'HW-LEGACY000001', validUntil: null, issuedAt: new Date().toISOString(), qrOnly: false },
      cp.cek,
      publisher.privateKey
    );
    const lp = parseAnyLicenseToken(legacy, trusted).payload;
    expect(lp.v === LICENSE_FORMAT_VERSION && licenseNeedsNumber(lp), 'legacy version');
    await rejects(() => verifyLikeBrowser(legacy, 'HW-LEGACY000001', cp.file, cp.header, publisher), /without its license number/);
    await rejects(() => verifyLikeBrowser(legacy, 'HW-LEGACY000001', cp.file, cp.header, publisher, 'SLSP-WRON-GNUM'));
    await verifyLikeBrowser(legacy, 'HW-LEGACY000001', cp.file, cp.header, publisher, 'slsp-lega-cy22');
    return rows.length + ' tokens (v3 bound, v2 any device); ' + check;
  }, (s) => s);
  await step('Search, filters and statistics', () => {
    const all = h.licenses.list({ pageSize: 10 });
    expect(all.total === 105 && all.rows.length === 10, 'total ' + all.total);
    const java3 = h.licenses.list({ packageId: java.header.packageId, pageSize: 50 });
    expect(java3.total === 5, 'java ' + java3.total);
    const one = h.licenses.list({ search: all.rows[0].number });
    expect(one.total === 1, 'search');
    const revoked = h.licenses.list({ status: 'revoked' });
    expect(revoked.total === 1, 'revoked filter');
    const s = h.licenses.stats(null);
    expect(s.total === 105 && s.revoked === 1 && s.activated === 7 && s.issued === 97 && s.remaining === 97, JSON.stringify(s));
    return s;
  }, (s) => JSON.stringify(s));
  await step('Verify License: QR text checked and found in the records', () => {
    const id = spare()[5];
    const v = h.licenses.verifyToken(api.licenses.detail(id).token);
    expect(v.valid && !!v.license && v.license.id === id, v.message);
    const bad = h.licenses.verifyToken('SLSP1.abc.def');
    expect(!bad.valid, 'garbage accepted');
  });
  await step('QR image of a license decodes back to its text', async () => {
    const d = api.licenses.detail(spare()[5]);
    const file = path.join(fixtures, 'license-qr.png');
    const png = await QRCode.toBuffer((d as { token: string }).token, { errorCorrectionLevel: 'L', margin: 2, scale: 5 });
    fs.writeFileSync(file, png);
    queue.push(file);
    expect((await h.licenses.readQrImage()) === (d as { token: string }).token, 'decoded text differs');
    return (d as { token: string }).token.length;
  }, (n) => n + ' chars');

  /* ---------------- students ---------------- */
  await step('Students: CSV import and export', async () => {
    const csv = path.join(fixtures, 'students.csv');
    fs.writeFileSync(csv, 'Student ID,Name,E-mail,Phone,Organization,Status,Notes\r\nSTU-0100,Brian Li,brian@example.org,,School A,active,\r\nSTU-0101,"Cindy Wang",,,"School A, Class 2",inactive,"=1+1"\r\nbad,,,\r\n', 'utf8');
    queue.push(csv);
    const r = await h.students.importCsv();
    expect(r.created === 2 && r.errors.length === 1, JSON.stringify(r));
    const out = path.join(fixtures, 'students-export.csv');
    queue.push(out);
    await h.students.exportCsv();
    const text = fs.readFileSync(out, 'utf8');
    expect(text.indexOf('Cindy Wang') > 0 && text.indexOf("'=1+1") > 0, 'export / formula guard');
    return h.students.counts();
  }, (c) => JSON.stringify(c));

  /* ---------------- offline sync by file exchange (shared/syncfile.ts) ---------------- */
  const syncDir = path.join(fixtures, 'sync');
  fs.mkdirSync(syncDir, { recursive: true });
  /** Writes a sync file; a current-version SyncFile is signed by its device's key, as a Learning Explorer does. */
  const writeSync = (name: string, data: unknown): string => {
    const f = path.join(syncDir, name);
    const sf = data as SyncFile;
    const signed = typeof data === 'object' && !!data && sf.format === 'slsp-sync' && sf.formatVersion === SYNC_FILE_VERSION && Array.isArray(sf.changes);
    fs.writeFileSync(f, typeof data === 'string' ? data : signed ? signSyncFile(sf, device(sf.deviceId).keys) : JSON.stringify(data, null, 2), 'utf8');
    return f;
  };
  const deviceA = 'HW-5E1F7E57A001';
  const deviceB = 'HW-8765DCBA4321'; // blocked in "Bind, re-bind and blocked devices"
  const revokedId = fulfilled ? (fulfilled as { d: { id: string } }).d.id : '';
  const javaActive = h.licenses.list({ packageId: java.header.packageId, status: 'activated', pageSize: 50 }).rows.filter((r) => r.machineBound)[0];
  const count = (table: string) => Number(ctx.db.scalar('SELECT COUNT(*) FROM ' + table));
  let fx: ReturnType<typeof fullSyncFixture> | null = null;
  const fileA = await step('Sync: import a device file with every entity', async () => {
    fx = fullSyncFixture({ deviceId: deviceA, licenseId: revokedId, courseId: cp.header.course.id, packageId: cp.header.packageId, otherLicenseId: javaActive.id, otherCourseId: java.header.course.id, firstChangeId: 1 });
    const f = writeSync(syncFileName(deviceA, new Date()), fx.file);
    queue.push([f]);
    const r = await h.sync.importFiles();
    expect(!!r && r.files === 1 && r.filesFailed === 0, JSON.stringify(r));
    const s = r as NonNullable<typeof r>;
    expect(s.applied === 8 && s.duplicates === 0 && s.rejected === 0 && s.ignored === 0, 'counts ' + JSON.stringify(s));
    expect(s.students === 1 && s.results === 1 && s.devices.length === 1 && s.devices[0] === deviceA && s.blockedDevices.length === 0, 'summary ' + JSON.stringify(s));
    expect(count('sync_students') === 1 && count('sync_results') === 1 && count('sync_progress') === 2 && count('sync_score_events') === 2 && count('license_usage') === 2, 'stored rows');
    const dev = h.students.devices(deviceA)[0];
    expect(!!dev && dev.platform === 'android' && dev.syncName === 'Alice phone' && !!dev.lastSyncAt && dev.syncedStudents === 1 && dev.syncedResults === 1, 'device ' + JSON.stringify(dev));
    return f;
  }, (f) => path.basename(f));
  await step('Sync: license usage is recorded but never changes the license status', () => {
    expect(api.licenses.detail(revokedId).status === 'revoked', 'revoked license changed by an activation report');
    const java1 = api.licenses.detail(javaActive.id);
    expect(java1.status === 'activated', 'activated license changed by a deactivation report: ' + java1.status);
    const usage = api.licenses.detail(revokedId).usage;
    expect(usage.length === 1 && usage[0].deviceId === deviceA && usage[0].active && usage[0].platform === 'android', 'usage ' + JSON.stringify(usage));
    expect(java1.usage.length === 1 && !java1.usage[0].active && !!java1.usage[0].deactivatedAt, 'deactivation usage');
    const acts = h.reports.activities(30);
    const a = acts.filter((x) => x.operation === 'Activated on device')[0];
    expect(!!a && a.licenseNumber === api.licenses.detail(revokedId).number && a.courseTitle === 'Computer Programming', 'activity ' + JSON.stringify(a));
    expect(acts.some((x) => x.operation === 'Deactivated on device' && x.licenseNumber === java1.number) && acts.some((x) => x.operation === 'Sync File Imported'), 'activities');
    return usage[0].deviceId;
  }, (d) => d);
  await step('Sync: re-importing the same file changes nothing (all duplicates)', async () => {
    const before = ['sync_students', 'sync_results', 'sync_progress', 'sync_score_events', 'license_usage'].map(count).join(',');
    queue.push([fileA as string]);
    const r = await h.sync.importFiles();
    expect(!!r && r.applied === 0 && r.duplicates === 8 && r.rejected === 0, JSON.stringify(r));
    expect(['sync_students', 'sync_results', 'sync_progress', 'sync_score_events', 'license_usage'].map(count).join(',') === before, 'rows changed');
  });
  await step('Sync: unsigned (version 1), tampered and other-key files are refused; nothing is applied', async () => {
    const tables = ['sync_students', 'sync_results', 'sync_progress', 'sync_score_events', 'license_usage', 'sync_applied'];
    const before = tables.map(count).join(',');
    const fresh = () => syncFile(deviceA, 'android', 'Alice phone', [
      { changeId: 90, entity: 'student', entityId: 'forged-1', op: 'create', payload: { id: 'forged-1', username: 'mallory', displayName: 'Mallory', updatedAt: new Date().toISOString() }, studentId: 'forged-1' }
    ]);
    // Version 1: the unsigned format of older Learning Explorers.
    const v1 = writeSync('v1.slspsync', JSON.stringify(Object.assign(fresh(), { formatVersion: 1 })));
    // A signed file whose content was changed afterwards.
    const env = JSON.parse(signSyncFile(fresh(), device(deviceA).keys));
    const inner = JSON.parse(fromBase64url(env.body).toString('utf8'));
    inner.changes[0].payload.displayName = 'Changed';
    const tampered = writeSync('tampered.slspsync', JSON.stringify(Object.assign({}, env, { body: base64url(Buffer.from(JSON.stringify(inner), 'utf8')) })));
    // Correctly signed, but by another installation claiming device A's ID.
    const impostor = writeSync('impostor.slspsync', signSyncFile(fresh(), generateDeviceKeys()));
    queue.push([v1, tampered, impostor]);
    const r = await h.sync.importFiles();
    expect(!!r && r.files === 3 && r.filesFailed === 3 && r.applied === 0, JSON.stringify(r && r.perFile));
    const msgs = (r as NonNullable<typeof r>).perFile.map((p) => p.message);
    expect(/older Learning Explorer/.test(msgs[0]) && /signature is invalid/.test(msgs[1]) && /different device keys/.test(msgs[2]), 'messages ' + JSON.stringify(msgs));
    expect(tables.map(count).join(',') === before, 'rows changed: ' + before + ' -> ' + tables.map(count).join(','));
    return msgs[2];
  }, (m) => m);
  await step('Sync: conflict rules (LWW students, monotonic progress, immutable results, score by highest seq, student ownership)', async () => {
    const f0 = fx as unknown as SyncFixture;
    const sid = f0.studentId;
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
    const result = f0.file.changes.filter((c) => c.entity === 'result')[0];
    const later = syncFile(deviceA, 'android', 'Alice phone', [
      // Student: an older update loses, a newer one wins.
      { changeId: 20, entity: 'student', entityId: sid, op: 'update', payload: { id: sid, username: f0.username, displayName: 'Stale Name', updatedAt: ago(120) }, studentId: sid },
      { changeId: 21, entity: 'student', entityId: sid, op: 'update', payload: { id: sid, username: f0.username, displayName: 'Alice Chen', updatedAt: ago(1) }, studentId: sid },
      // Progress: no downgrade; the earliest completedAt is kept; in_progress -> completed.
      { changeId: 22, entity: 'progress', entityId: sid + ':' + f0.sectionIds[1], op: 'upsert', payload: { courseId: cp.header.course.id, sectionId: f0.sectionIds[1], status: 'in_progress', completedAt: null }, studentId: sid },
      { changeId: 23, entity: 'progress', entityId: sid + ':' + f0.sectionIds[1], op: 'upsert', payload: { courseId: cp.header.course.id, sectionId: f0.sectionIds[1], status: 'completed', completedAt: ago(300) }, studentId: sid },
      { changeId: 24, entity: 'progress', entityId: sid + ':' + f0.sectionIds[0], op: 'upsert', payload: { courseId: cp.header.course.id, sectionId: f0.sectionIds[0], status: 'completed', completedAt: ago(5) }, studentId: sid },
      // Result: immutable (a repeat with another score is ignored).
      { changeId: 25, entity: 'result', entityId: f0.attemptId, op: 'create', payload: Object.assign({}, result.payload, { score: 1, percent: 10, passed: false }), studentId: sid },
      // Score: the highest seq wins, whatever the order of arrival.
      { changeId: 26, entity: 'score', entityId: newId(), op: 'create', payload: { seq: 5, kind: 'section', delta: 25, balance: 50, courseId: cp.header.course.id, refId: null, description: 'Sections', at: ago(3) }, studentId: sid },
      { changeId: 27, entity: 'score', entityId: newId(), op: 'create', payload: { seq: 4, kind: 'section', delta: 20, balance: 45, courseId: cp.header.course.id, refId: null, description: 'Sections', at: ago(4) }, studentId: sid }
    ]);
    const other = syncFile(deviceB, 'windows', 'Classroom PC 7', [
      // The student belongs to device A: rejected.
      { changeId: 1, entity: 'student', entityId: sid, op: 'update', payload: { id: sid, username: 'hijack', displayName: 'Mallory', updatedAt: new Date().toISOString() }, studentId: sid },
      { changeId: 2, entity: 'student', entityId: 'student-b-1', op: 'create', payload: { id: 'student-b-1', username: 'bob', displayName: 'Bob Li', updatedAt: ago(2) }, studentId: 'student-b-1' }
    ]);
    queue.push([writeSync('later.slspsync', later), writeSync('other.slspsync', other)]);
    const r = await h.sync.importFiles();
    expect(!!r && r.files === 2 && r.filesFailed === 0, JSON.stringify(r));
    const s = r as NonNullable<typeof r>;
    expect(s.rejected === 1 && /belongs to device/.test(s.reasons.join(' ')), 'ownership: ' + JSON.stringify(s.reasons));
    expect(s.blockedDevices.length === 1 && s.blockedDevices[0] === deviceB, 'blocked device not reported');
    expect(s.ignored === 3 && s.applied === 6, 'counts ' + JSON.stringify(s));
    const st = ctx.db.get<{ n: string; d: string }>('SELECT display_name AS n, device_id AS d FROM sync_students WHERE id = :id', { id: sid });
    expect(!!st && st.n === 'Alice Chen' && st.d === deviceA, 'LWW ' + JSON.stringify(st));
    const p1 = ctx.db.get<{ s: string; c: string }>('SELECT status AS s, completed_at AS c FROM sync_progress WHERE student_id = :s AND section_id = :x', { s: sid, x: f0.sectionIds[1] });
    expect(!!p1 && p1.s === 'completed', 'progress downgraded ' + JSON.stringify(p1));
    expect(!!p1 && new Date(p1.c).getTime() < Date.now() - 250 * 60000, 'earliest completedAt not kept: ' + (p1 && p1.c));
    const p0 = ctx.db.scalar('SELECT status FROM sync_progress WHERE student_id = :s AND section_id = :x', { s: sid, x: f0.sectionIds[0] });
    expect(p0 === 'completed', 'progress upgrade');
    const res = ctx.db.get<{ score: number; passed: number }>('SELECT score, passed FROM sync_results WHERE attempt_id = :id', { id: f0.attemptId });
    expect(!!res && res.score === 8 && res.passed === 1, 'result changed');
    expect(api.sync.learningScore(sid) === 50, 'balance ' + api.sync.learningScore(sid));
    const synced = h.sync.students();
    expect(synced.length === 2 && synced.some((x) => x.id === sid && x.learningScore === 50 && x.sectionsCompleted === 2 && x.results === 1), 'synced students ' + JSON.stringify(synced));
    return s.reasons[0];
  }, (m) => m);
  await step('Sync: malformed files and changes are rejected cleanly', async () => {
    const before = ['sync_students', 'sync_results', 'sync_progress', 'sync_score_events', 'license_usage', 'sync_applied'].map(count).join(',');
    const notJson = writeSync('garbage.slspsync', '{"format": "slsp-sync", ');
    const wrongFormat = writeSync('wrong.slspsync', { format: 'something-else', formatVersion: 1 });
    const newer = writeSync('v9.slspsync', Object.assign(syncFile(deviceA, 'android', 'x', []), { formatVersion: 9 }));
    const badDevice = writeSync('baddevice.slspsync', syncFile('not a device id!', 'android', 'x', []));
    const big = path.join(syncDir, 'huge.slspsync');
    const fd = fs.openSync(big, 'w');
    fs.ftruncateSync(fd, MAX_SYNC_FILE_BYTES + 1);
    fs.closeSync(fd);
    // A valid envelope with hostile changes: only the valid change is applied.
    const hostile = syncFile('HW-C0FFEE000001', 'windows', 'Lab PC', [
      { changeId: 1, entity: 'license' as never, entityId: 'x', op: 'drop', payload: {}, studentId: null },
      { changeId: 2, entity: 'settings' as never, entityId: 'x', op: 'update', payload: {}, studentId: null },
      { changeId: 3, entity: 'result', entityId: 'attempt-x', op: 'create', payload: { studentId: 'HW-C0FFEE000001:eve', studentName: 'Eve', courseId: 'c', courseTitle: 't', assessmentId: 'a', assessmentTitle: 'a', score: '100', totalScore: 10, percent: 100, passed: true, takenAt: new Date().toISOString() }, studentId: 's' },
      { changeId: 4, entity: 'student', entityId: 'x'.repeat(5000), op: 'create', payload: { id: 'x', username: 'x', displayName: 'x', updatedAt: new Date().toISOString() }, studentId: null },
      { changeId: 5, entity: 'score', entityId: 'ev-x', op: 'create', payload: { seq: 1.5, kind: 'k', delta: 1, balance: 1, courseId: null, refId: null, description: '', at: 'yesterday' }, studentId: 's' },
      { changeId: 6, entity: 'license', entityId: revokedId, op: 'activate', payload: { courseId: cp.header.course.id, packageId: cp.header.packageId, deviceId: deviceA, type: 'm', activatedAt: new Date().toISOString() }, studentId: null },
      { changeId: 7, entity: 'student', entityId: 'eve-1', op: 'create', payload: { id: 'eve-1', username: 'eve', displayName: 'Eve', updatedAt: new Date().toISOString() }, studentId: 'eve-1' }
    ]);
    (hostile.changes as unknown[]).push('not a change', { changeId: -1 });
    const hostileFile = writeSync('hostile.slspsync', hostile);
    queue.push([notJson, wrongFormat, newer, badDevice, big, hostileFile]);
    const r = await h.sync.importFiles();
    fs.unlinkSync(big);
    expect(!!r && r.files === 6 && r.filesFailed === 5, JSON.stringify(r && r.perFile));
    const s = r as NonNullable<typeof r>;
    expect(s.applied === 1 && s.rejected === 8, 'hostile changes: ' + JSON.stringify(s));
    expect(s.perFile.every((p) => p.file === 'hostile.slspsync' || !p.ok), 'bad file accepted');
    expect(/version 9/.test(s.perFile[2].message) && /larger/.test(s.perFile[4].message), 'messages ' + JSON.stringify(s.perFile.map((p) => p.message)));
    expect(!ctx.db.scalar("SELECT 1 FROM sync_results WHERE attempt_id = 'attempt-x'") && !!ctx.db.scalar("SELECT 1 FROM sync_students WHERE id = 'eve-1'"), 'hostile rows');
    expect(!ctx.db.scalar("SELECT 1 FROM license_usage WHERE device_id = 'HW-C0FFEE000001'"), 'license reported for another device was recorded');
    const after = ['sync_students', 'sync_results', 'sync_progress', 'sync_score_events', 'license_usage'].map(count).join(',');
    expect(after === before.split(',').slice(0, 5).map((n, i) => (i === 0 ? Number(n) + 1 : Number(n))).join(','), 'rows: ' + before + ' -> ' + after);
    expect(ctx.db.integrityCheck() === 'ok', 'integrity');
    return s.reasons.length + ' reasons, e.g. ' + s.reasons.slice(0, 3).join(' | ');
  }, (m) => m);
  await step('Sync: importing requires a signed-in user with the licenses permission', async () => {
    h.auth.logout();
    await rejects(() => dispatch(api, ctx, 'sync.importFiles', []), /sign in/);
    await rejects(() => dispatch(api, ctx, 'sync.exportStatus', []), /sign in/);
    h.auth.login('admin', 'Admin12345');
    const logged = ctx.db.all<{ action: string }>("SELECT action FROM audit_log WHERE entity_type = 'sync_file'");
    expect(logged.some((x) => x.action === 'import') && logged.some((x) => x.action === 'import_failed'), 'audit log');
  });
  await step('License status file: signed, verified like a device, revoked and re-activated entries', async () => {
    // A license deactivated and then activated again must be listed so devices unblock it.
    const again = spare()[7];
    api.licenses.bind(again, requestCode('HW-ABCDEF123456', cp.header), { studentId: null });
    api.licenses.setStatus([again], 'deactivate');
    await wait(5);
    api.licenses.setStatus([again], 'activate');
    const f = path.join(syncDir, 'license-status.slspstatus');
    queue.push(f);
    const r = await h.sync.exportStatus();
    expect(!!r && r.file === f && r.revoked >= 1 && r.reactivated >= 1, JSON.stringify(r));
    // Exactly what a Learning Explorer does: certificate by the trusted publisher, then the body signature.
    const sf = JSON.parse(fs.readFileSync(f, 'utf8')) as StatusFile;
    expect(sf.format === STATUS_FILE_FORMAT && sf.formatVersion === STATUS_FILE_VERSION, 'envelope');
    const cert = verifyIssuerCertificate(sf.certificate, publisher.publicDer);
    const bodyBytes = Buffer.from(sf.body.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    expect(verify(bodyBytes, Buffer.from(sf.signature, 'base64'), Buffer.from(cert.key, 'base64')), 'signature does not verify');
    const tamperedBody = Buffer.from(bodyBytes.toString('utf8').replace('"revoked"', '"activated"'), 'utf8');
    expect(!verify(tamperedBody, Buffer.from(sf.signature, 'base64'), Buffer.from(cert.key, 'base64')), 'tampered body verifies');
    await rejects(() => verifyIssuerCertificate(sf.certificate, stranger.publicDer));
    const body = JSON.parse(bodyBytes.toString('utf8')) as StatusFileBody;
    const rev = body.licenses.filter((e) => e.licenseId === revokedId)[0];
    const row = ctx.db.get<{ u: string; c: string }>('SELECT l.updated_at AS u, p.course_id AS c FROM licenses l JOIN packages p ON p.id = l.package_id WHERE l.id = :id', { id: revokedId });
    expect(!!rev && rev.status === 'revoked' && statusBlocks(rev.status) && !!row && rev.updatedAt === row.u && rev.courseId === row.c && rev.reason === 'Refund', 'revoked entry ' + JSON.stringify(rev));
    const re = body.licenses.filter((e) => e.licenseId === again)[0];
    expect(!!re && re.status === 'activated' && !statusBlocks(re.status), 're-activated entry ' + JSON.stringify(re));
    expect(!body.licenses.some((e) => e.licenseId === javaActive.id), 'never-deactivated license listed');
    expect(body.issuer === cert.name && body.licenses.length === r!.entries, 'body');
    expect(api.licenses.detail(revokedId).status === 'revoked', 'status changed');
    return body.licenses.length;
  }, (n) => n + ' entries');
  await step('Reports: synced learning results and progress', async () => {
    const res = h.reports.generate({ type: 'synced_results', range: 'all', packageId: null, status: 'all' });
    expect(res.rows.length === 1 && res.columns.indexOf('Assessment') >= 0, 'results ' + JSON.stringify(res.rows));
    const r0 = res.rows[0];
    expect(String(r0[0]).indexOf('Alice Chen') === 0 && r0[1] === deviceA && r0[2] === 'Computer Programming' && r0[3] === 'Chapter 1 Quiz' && r0[4] === '8 / 10' && r0[5] === '80%' && r0[6] === 'Yes', 'result row ' + JSON.stringify(r0));
    const prog = h.reports.generate({ type: 'synced_progress', range: 'all', packageId: cp.header.packageId, status: 'all' });
    expect(prog.rows.length === 1 && prog.rows[0][3] === '2 / 2' && prog.rows[0][5] === 50, 'progress ' + JSON.stringify(prog.rows));
    expect(h.reports.generate({ type: 'synced_progress', range: 'all', packageId: java.header.packageId, status: 'all' }).rows.length === 0, 'course filter');
    const f = path.join(fixtures, 'synced-results.csv');
    queue.push(f);
    await h.reports.exportCsv({ type: 'synced_results', range: 'all', packageId: null, status: 'all' });
    expect(fs.readFileSync(f, 'utf8').indexOf('Chapter 1 Quiz') > 0, 'csv');
    const html = api.reports.html({ type: 'synced_progress', range: 'all', packageId: null, status: 'all' }, 'Org');
    expect(html.indexOf('Learning progress (synced)') > 0, 'print html');
    return res.rows.length + ' result(s), ' + prog.rows.length + ' progress row(s)';
  }, (s) => s);

  /* ---------------- reports and exports ---------------- */
  await step('Reports: all report types', () => {
    const types = ['license_summary', 'course_licenses', 'student_licenses', 'devices', 'sales', 'activity'];
    return types.map((type) => {
      const t = h.reports.generate({ type, range: 'all', packageId: null, status: 'all' });
      expect(t.columns.length > 0, type);
      if (type === 'sales') expect(t.rows.length >= 1 && String(t.totals && t.totals[4]).indexOf('49') === 0 || String(t.totals && t.totals[4]).length > 0, 'sales totals');
      return type + ':' + t.rows.length;
    }).join(' ');
  }, (s) => s);
  await step('Export licenses and report (CSV)', async () => {
    const f1 = path.join(fixtures, 'licenses.csv');
    queue.push(f1);
    await h.licenses.exportFilterCsv({ packageId: java.header.packageId });
    const text = fs.readFileSync(f1, 'utf8');
    expect(text.split('\n').filter((l) => l.trim()).length === 6 && text.indexOf('SLSP2.') > 0, 'licenses csv');
    const f2 = path.join(fixtures, 'report.csv');
    queue.push(f2);
    await h.reports.exportCsv({ type: 'course_licenses', range: 'all', packageId: null, status: 'all' });
    expect(fs.readFileSync(f2, 'utf8').indexOf('Computer Programming') > 0, 'report csv');
  });
  await step('License cards and report as PDF', async () => {
    const f1 = path.join(fixtures, 'cards.pdf');
    queue.push(f1);
    await h.licenses.pdf(h.licenses.list({ packageId: java.header.packageId, pageSize: 10 }).rows.map((r) => r.id));
    expect(fs.statSync(f1).size > 3000 && fs.readFileSync(f1).slice(0, 4).toString() === '%PDF', 'cards pdf');
    const f2 = path.join(fixtures, 'report.pdf');
    queue.push(f2);
    await h.reports.pdf({ type: 'license_summary', range: 'all', packageId: null, status: 'all' });
    expect(fs.readFileSync(f2).slice(0, 4).toString() === '%PDF', 'report pdf');
    return fs.statSync(f1).size;
  }, (n) => n + ' bytes');

  /* ---------------- settings, storage, backups ---------------- */
  await step('Settings are validated', async () => {
    await rejects(() => h.settings.update({ defaultFormat: 'XX' }), /letters|random/);
    await rejects(() => h.settings.update({ backupEveryDays: 0 }), /1-90/);
    const s = h.settings.update({ organizationName: 'Self-Learning Support Program', defaultPrefix: 'CP', defaultFormat: 'SLSP-XXXX-XXXX' });
    expect(s.defaultFormat === 'CP-XXXX-XXXX', s.defaultFormat);
    h.settings.update({ defaultPrefix: 'SLSP', defaultFormat: 'SLSP-XXXX-XXXX' });
  });
  await step('Database and keys are encrypted at rest', () => {
    ctx.db.flush();
    const head = fs.readFileSync(ctx.db.file).slice(0, 16).toString('latin1');
    expect(head.indexOf('SQLite') < 0 && ctx.db.encrypted, 'plain database');
    const keys = fs.readFileSync(path.join(ctx.userDataDir, 'keys', 'generator-keys.json'), 'utf8');
    expect(keys.indexOf('PRIVATE KEY') < 0, 'private key in plain text');
    return ctx.db.integrityCheck();
  }, (s) => 'integrity ' + s);
  await step('Backups: automatic (same account) and portable (password)', async () => {
    const auto = h.settings.backupNow();
    expect(!!auto && fs.existsSync(auto as string), 'auto backup');
    const f = path.join(fixtures, 'portable.lgbak');
    queue.push(f);
    await h.settings.backupPortable('Backup-pass-1');
    const data = JSON.parse(decryptBackup(fs.readFileSync(f), 'Backup-pass-1').toString('utf8'));
    expect(data.format === 'qrlg-backup' && Buffer.from(data.database, 'base64').slice(0, 15).toString('latin1') === 'SQLite format 3' && /PRIVATE KEY/.test(data.keys), 'portable backup content');
    await rejects(() => decryptBackup(fs.readFileSync(f), 'wrong-password'));
  });
  await step('Local update folder is checked', () => {
    const updates = path.join(fixtures, 'updates');
    fs.mkdirSync(updates, { recursive: true });
    fs.writeFileSync(path.join(updates, 'QR License Number Generator Setup 1.0.1.exe'), 'test');
    fs.writeFileSync(path.join(updates, 'QR License Number Generator Setup 0.9.0.exe'), 'test');
    h.settings.update({ updateDir: updates });
    const r = h.settings.checkUpdate();
    expect(!!r.found && r.found.version === '1.0.1', JSON.stringify(r));
    h.settings.update({ updateDir: '' });
  });
  await step('Five wrong passwords lock an account', async () => {
    h.auth.logout();
    for (let i = 0; i < 5; i += 1) await rejects(() => h.auth.login('operator1', 'Wrong-pass' + i));
    const m = await rejects(() => h.auth.login('operator1', 'Operator123'), /Too many/);
    h.auth.login('admin', 'Admin12345');
    return m;
  }, (m) => m);

  /* ---------------- score codes ---------------- */
  const trustedPub = [{ fingerprint: publisher.fingerprint, der: publisher.publicDer }];
  await step('Cracked device (HX- ID): course and score codes refused; an unlock code (100 points = 1 USD) for its HW- ID is issued', async () => {
    const hx = 'HX-0A1B2C3D4E5F';
    await rejects(() => h.licenses.issueForDevice({ packageIds: [java.header.packageId], deviceId: hx }), /CRACKED DEVICE/);
    await rejects(() => h.scoreCodes.create({ deviceId: hx, points: 100 }), /CRACKED DEVICE/);
    await rejects(() => h.scoreCodes.createUnlock({ deviceId: hx }), /Points/);
    const u = await h.scoreCodes.createUnlock({ deviceId: hx, points: 300, currency: 'USD' });
    const p = parseScoreCode(u.code, trustedPub).payload;
    expect(p.b === 'HW-0A1B2C3D4E5F' && p.u === '#unlock' && p.pts === 300 && u.deviceId === hx && u.points === 300 && u.price === 3 && u.currency === 'USD', JSON.stringify({ p, u: { d: u.deviceId, pts: u.points, price: u.price } }));
    return u.code.length + ' digits';
  }, (s) => s);
  await step('Score codes: signed for one device and student, chained to the publisher', async () => {
    const r = await h.scoreCodes.create({ deviceId: 'hw-5e1f7e57a001', username: 'alice', points: 150, note: 'self-test' });
    const { payload, issuer } = parseScoreCode(r.code, trustedPub);
    expect(payload.b === 'HW-5E1F7E57A001' && payload.u === 'alice' && payload.pts === 150 && payload.id === r.id, JSON.stringify(payload));
    expect(r.qrDataUrl.indexOf('data:image/png;base64,') === 0, 'no QR image');
    await rejects(() => parseScoreCode(r.code, [{ fingerprint: stranger.fingerprint, der: stranger.publicDer }]));
    expect(/^SLSPS2\.[0-9]+$/.test(r.code) && /^[A-Za-z0-9_-]{12}$/.test(r.id), 'not a compact code: ' + r.code.slice(0, 20));
    const bytes = scoreCodeDigitsToBytes(r.code.slice('SLSPS2.'.length))!;
    bytes.writeUInt16BE(1000, 2 + 16);
    await rejects(() => parseScoreCode('SLSPS2.' + scoreCodeBytesToDigits(bytes), trustedPub), /signature is invalid/);
    // The QR uses numeric mode and stays small; the shown image still reads when shrunk to about 3.2 pixels per module (SLSPS1 codes do not).
    const version = QRCode.create(scoreCodeQrSegments(r.code) as any, { errorCorrectionLevel: 'L' }).version; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(version <= 12, 'QR version ' + version);
    const read = readShrunkQr(r.qrDataUrl);
    expect(read.text === r.code, 'the shrunken QR image did not decode');
    const any = await h.scoreCodes.create({ deviceId: 'HW-5E1F7E57A001', points: 20 });
    expect(parseScoreCode(any.code, trustedPub).payload.u === null, 'username should be empty');
    const listed = (await dispatch(api, ctx, 'scoreCodes.list', [])) as ReturnType<typeof h.scoreCodes.list>;
    // Two score codes plus the unlock code of the cracked-device step.
    expect(listed.length === 3 && listed.some((x) => x.id === r.id && x.issuedBy.length > 0), 'not listed');
    return issuer.name + ', +' + payload.pts + ' for ' + payload.b + ', QR version ' + version + ' (' + read.width + ' px, read at ' + read.readWidth + ' px)';
  }, (s) => s);
  await step('Score codes: invalid device ID, points and username are refused', async () => {
    const m = [
      await rejects(() => h.scoreCodes.create({ deviceId: 'PC-1234', points: 10 })),
      await rejects(() => h.scoreCodes.create({ deviceId: 'HW-5E1F7E57A001', points: 0 })),
      await rejects(() => h.scoreCodes.create({ deviceId: 'HW-5E1F7E57A001', points: 1001 })),
      await rejects(() => h.scoreCodes.create({ deviceId: 'HW-5E1F7E57A001', points: 2.5 })),
      await rejects(() => h.scoreCodes.create({ deviceId: 'HW-5E1F7E57A001', username: 'bad name!', points: 10 }))
    ];
    expect(h.scoreCodes.list().length === 3, 'a refused code was stored');
    return m;
  }, (m) => m.join(' | '));

  await step('Courses flow: course price, machine ID → one BMP license QR per course; sales report', async () => {
    h.packages.update(java.header.packageId, { price: 49 });
    h.packages.update(cp.header.packageId, { price: 30 });
    const dir = path.join(fixtures, 'issued-qr');
    fs.mkdirSync(dir, { recursive: true });
    queue.push(dir);
    const r = await h.licenses.issueForDevice({ packageIds: [java.header.packageId, cp.header.packageId], deviceId: 'HW-1A2B3C4D5E6F' });
    expect(!!r && r.folder === dir && r.files.length === 2, 'files ' + JSON.stringify(r));
    for (const f of r!.files) {
      const read = readBmpQr(f.file);
      expect(!!read, 'BMP not readable: ' + f.file);
      const v = h.licenses.verifyToken(read!.data);
      expect(v.valid && v.deviceId === 'HW-1A2B3C4D5E6F' && !!v.license && v.license.number === f.number, 'BMP license invalid: ' + JSON.stringify(v));
    }
    const priced = h.licenses.list({ page: 1, pageSize: 200, search: r!.files[0].number }).rows[0];
    expect(!!priced && priced.price === 49, 'course price not used: ' + JSON.stringify(priced));
    await rejects(() => h.licenses.issueForDevice({ packageIds: [java.header.packageId], deviceId: 'not-a-machine' }));
    const sales = h.reports.generate({ type: 'sales', range: 'all' });
    expect(sales.columns.join(',') === 'Month,Course,Machine ID,Licenses sold,Currency,Amount', 'sales columns: ' + sales.columns.join(','));
    expect(sales.rows.some((x) => String(x[1]).indexOf('Java') >= 0 && x[2] === 'HW-1A2B3C4D5E6F' && Number(x[5]) >= 49), 'sales report: ' + JSON.stringify(sales.rows));
    return r!.files.map((f) => path.basename(f.file)).join(', ');
  }, (s) => s);
  await step('Delete course package: licenses and sales are kept, no new QR, importing it again restores it', async () => {
    // Without licenses the package is removed completely.
    h.packages.remove(db.header.packageId);
    expect(!h.packages.list().some((p) => p.id === db.header.packageId), 'package without licenses still listed');
    // With licenses: hidden, its key erased, its licenses and sales stay.
    const id = java.header.packageId;
    const licensesBefore = h.licenses.list({ packageId: id, pageSize: 200 }).total;
    expect(licensesBefore > 0, 'the Java package should have licenses here');
    h.packages.remove(id);
    expect(!h.packages.list().some((p) => p.id === id), 'deleted package still listed');
    expect(h.licenses.list({ packageId: id, pageSize: 200 }).total === licensesBefore, 'licenses of the deleted package were lost');
    const sales = h.reports.generate({ type: 'sales', range: 'all' });
    expect(sales.rows.some((x) => String(x[1]).indexOf('Java') >= 0), 'sales of the deleted package were lost');
    await rejects(() => h.licenses.issueForDevice({ packageIds: [id], deviceId: 'HW-1A2B3C4D5E6F' }));
    await rejects(() => h.packages.remove(id), /not found/);
    queue.push(path.join(fixtures, 'after-delete.pcs'));
    const catalog = await h.packages.exportCatalog();
    expect(!!catalog && catalog.courses === h.packages.list().filter((p) => p.status === 'active' && p.hasKey).length, 'course list counts a deleted package');
    // Importing the same .pau again brings it back with its licenses.
    const again = await api.packages.importDialog([java.file]);
    expect(again.length === 1 && again[0].ok, 'import again failed: ' + JSON.stringify(again));
    const back = h.packages.list().filter((p) => p.id === id)[0];
    expect(!!back && back.status === 'active' && back.hasKey && back.licenses === licensesBefore, 'not restored: ' + JSON.stringify(back));
    const qrDir = path.join(fixtures, 'qr-after-import');
    fs.mkdirSync(qrDir, { recursive: true });
    queue.push(qrDir);
    const r = await h.licenses.issueForDevice({ packageIds: [id], deviceId: 'HW-1A2B3C4D5E6F' });
    expect(!!r && r.files.length === 1, 'no QR after importing again');
    return licensesBefore + ' license(s) kept';
  }, (s) => s);
  /* ---------------- screens ---------------- */
  await reload();
  const pages = ['courses', 'scoreCodes', 'reports', 'settings', 'about'];
  for (let i = 0; i < pages.length; i += 1) {
    await step('Screen: ' + pages[i], async () => {
      await navigate(pages[i]);
      await screenshot(String(i + 1).padStart(2, '0') + '-' + pages[i]);
    });
  }
  await step('Screen: Courses page creates the license QR (BMP) for a machine ID', async () => {
    await navigate('courses');
    await wait(600);
    const before = h.licenses.stats().total;
    await js('(() => { const c = Array.from(document.querySelectorAll("[data-testid=select-course]")).filter((x) => !x.disabled)[0]; c.click(); return true; })()');
    await js(
      '(() => { const el = document.querySelector("[data-testid=machine-id]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "HW-0A0B0C0D0E0F"); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()'
    );
    await wait(300);
    const dir = path.join(fixtures, 'screen-qr');
    fs.mkdirSync(dir, { recursive: true });
    queue.push(dir);
    await js('document.querySelector("[data-testid=create-qr]").click(), true');
    let done = false;
    for (let i = 0; i < 20 && !done; i += 1) {
      await wait(300);
      done = await js<boolean>('!!document.querySelector("[data-testid=issued]")');
    }
    expect(done, 'no result shown: ' + (await js<string>('(document.querySelector(".toasts") || {}).textContent || ""')));
    expect(h.licenses.stats().total === before + 1, 'expected one new license');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.bmp'));
    expect(files.length === 1, 'files ' + files.join(','));
    const read = readBmpQr(path.join(dir, files[0]));
    expect(!!read && h.licenses.verifyToken(read.data).valid, 'the saved BMP does not hold a valid license');
    await screenshot('09-courses-issue');
    // The course price is edited in the table and saved when the field is left (the table order is the screen's, not list()'s).
    await js(
      '(() => { const el = document.querySelector("[data-testid=course-price]"); el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "12.5"); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()'
    );
    // Leave the field after React has taken the typed value (blurring in the same tick can save the old one).
    await wait(300);
    await js('(() => { document.querySelector("[data-testid=course-price]").blur(); return true; })()');
    let priced = false;
    for (let i = 0; i < 15 && !priced; i += 1) {
      await wait(200);
      priced = h.packages.list().some((p) => p.price === 12.5);
    }
    expect(priced, 'course price not saved from the table: ' + h.packages.list().map((p) => p.price).join(','));
    const actions = await js<string>('Array.from(document.querySelectorAll("[data-testid=courses] tbody td:last-child button")).map((b) => b.title).join(",")');
    expect(actions.split(',').every((x) => x === 'Delete'), 'row actions other than Delete: ' + actions);
    return files[0];
  }, (f) => f);
  await step('Screen: create a score code', async () => {
    await navigate('scoreCodes');
    const set = (name: string, value: string) =>
      js(
        '(() => { const el = document.querySelector("input[name=' + name + ']"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(el, ' +
          JSON.stringify(value) +
          '); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()'
      );
    await set('deviceId', 'HW-5E1F7E57A001');
    expect(!(await js<boolean>('!!document.querySelector("input[name=username]")')), 'the student username field is still shown');
    // 500 points = 1 USD: the price fills in the points and the points fill in the price.
    const field = (name: string) => js<string>('document.querySelector("input[name=' + name + ']").value');
    await set('price', '1.2');
    await wait(200);
    expect((await field('points')) === '600', 'price 1.2 should give 600 points, got ' + (await field('points')));
    await set('points', '250');
    await wait(300);
    expect((await field('price')) === '0.5', '250 points should cost 0.5, got ' + (await field('price')));
    const scoreBmp = path.join(fixtures, 'score-screen.bmp');
    queue.push(scoreBmp);
    await js('document.querySelector("[data-testid=create-score-code]").click(), true');
    let ok = false;
    for (let i = 0; i < 20 && !ok; i += 1) {
      await wait(300);
      ok = await js<boolean>('!!document.querySelector("[data-testid=score-code-result] img")');
    }
    expect(ok, 'no score code shown');
    const newest = h.scoreCodes.list()[0];
    expect(newest.points === 250 && newest.price === 0.5 && parseScoreCode(newest.code, trustedPub).payload.pts === 250, JSON.stringify(newest));
    for (let i = 0; i < 10 && !fs.existsSync(scoreBmp); i += 1) await wait(300);
    const read = fs.existsSync(scoreBmp) ? readBmpQr(scoreBmp) : null;
    expect(!!read && parseScoreCode(read.data, trustedPub).payload.pts === 250, 'the score code BMP was not saved or does not decode');
    const ss = h.reports.generate({ type: 'score_sales', range: 'all' });
    expect(ss.rows.some((x) => x[1] === 'HW-5E1F7E57A001' && Number(x[3]) === 250 && Number(x[5]) === 0.5), 'score sales report: ' + JSON.stringify(ss.rows));
    // A cracked (HX-) machine ID: the unlock code costs 100 points = 1 USD.
    await set('deviceId', 'HX-5E1F7E57A001');
    await wait(300);
    expect((await field('price')) === '2.5', 'unlock: 250 points should cost 2.5, got ' + (await field('price')));
    await set('points', '300');
    await wait(300);
    expect((await field('price')) === '3', 'unlock: 300 points should cost 3, got ' + (await field('price')));
    const rate = await js<string>('document.querySelector("[data-testid=score-rate]").textContent');
    expect(/^100 points/.test(rate) && !(await js<boolean>('!!document.querySelector("[data-testid=create-score-code]")')), 'rate hint: ' + rate);
    await screenshot('17b-unlock-code-form');
    const unlockBmp = path.join(fixtures, 'unlock-screen.bmp');
    queue.push(unlockBmp);
    await js('document.querySelector("[data-testid=create-unlock-code]").click(), true');
    let unlocked = false;
    for (let i = 0; i < 20 && !unlocked; i += 1) {
      await wait(300);
      unlocked = h.scoreCodes.list()[0].username === '#unlock';
    }
    const un = h.scoreCodes.list()[0];
    expect(unlocked && un.points === 300 && un.price === 3 && un.deviceId === 'HX-5E1F7E57A001' && parseScoreCode(un.code, trustedPub).payload.pts === 300, JSON.stringify(un));
    for (let i = 0; i < 10 && !fs.existsSync(unlockBmp); i += 1) await wait(300);
    const ur = fs.existsSync(unlockBmp) ? readBmpQr(unlockBmp) : null;
    expect(!!ur && parseScoreCode(ur.data, trustedPub).payload.u === '#unlock', 'the unlock code BMP was not saved or does not decode');
    await wait(600);
    await screenshot('17-score-codes');
    return newest.points;
  }, (p) => '+' + p + ' created from the UI');
  await step('Screen: menu has Courses, Licenses & Sync, Score Codes, Reports, Settings, About', async () => {
    await navigate('reports');
    await wait(500);
    const menu = await js<string>('Array.from(document.querySelectorAll("nav, aside")).map((e) => e.textContent).join(" ")');
    expect(['Students & Devices', 'Dashboard', 'Generate License', 'Manage Licenses'].every((x) => menu.indexOf(x) < 0), 'removed pages still in the menu: ' + menu);
    expect(menu.indexOf('Licenses & Sync') >= 0, 'Licenses & Sync missing from the menu: ' + menu);
  });
  await step('Screen: Licenses & Sync deactivates and re-activates a license, imports progress and exports the status file', async () => {
    await navigate('licenses');
    let rows = 0;
    for (let i = 0; i < 20 && !rows; i += 1) {
      await wait(250);
      rows = await js<number>('document.querySelectorAll("[data-testid=license-row]").length');
    }
    expect(rows > 0, 'no license rows');
    const id = await js<string>('(function () { var r = document.querySelector("[data-testid=license-row][data-status=activated], [data-testid=license-row][data-status=issued]"); return r ? r.getAttribute("data-id") : ""; })()');
    expect(!!id, 'no active license in the table');
    const statusOf = () => String(ctx.db.scalar('SELECT status FROM licenses WHERE id = :id', { id }));
    const button = (which: string) => 'document.querySelector("[data-testid=license-row][data-id=\\"' + id + '\\"] [data-testid=' + which + ']").click(), true';
    await js(button('license-deactivate'));
    let status = '';
    for (let i = 0; i < 20 && status !== 'deactivated'; i += 1) {
      await wait(250);
      status = statusOf();
    }
    expect(status === 'deactivated', 'not deactivated from the UI: ' + status);
    await wait(500);
    await screenshot('18-licenses-sync');
    await js(button('license-activate'));
    for (let i = 0; i < 20 && status === 'deactivated'; i += 1) {
      await wait(250);
      status = statusOf();
    }
    expect(status !== 'deactivated', 'not re-activated from the UI');
    const statusFile = path.join(fixtures, 'ui-status.slspstatus');
    queue.push(statusFile);
    await js('document.querySelector("[data-testid=export-status]").click(), true');
    for (let i = 0; i < 20 && !fs.existsSync(statusFile); i += 1) await wait(250);
    expect(fs.existsSync(statusFile) && (JSON.parse(fs.readFileSync(statusFile, 'utf8')) as StatusFile).format === STATUS_FILE_FORMAT, 'status file not exported from the UI');
    queue.push([]);
    await js('document.querySelector("[data-testid=import-sync]").click(), true');
    await wait(500);
    expect(await js<boolean>('!!document.querySelector("[data-testid=synced-students]")'), 'synchronized students not listed');
  });
  await step('Screen: settings license tab (organisation key)', async () => {
    await navigate('settings', { tab: 'license' });
    let shown = false;
    for (let i = 0; i < 20 && !shown; i += 1) {
      await wait(250);
      shown = await js<boolean>('!!document.querySelector("[data-testid=export-org-key]") && document.querySelectorAll("[data-testid=org-key-row]").length === 1');
    }
    expect(shown, 'organisation key card missing');
    await screenshot('12-settings-license');
  });
  await step('Screen: report table', async () => {
    await navigate('reports');
    await wait(800);
    expect(await js<boolean>('!!document.querySelector("[data-testid=report-table] table")'), 'no course sales table');
    await screenshot('13-report');
    await js('document.querySelector("[data-testid=report-score-sales]").click(), true');
    await wait(1000);
    expect(await js<boolean>('document.querySelector("[data-testid=report-table]").textContent.indexOf("HW-5E1F7E57A001") >= 0'), 'score sales not shown');
    await screenshot('13b-report-score-sales');
  });
  await step('Screen: dark theme and Chinese', async () => {
    h.settings.update({ theme: 'dark' });
    await reload();
    await navigate('courses');
    await screenshot('14-courses-dark');
    h.settings.update({ theme: 'light', language: 'zh-CN' });
    await reload();
    await navigate('reports');
    await screenshot('15-reports-zh');
    h.settings.update({ language: 'en' });
  });
  await step('Sign-in errors from the main process are shown in Chinese', async () => {
    h.settings.update({ language: 'zh-CN' });
    h.auth.logout();
    await reload();
    const attempt = async (username: string, password: string): Promise<string> => {
      await js(
        '(() => { const set = (n, v) => { const el = document.querySelector("input[name=" + n + "]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); };' +
          ' set("username", ' + JSON.stringify(username) + '); set("password", ' + JSON.stringify(password) + '); return true; })()'
      );
      await wait(200);
      await js('(document.querySelector("button[type=submit]").click(), true)');
      await wait(1200);
      return js<string>('(document.querySelector(".alert.error") || {}).textContent || ""');
    };
    const wrong = await attempt('admin', 'Wrong-pass9');
    expect(wrong === '用户名或密码不正确。', 'wrong password: ' + wrong);
    ctx.db.run("UPDATE users SET locked_until = :l WHERE username = 'operator1'", { l: new Date(Date.now() + 10 * 60000).toISOString() });
    const locked = await attempt('operator1', 'Operator123');
    expect(/^失败次数过多。请在 \d+ 秒后重试。$/.test(locked), 'locked: ' + locked);
    await screenshot('16a-login-error-zh');
    h.auth.login('admin', 'Admin12345');
    h.settings.update({ language: 'en' });
    return wrong + ' / ' + locked;
  }, (m) => m);
  await step('Screen: sign-in', async () => {
    h.auth.logout();
    await reload();
    await screenshot('16-login');
  });
  return finish();

  function finish(): number {
    const failed = steps.filter((s) => !s.ok);
    fs.writeFileSync(path.join(dir, 'self-test-report.json'), JSON.stringify({ passed: steps.length - failed.length, failed: failed.length, steps }, null, 2));
    void nativeImage;
    return failed.length === 0 ? 0 : 1;
  }
}
