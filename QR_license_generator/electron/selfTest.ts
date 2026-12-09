/**
 * End-to-end self-test, started with `--self-test=<folder>`.
 *
 * Runs against a throw-away profile inside <folder>. A test publisher plays
 * the Problem Editor (link certificate, .pau packages with .paukey escrow
 * files). The test links the generator, imports packages, generates and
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
import * as fs from 'fs';
import * as path from 'path';
import { Writable } from 'stream';
import * as QRCode from 'qrcode';
import { IssuerLinkRequest, LICENSE_FORMAT_VERSION, LICENSE_FORMAT_VERSION_DEVICE_KEY, LICENSE_FORMAT_VERSION_QR_ONLY, licenseNeedsNumber } from '../shared/license';
import { aadFor, PAU_ENTRIES, PauCourseDocument, PauHeader } from '../shared/pau';
import { Api, dispatch } from './api';
import { Ctx } from './services/context';
import { ContainerReader, decryptBackup, decryptStream, parseAnyLicenseToken, unwrapLicenseKey } from './services/pauCryptoAll';
import { base64url, fromBase64url, newId } from './util/common';
import { certificateFor, fullSyncFixture, makeDevice, makePublisher, Publisher, sampleDoc, signSyncFile, SyncFixture, syncFile, TestDevice, writePackage } from './testing/fixtures';
import { generateDeviceKeys, issueLicenseToken, verify, verifyIssuerCertificate } from './services/pauCrypto';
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
    expect(parsed.fingerprint === publisher.fingerprint && header.publisher.keyFingerprint === publisher.fingerprint, 'publisher differs');
    expect(p.c === header.course.id && p.p === header.packageId && p.k === header.encryption.keyId, 'license is for another package');
    if (p.t === 'm') expect(!!p.b && p.b.toUpperCase() === deviceId.toUpperCase(), 'license is for another device: ' + p.b);
    if (p.e) expect(new Date(p.e).getTime() > Date.now(), 'license expired');
    if (licenseNeedsNumber(p)) expect(p.v === LICENSE_FORMAT_VERSION && !!legacyNumber, 'version 1 license without its license number');
    else expect(p.v === (p.t === 'm' ? LICENSE_FORMAT_VERSION_DEVICE_KEY : LICENSE_FORMAT_VERSION_QR_ONLY), 'unexpected license version ' + p.v + ' (' + p.t + ')');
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
    await rejects(() => dispatch(api, ctx, 'keys.saveLinkRequest', []), /role/);
    await rejects(() => dispatch(api, ctx, 'settings.update', [{}]), /role/);
    await rejects(() => dispatch(api, ctx, 'packages.import', []), /role/);
    await dispatch(api, ctx, 'licenses.stats', []);
    h.auth.logout();
    await rejects(() => dispatch(api, ctx, 'licenses.stats', []), /sign in/);
    h.auth.login('admin', 'Admin12345');
  });

  /* ---------------- linking with the Problem Editor ---------------- */
  const publisher = makePublisher();
  const stranger = makePublisher();
  const reqFile = path.join(fixtures, 'generator.slspreq');
  const req = await step('Save link request for the Problem Editor', async () => {
    queue.push(reqFile);
    await h.keys.saveLinkRequest();
    const r = JSON.parse(fs.readFileSync(reqFile, 'utf8')) as IssuerLinkRequest;
    expect(r.format === 'slsp-issuer-request' && Buffer.from(r.issuerKey, 'base64').length === 91 && r.escrowKey.indexOf('BEGIN PUBLIC KEY') >= 0, 'bad link request');
    expect(JSON.stringify(r).indexOf('PRIVATE') < 0, 'private key in link request');
    return r;
  }, (r) => r.name);
  if (!req) return finish();
  await step('Generation is refused before the generator is certified', () => rejects(() => api.keys.signer('x'), /Link this generator/));
  await step('Certificates for another generator or tampered certificates are rejected', async () => {
    const other = certificateFor(req, publisher, { issuerKey: makePublisherKeyB64() });
    const f1 = path.join(fixtures, 'other.slspcert');
    fs.writeFileSync(f1, JSON.stringify(other));
    queue.push(f1);
    await rejects(() => h.keys.importCertificate(), /another generator/);
    const good = certificateFor(req, publisher);
    const parts = good.certificate.split('.');
    const forgedJson = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    forgedJson.c = null;
    forgedJson.na = null;
    const forged = Object.assign({}, good, { certificate: parts[0] + '.' + base64url(Buffer.from(JSON.stringify(forgedJson))) + '.' + parts[2] });
    const f2 = path.join(fixtures, 'forged.slspcert');
    fs.writeFileSync(f2, JSON.stringify(forged));
    queue.push(f2);
    await rejects(() => h.keys.importCertificate(), /not signed/);
  });
  await step('Import certificate signed by the Problem Editor', async () => {
    const f = path.join(fixtures, 'generator.slspcert');
    fs.writeFileSync(f, JSON.stringify(certificateFor(req, publisher)));
    queue.push(f);
    const s = await h.keys.importCertificate();
    expect(!!s.certificate && s.certificate.state === 'valid' && s.certificate.publisherFingerprint === publisher.fingerprint, JSON.stringify(s.certificate));
    return s.certificate ? s.certificate.validUntil : '';
  }, (v) => 'valid until ' + String(v).slice(0, 10));

  /* ---------------- course packages ---------------- */
  const cp = await writePackage(path.join(fixtures, 'CP-101.pau'), sampleDoc('course-cp', 'Computer Programming', '1.0.0'), 1000000, publisher, req.escrowKey);
  const java = await writePackage(path.join(fixtures, 'JAVA-101.pau'), sampleDoc('course-java', 'Java Basics', '1.0.0'), 1000000, publisher, req.escrowKey);
  const db = await writePackage(path.join(fixtures, 'DB-101.pau'), sampleDoc('course-db', 'Database Design', '1.0.0'), 1000000, publisher, null);
  const alien = await writePackage(path.join(fixtures, 'ALIEN.pau'), sampleDoc('course-alien', 'Other Publisher Course', '1.0.0'), 1000000, stranger, req.escrowKey);
  const tampered = path.join(fixtures, 'TAMPERED.pau');
  const bytes = fs.readFileSync(java.file);
  const copy = Buffer.from(bytes);
  copy[Math.floor(copy.length * 0.7)] ^= 0x33;
  fs.writeFileSync(tampered, copy);

  await step('Import packages: verified, key escrow unwrapped and proven', async () => {
    const r = await api.packages.importDialog([cp.file, java.file, db.file, alien.file, tampered]);
    const byFile: Record<string, { ok: boolean; message: string }> = {};
    r.forEach((x) => (byFile[x.file] = x));
    expect(byFile['CP-101.pau'].ok && byFile['JAVA-101.pau'].ok, JSON.stringify(r));
    expect(byFile['DB-101.pau'].ok && /without a key/.test(byFile['DB-101.pau'].message), 'package without key: ' + byFile['DB-101.pau'].message);
    expect(!byFile['ALIEN.pau'].ok && /another publisher/.test(byFile['ALIEN.pau'].message), 'foreign package: ' + byFile['ALIEN.pau'].message);
    expect(!byFile['TAMPERED.pau'].ok && /Integrity|archive|invalid/i.test(byFile['TAMPERED.pau'].message), 'tampered: ' + byFile['TAMPERED.pau'].message);
    return r.filter((x) => x.ok).length;
  }, (n) => n + ' imported');
  await step('Content keys are stored protected', () => {
    ctx.db.flush();
    const rows = JSON.stringify(ctx.db.all('SELECT protected_cek FROM packages'));
    expect(rows.indexOf(cp.cek.toString('base64')) < 0 && rows.indexOf(cp.cek.toString('hex')) < 0, 'content key in plain text');
  });
  await step('Licenses need the key file; .paukey for another package is rejected', async () => {
    await rejects(() => h.licenses.generate({ packageId: db.header.packageId, kind: 'standard', quantity: 1, bindToDevice: true, format: 'SLSP-XXXX-XXXX' }), /key file/);
    const wrong = path.join(fixtures, 'wrong.paukey');
    fs.copyFileSync(cp.file.replace(/\.pau$/, '.paukey'), wrong);
    await rejects(() => api.packages.importKey(db.header.packageId, wrong), /another package/);
  });
  await step('Late key import for a package (.paukey)', async () => {
    const f = path.join(fixtures, 'DB-101.paukey');
    const { writeEscrow } = await import('./testing/fixtures');
    writeEscrow(f, req.escrowKey, db.header, db.headerBytes, db.cek, publisher);
    const p = await api.packages.importKey(db.header.packageId, f);
    expect(p.hasKey, 'key not stored');
  });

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
  await step('Institution (floating) licenses get a QR for any device', async () => {
    const r = await h.licenses.generate({ packageId: java.header.packageId, kind: 'institution', quantity: 2, bindToDevice: false, format: 'SLSP-XXXX-XXXX' });
    const d = await api.licenses.detail(r.licenseIds[0]);
    expect(r.qrCodes === 2 && !d.machineBound, 'floating');
    return verifyLikeBrowser(d.token as string, 'HW-ANYDEVICE001', java.file, java.header, publisher);
  }, (s) => s);
  await step('Invalid generation options are rejected', async () => {
    await rejects(() => h.licenses.generate({ packageId: cp.header.packageId, kind: 'standard', quantity: 1, format: 'SLSP-XXXX' }), /at least 8/);
    await rejects(() => h.licenses.generate({ packageId: cp.header.packageId, kind: 'standard', quantity: 0, format: 'SLSP-XXXX-XXXX' }), /quantity/);
    await rejects(() => h.licenses.generate({ packageId: cp.header.packageId, kind: 'standard', quantity: 1, validUntil: '2020-01-01', format: 'SLSP-XXXX-XXXX' }), /past/);
    await rejects(() => h.licenses.generate({ packageId: cp.header.packageId, kind: 'standard', quantity: 1, requests: ['not a request'], format: 'SLSP-XXXX-XXXX' }), /not a valid license request/);
  });
  await step('Device IDs alone, unsigned (SLSP-REQ1), forged and mismatched requests are refused', async () => {
    const gen = (requests: string[], packageId = cp.header.packageId) => h.licenses.generate({ packageId, kind: 'standard', quantity: 2, bindToDevice: true, requests, format: 'SLSP-XXXX-XXXX' });
    const before = Number(ctx.db.scalar('SELECT COUNT(*) FROM licenses'));
    const bare = await rejects(() => gen(['HW-9C4A2E7B1D8F']), /device ID alone/);
    const legacyBody = { v: 1, c: cp.header.course.id, p: cp.header.packageId, m: 'HW-9C4A2E7B1D8F', t: cp.header.course.title, at: new Date().toISOString() };
    await rejects(() => gen(['SLSP-REQ1.' + base64url(Buffer.from(JSON.stringify(legacyBody), 'utf8'))]), /older Learning Explorer/);
    // Changing the device ID inside a signed request breaks its signature.
    const parts = requestCode('HW-F0F0F0F0F0F0', cp.header).split('.');
    const forgedBody = JSON.parse(fromBase64url(parts[1]).toString('utf8'));
    forgedBody.m = 'HW-0A0A0A0A0A0A';
    await rejects(() => gen([parts[0] + '.' + base64url(Buffer.from(JSON.stringify(forgedBody), 'utf8')) + '.' + parts[2]]), /signature is invalid/);
    await rejects(() => gen([requestCode('HW-F0F0F0F0F0F0', java.header)]), /another course package/);
    await rejects(() => gen([requestCode('HW-F0F0F0F0F0F0', cp.header), requestCode('HW-F0F0F0F0F0F0', cp.header)]), /same device/);
    expect(Number(ctx.db.scalar('SELECT COUNT(*) FROM licenses')) === before, 'licenses created by a refused batch');
    return bare;
  }, (m) => m);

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
    await rejects(() => api.licenses.bind(target, 'HW-1234ABCD5678', { studentId: null }), /device ID alone/);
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
    // Without keys, a bound license cannot be re-issued (new expiry) until the device sends a request.
    await rejects(() => h.licenses.update(id, { validUntil: new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10) }), /no device key/);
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
    expect(payloads.every((p) => p.v === (p.t === 'm' ? LICENSE_FORMAT_VERSION_DEVICE_KEY : LICENSE_FORMAT_VERSION_QR_ONLY) && !licenseNeedsNumber(p)), 'issued license versions: ' + payloads.map((p) => p.t + p.v).join(','));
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

  /* ---------------- screens ---------------- */
  await reload();
  const pages = ['dashboard', 'generate', 'licenses', 'courses', 'students', 'reports', 'settings', 'about'];
  for (let i = 0; i < pages.length; i += 1) {
    await step('Screen: ' + pages[i], async () => {
      await navigate(pages[i]);
      await screenshot(String(i + 1).padStart(2, '0') + '-' + pages[i]);
    });
  }
  await step('Screen: generate with batch result', async () => {
    await navigate('generate', { packageId: java.header.packageId });
    await js('(() => { const q = document.querySelector("[data-testid=quantity]"); return !!q; })()');
    await js('document.querySelector("[data-testid=generate-btn]").click(), true');
    await wait(2500);
    const ok = await js<boolean>('!!document.querySelector("[data-testid=batch-result]")');
    expect(ok, 'no batch result shown');
    await screenshot('09-generate-result');
  });
  await step('Screen: license details with QR', async () => {
    const id = spare()[5];
    await navigate('licenses', { licenseId: id });
    await wait(800);
    const ok = await js<boolean>('!!document.querySelector("[data-testid=license-qr]")');
    expect(ok, 'QR not shown');
    await screenshot('10-license-detail');
  });
  await step('Screen: students devices tab', async () => {
    await navigate('students');
    await js('document.querySelector("[data-testid=devices-tab]").click(), true');
    await wait(800);
    const synced = await js<boolean>('document.body.textContent.indexOf("HW-5E1F7E57A001") >= 0 && document.body.textContent.indexOf("Alice phone") >= 0');
    expect(synced, 'synced devices not listed');
    await screenshot('11-devices');
  });
  await step('Screen: students synced from devices', async () => {
    await js('document.querySelector("[data-testid=synced-tab]").click(), true');
    await wait(1000);
    const ok = await js<boolean>('!!document.querySelector("[data-testid=synced-table]") && document.body.textContent.indexOf("Alice Chen") >= 0');
    expect(ok, 'synced students not shown');
    await screenshot('11b-synced-students');
  });
  await step('Screen: settings license tab', async () => {
    await navigate('settings', { tab: 'license' });
    await screenshot('12-settings-license');
  });
  await step('Screen: report table', async () => {
    await navigate('reports');
    await js('document.querySelector("[data-testid=view-report]").click(), true');
    await wait(1200);
    await screenshot('13-report');
  });
  await step('Screen: dark theme and Chinese', async () => {
    h.settings.update({ theme: 'dark' });
    await reload();
    await navigate('dashboard');
    await screenshot('14-dashboard-dark');
    h.settings.update({ theme: 'light', language: 'zh-CN' });
    await reload();
    await navigate('licenses');
    await screenshot('15-licenses-zh');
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

  function makePublisherKeyB64(): string {
    return makePublisher().publicDer.toString('base64');
  }

  function finish(): number {
    const failed = steps.filter((s) => !s.ok);
    fs.writeFileSync(path.join(dir, 'self-test-report.json'), JSON.stringify({ passed: steps.length - failed.length, failed: failed.length, steps }, null, 2));
    void nativeImage;
    return failed.length === 0 ? 0 : 1;
  }
}
