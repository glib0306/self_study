/**
 * Generates the JVM unit-test fixtures for the Android Learning Browser from
 * the Windows Learning Browser's compiled TypeScript (the reference
 * implementation of the .pau and SLSP1 formats, scoring and shuffling).
 *
 * Also writes signed license status files (.slspstatus, QR_license_generator/
 * shared/syncfile.ts) from the same issuer as the SLSP2 license fixtures.
 *
 * Device keys (shared/license.ts "Device keys"): two fixed installations'
 * key pairs in device-keys.json (PKCS#8 private keys, raw public points), the
 * version 3 (device-key) licenses issued to them, and SLSP-REQ2 purchase
 * requests built by the reference for the Java reader.
 *
 * Every license also carries its compact SLSP3 QR form ("compact"), and
 * compactDamaged lists SLSP3 texts that must be refused.
 *
 * Usage (Node 12):  node tools/make-test-fixtures.js
 * Requires windows_learning_browser to be built (npm run build:electron).
 * Output: app/src/test/resources/fixtures/
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Device ID of the Robolectric test device: Store derives it from this seed (see ServiceFlowTest).
const DEVICE_SEED = 'robolectric-seed-0001';
const WLB = path.resolve(__dirname, '..', '..', 'windows_learning_browser');
const DIST = path.join(WLB, 'dist-electron');
const OUT = path.resolve(__dirname, '..', 'app', 'src', 'test', 'resources', 'fixtures');
module.paths.unshift(path.join(WLB, 'node_modules'), path.join(WLB, '..', 'node_modules'));

const fixtures = require(path.join(DIST, 'electron', 'testing', 'fixtures.js'));
const pauCrypto = require(path.join(DIST, 'electron', 'services', 'pauCrypto.js'));
const machine = require(path.join(DIST, 'electron', 'services', 'machine.js'));
const scoring = require(path.join(DIST, 'shared', 'scoring.js'));
const shuffle = require(path.join(DIST, 'shared', 'shuffle.js'));
const scoreEngine = require(path.join(DIST, 'electron', 'services', 'scoreEngine.js'));
const browser = require(path.join(DIST, 'shared', 'browser.js'));
const students = require(path.join(DIST, 'electron', 'services', 'students.js'));
const MACHINE = machine.machineIdFrom(DEVICE_SEED);


/* Version 1 licenses (unlocked with the license number): the reference issues version 2 (QR-only) by default. */
function tokenInputV1(pkg, opts) {
  return {
    licenseId: opts.licenseId || crypto.randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'),
    licenseNumber: opts.number,
    courseId: pkg.header.course.id,
    packageId: pkg.header.packageId,
    keyId: pkg.header.encryption.keyId,
    machineBound: opts.machineBound,
    bindId: opts.bindId,
    validUntil: opts.validUntil || null,
    issuedAt: new Date().toISOString(),
    qrOnly: false
  };
}
function licenseV1(pkg, publisher, opts) {
  const input = tokenInputV1(pkg, opts);
  return { token: pauCrypto.issueLicenseToken(input, pkg.cek, publisher.privateKey), number: opts.number, licenseId: input.licenseId };
}
function delegatedV1(pkg, issuer, opts) {
  const input = tokenInputV1(pkg, opts);
  return { token: pauCrypto.issueDelegatedLicenseToken(input, pkg.cek, issuer.privateKey, issuer.certificate), number: opts.number, licenseId: input.licenseId };
}
function payloadVersion(token) {
  return JSON.parse(Buffer.from(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')).v;
}

/* ---------------- device keys (version 3 licenses, SLSP-REQ2) ---------------- */

/** A fixed device key set: PKCS#8 DER (for Java) and the reference DeviceKeys shape (for Node). */
function makeDeviceKeys() {
  const pair = () => crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1', publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'der' } });
  const enc = pair();
  const sig = pair();
  const signPem = crypto.createPrivateKey({ key: sig.privateKey, format: 'der', type: 'pkcs8' }).export({ type: 'pkcs8', format: 'pem' });
  const node = { encPublic: pauCrypto.p256Point(enc.publicKey), signPublic: pauCrypto.p256Point(sig.publicKey), signPrivatePem: signPem };
  // The Java form (DeviceKeys.serialize): PKCS#8 private keys and raw points, Base64.
  const java = { v: 1, ep: enc.privateKey.toString('base64'), eq: node.encPublic.toString('base64'), sp: sig.privateKey.toString('base64'), sq: node.signPublic.toString('base64') };
  return { node, java, fingerprint: pauCrypto.deviceKeyFingerprint(node.encPublic) };
}

function write(name, data) {
  fs.writeFileSync(path.join(OUT, name), typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 1));
}

/* ---------------- license status files (.slspstatus) ---------------- */

/** Envelope of shared/syncfile.ts: certificate, base64url body, base64 DER signature by the issuer key. */
function statusFile(issuer, body) {
  const json = Buffer.from(JSON.stringify(body), 'utf8');
  return { format: 'slsp-license-status', formatVersion: 1, certificate: issuer.certificate, body: json.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), signature: pauCrypto.sign(json, issuer.privateKey).toString('base64') };
}

function writeStatusFiles(publisher, stranger, issuer, courseId, licenseId, publisherLicenseId) {
  const hour = 3600000;
  const base = Date.now() - 48 * hour;
  const at = (h) => new Date(base + h * hour).toISOString();
  const entry = (id, status, h, course) => ({ licenseId: id, courseId: course || courseId, status, validUntil: null, reason: status === 'revoked' ? 'Refund' : '', updatedAt: at(h) });
  const body = (entries, h) => ({ issuedAt: at(h), issuer: 'QR License Generator', licenses: entries });
  // Applied in this order by the tests: revoke (t=10), activate again (t=20), an older revoke (t=5) that must be ignored.
  const revoke = statusFile(issuer, body([entry(licenseId, 'revoked', 10), entry('00000000-0000-4000-8000-00000000abcd', 'revoked', 10)], 10));
  write('status-revoke.slspstatus', revoke);
  write('status-activate-newer.slspstatus', statusFile(issuer, body([entry(licenseId, 'activated', 20)], 20)));
  write('status-revoke-older.slspstatus', statusFile(issuer, body([entry(licenseId, 'revoked', 5)], 21)));
  write('status-deactivate-publisher.slspstatus', statusFile(issuer, body([entry(publisherLicenseId, 'deactivated', 30)], 30)));
  // Body changed after signing (the license is "activated" instead of "revoked").
  const forged = Object.assign({}, revoke);
  const forgedBody = body([entry(licenseId, 'activated', 10)], 10);
  forged.body = Buffer.from(JSON.stringify(forgedBody), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  write('status-tampered.slspstatus', forged);
  // Generator certified by a publisher the device does not trust.
  write('status-untrusted.slspstatus', statusFile(fixtures.makeIssuer(stranger, { name: 'Unknown generator' }), body([entry(licenseId, 'revoked', 40)], 40)));
  // Generator allowed to license only another course: the entry for this course is out of its scope.
  write('status-out-of-scope.slspstatus', statusFile(fixtures.makeIssuer(publisher, { name: 'Other generator', courses: ['some-other-course'] }), body([entry(licenseId, 'revoked', 50)], 50)));
  write('status-expected.json', { courseId, licenseId, publisherLicenseId, unknownLicenseId: '00000000-0000-4000-8000-00000000abcd', revokeAt: at(10), activateAt: at(20), olderAt: at(5) });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const publisher = fixtures.makePublisher();
  const stranger = fixtures.makePublisher();
  const image = crypto.randomBytes(3000);
  const zip = crypto.randomBytes(500);
  const course = fixtures.sampleCourse('course-python-0001', 'Python Programming', '1.0.0', image, zip);
  const pkg = await fixtures.writePackage(path.join(OUT, 'course.pau'), course.doc, 1000000, publisher, course.assets);
  const docV2 = JSON.parse(JSON.stringify(course.doc));
  docV2.course.versionLabel = '1.1.0';
  const pkg2 = await fixtures.writePackage(path.join(OUT, 'course-v2.pau'), docV2, 1001000, publisher, course.assets);
  const strangerPkg = await fixtures.writePackage(path.join(OUT, 'stranger.pau'), course.doc, 1000000, stranger, course.assets);

  // Tampered copies: one flipped byte inside course.bin, and one with an extra entry.
  const bytes = fs.readFileSync(pkg.file);
  const copy = Buffer.from(bytes);
  const at = bytes.indexOf(Buffer.from('content/course.bin')) + 200;
  copy[at] ^= 0x5a;
  write('tampered.pau', copy);
  const extra = path.join(OUT, 'extra-entry.pau');
  const headerBytes = Buffer.from(JSON.stringify(pkg.header, null, 2), 'utf8');
  const entries = [
    { path: 'header.json', data: headerBytes },
    { path: 'header.sig', data: pauCrypto.sign(headerBytes, publisher.privateKey) },
    { path: 'evil.txt', data: Buffer.from('not listed') }
  ];
  const yauzl = require('yauzl');
  const reader = await pauCrypto.ContainerReader.open(pkg.file);
  for (const e of pkg.header.entries) entries.push({ path: e.path, data: await reader.read(e.path) });
  reader.close && reader.close();
  await pauCrypto.writeContainer(extra, entries);
  void yauzl;

  const lic = (p, pub, o) => licenseV1(p, pub, o);
  const day = 86400000;
  // The QR License Generator of the delegated (SLSP2) fixtures; it also signs the status files below.
  const issuer = fixtures.makeIssuer(publisher, { name: 'QR License Generator' });
  const delegated = delegatedV1(pkg, issuer, { number: 'SLSP-7E2C-6B19', bindId: MACHINE, machineBound: true });
  const licenses = {
    machineId: MACHINE,
    deviceSeed: DEVICE_SEED,
    cekHex: pkg.cek.toString('hex'),
    good: lic(pkg, publisher, { number: 'PY-7K2Q-9M4D-3X8B-5N6R', bindId: MACHINE, machineBound: true }),
    goodLowerSpaced: 'py-7k2q-9m4d-3x8b-5n6r ',
    otherMachine: lic(pkg, publisher, { number: 'PY-1111-2222-3333-4444', bindId: 'HW-000000000000', machineBound: true }),
    expired: lic(pkg, publisher, { number: 'PY-5555-6666-7777-8888', bindId: null, machineBound: false, validUntil: new Date(Date.now() - day).toISOString() }),
    future: lic(pkg, publisher, { number: 'PY-9999-AAAA-BBBB-CCCC', bindId: null, machineBound: false, validUntil: new Date(Date.now() + 365 * day).toISOString() }),
    unbound: lic(pkg, publisher, { number: 'PY-DDDD-EEEE-FFFF-GGGG', bindId: null, machineBound: true }),
    otherPublisher: lic(pkg, stranger, { number: 'PY-HHHH-JJJJ-KKKK-LLLL', bindId: MACHINE, machineBound: true }),
    forV2: lic(pkg2, publisher, { number: 'PY-3M8N-2P5Q-7R4S-9T6U', bindId: MACHINE, machineBound: true }),
    v2CekHex: pkg2.cek.toString('hex'),
    // Licenses from a QR License Number Generator (SLSP2, delegated issuer certificate).
    delegated,
    delegatedExpiredCert: delegatedV1(
      pkg,
      fixtures.makeIssuer(publisher, { validFrom: new Date(Date.now() - 400 * day).toISOString(), validUntil: new Date(Date.now() - day).toISOString() }),
      { number: 'SLSP-1111-2222', bindId: MACHINE, machineBound: true }
    ),
    delegatedOtherCourse: delegatedV1(pkg, fixtures.makeIssuer(publisher, { courses: ['some-other-course'] }), { number: 'SLSP-3333-4444', bindId: MACHINE, machineBound: true }),
    delegatedStranger: delegatedV1(pkg, fixtures.makeIssuer(stranger), { number: 'SLSP-5555-6666', bindId: MACHINE, machineBound: true }),
    // Version 2 (QR-only, the reference default): the QR code alone activates; the number is not used.
    qrOnly: fixtures.makeLicense(pkg, publisher, { number: 'NOT-USED-0000', bindId: MACHINE, machineBound: true }),
    qrOnlyDelegated: fixtures.makeDelegatedLicense(pkg, issuer, { number: 'NOT-USED-0001', bindId: MACHINE, machineBound: true }),
    qrOnlyOtherMachine: fixtures.makeLicense(pkg, publisher, { number: 'NOT-USED-0002', bindId: 'HW-000000000000', machineBound: true })
  };
  ['good', 'otherMachine', 'expired', 'future', 'unbound', 'otherPublisher', 'forV2', 'delegated', 'delegatedExpiredCert', 'delegatedOtherCourse', 'delegatedStranger'].forEach((k) => {
    if (payloadVersion(licenses[k].token) !== 1) throw new Error(k + ' must be a version 1 license');
  });
  ['qrOnly', 'qrOnlyDelegated', 'qrOnlyOtherMachine'].forEach((k) => {
    if (payloadVersion(licenses[k].token) !== 2) throw new Error(k + ' must be a version 2 (QR-only) license; rebuild windows_learning_browser (npx tsc -p tsconfig.electron.json)');
  });
  // Version 3: encrypted to the test installation's device key (and one for another installation of the same device).
  const device = makeDeviceKeys();
  const otherInstall = makeDeviceKeys();
  licenses.deviceKey = fixtures.makeLicense(pkg, publisher, { number: 'NOT-USED-0003', bindId: MACHINE, machineBound: true, deviceKey: device.node.encPublic });
  licenses.deviceKeyDelegated = fixtures.makeDelegatedLicense(pkg, issuer, { number: 'NOT-USED-0004', bindId: MACHINE, machineBound: true, deviceKey: device.node.encPublic });
  licenses.deviceKeyOtherInstallation = fixtures.makeLicense(pkg, publisher, { number: 'NOT-USED-0005', bindId: MACHINE, machineBound: true, deviceKey: otherInstall.node.encPublic });
  ['deviceKey', 'deviceKeyDelegated', 'deviceKeyOtherInstallation'].forEach((k) => {
    if (payloadVersion(licenses[k].token) !== 3) throw new Error(k + ' must be a version 3 (device-key) license; rebuild windows_learning_browser (npm run build:electron)');
  });
  const request = pauCrypto.buildPurchaseRequest({ courseId: course.doc.course.id, packageId: pkg.header.packageId, machineId: MACHINE, courseTitle: course.doc.course.title, rebindLicenseId: 'lic-rebind-0001', at: new Date().toISOString() }, device.node);
  const reqParts = request.split('.');
  const reqBody = JSON.parse(Buffer.from(reqParts[1], 'base64').toString('utf8'));
  reqBody.m = 'HW-000000000000';
  const tampered = reqParts[0] + '.' + Buffer.from(JSON.stringify(reqBody), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '.' + reqParts[2];
  write('device-keys.json', {
    device: device.java,
    fingerprint: device.fingerprint,
    otherInstallation: otherInstall.java,
    otherFingerprint: otherInstall.fingerprint,
    request,
    requestFile: [MACHINE, '', '# Course license request (Self-Learning Support Program)', '# Request code: ' + request, ''].join('\r\n'),
    requestTampered: tampered,
    // HKDF-SHA256 vector (pauCrypto.hkdf32).
    hkdf: { ikm: '0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b', salt: 'slsp-license-ecies/3', info: 'slsp-license-ecies/3|lid|HW-1|abc', out: pauCrypto.hkdf32(Buffer.from('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b', 'hex'), 'slsp-license-ecies/3', 'slsp-license-ecies/3|lid|HW-1|abc').toString('hex') }
  });
  // SLSP3: the compact QR form of every token (Java expands it back to the same text).
  Object.keys(licenses).forEach((k) => {
    const l = licenses[k];
    if (!l || typeof l !== 'object' || !l.token) return;
    l.compact = pauCrypto.compactLicenseToken(l.token);
    if (l.compact.indexOf('SLSP3.') !== 0 || pauCrypto.expandLicenseToken(l.compact) !== l.token) throw new Error(k + ': no exact SLSP3 form; rebuild windows_learning_browser (npm run build:electron)');
  });
  const c = licenses.deviceKeyDelegated.compact;
  licenses.compactDamaged = [c.slice(0, -1), c + '000', 'SLSP3.1234', 'SLSP3.' + pauCrypto.scoreCodeBytesToDigits(Buffer.from([9, 1, 0]))];
  write('licenses.json', licenses);

  // Course list (.pcs) of a QR License Number Generator that is not linked with the editor
  // (self-signed certificate): it lists course.pau; its licenses open only listed packages.
  const listGen = fixtures.makeSelfIssuer('Education Center');
  const pcs = fixtures.makeCatalog(listGen, [{ pkg, fileName: 'course.pau', price: 25, code: 'PY-101' }], 'Education Center');
  write('course-list.pcs', JSON.stringify(pcs, null, 2));
  const forgedBody = JSON.parse(Buffer.from(pcs.body, 'base64').toString('utf8'));
  forgedBody.courses[0].price = 0;
  write('course-list-forged.pcs', JSON.stringify(Object.assign({}, pcs, { body: Buffer.from(JSON.stringify(forgedBody), 'utf8').toString('base64') })));
  const courseList = {
    issuerFingerprint: listGen.fingerprint,
    packageId: pkg.header.packageId,
    headerSha256: pauCrypto.sha256Hex(pkg.headerBytes),
    // Device-bound QR-only license for the listed package, and one for a package the list does not name.
    listed: fixtures.makeDelegatedLicense(pkg, listGen, { number: 'NOT-USED-0100', bindId: MACHINE, machineBound: true }),
    notListed: fixtures.makeDelegatedLicense(strangerPkg, listGen, { number: 'NOT-USED-0101', bindId: MACHINE, machineBound: true })
  };
  courseList.listed.compact = pauCrypto.compactLicenseToken(courseList.listed.token);
  write('course-list.json', courseList);

  // Learning score codes (SLSPS2, and one older SLSPS1) from the same generator: one valid code per case, plus rejected ones.
  const scorePayload = (over) => Object.assign({ v: 2, id: pauCrypto.newScoreCodeId(), b: MACHINE, u: null, pts: 150, i: new Date().toISOString() }, over || {});
  const scoreCode = (iss, over) => pauCrypto.issueScoreCode(scorePayload(over), iss.privateKey, iss.certificate);
  // Points raised to 1000 inside the signed bytes (offset: version, length, then 17 payload bytes before pts).
  const tamperedBytes = pauCrypto.scoreCodeDigitsToBytes(scoreCode(issuer).slice('SLSPS2.'.length));
  if (tamperedBytes[0] !== 2 || tamperedBytes[2] !== 2 || tamperedBytes.readUInt16BE(2 + 16) !== 150) throw new Error('unexpected score code layout');
  tamperedBytes.writeUInt16BE(1000, 2 + 16);
  const compactForm = (code) => {
    const b = pauCrypto.scoreCodeDigitsToBytes(code.slice('SLSPS2.'.length));
    return b[2 + b[1] + 64];
  };
  const anyStudent = scoreCode(issuer);
  if (compactForm(anyStudent) !== 0) throw new Error('the test issuer certificate should use the compact SLSPS2 form');
  write('score-codes.json', {
    legacySlsps1: pauCrypto.issueScoreCodeV1(scorePayload({ v: 1, id: crypto.randomBytes(16).toString('hex') }), issuer.privateKey, issuer.certificate),
    jsonCertForm: scoreCode(fixtures.makeIssuer(publisher, { courses: ['any-course'] })),
    tampered: 'SLSPS2.' + pauCrypto.scoreCodeBytesToDigits(tamperedBytes),
    anyStudent,
    forStudent1: scoreCode(issuer, { u: 'student1', pts: 20 }),
    otherStudent: scoreCode(issuer, { u: 'someone-else' }),
    otherDevice: scoreCode(issuer, { b: 'HW-000000000000' }),
    untrusted: scoreCode(fixtures.makeIssuer(stranger)),
    expiredCert: scoreCode(fixtures.makeIssuer(publisher, { validFrom: new Date(Date.now() - 400 * day).toISOString(), validUntil: new Date(Date.now() - day).toISOString() })),
    tooManyPoints: scoreCode(issuer, { pts: 5000 }),
    // Unlock codes for a cracked device (generator scoreCodes.createUnlock): user "#unlock", 300 points (3 USD at 100 points per 1 USD), the HW- ID.
    unlock: scoreCode(issuer, { u: '#unlock', pts: 300 }),
    unlockOtherDevice: scoreCode(issuer, { u: '#unlock', pts: 300, b: 'HW-000000000000' })
  });
  writeStatusFiles(publisher, stranger, issuer, course.doc.course.id, delegated.licenseId, licenses.good.licenseId);
  write('publisher.json', {
    fingerprint: publisher.fingerprint,
    der: publisher.publicDer.toString('base64'),
    pem: publisher.pem,
    strangerFingerprint: stranger.fingerprint,
    strangerDer: stranger.publicDer.toString('base64')
  });
  write('course-expected.json', {
    courseId: course.doc.course.id,
    packageId: pkg.header.packageId,
    keyId: pkg.header.encryption.keyId,
    v2PackageId: pkg2.header.packageId,
    strangerPackageId: strangerPkg.header.packageId,
    assessmentId: course.assessmentId,
    questionIds: course.questionIds,
    answers: course.answers,
    wrong: course.wrong,
    assets: Object.keys(course.assets).reduce((m, id) => ((m[id] = crypto.createHash('sha256').update(course.assets[id]).digest('hex')), m), {})
  });

  // AES-256-GCM vectors from Node (various lengths, with AAD).
  const gcm = [0, 1, 15, 16, 17, 100, 4096 * 16 + 5].map((n) => {
    const key = crypto.randomBytes(32);
    const plain = crypto.randomBytes(n);
    const aad = 'pau/1|c|1|content/assets/x' + n + '.bin';
    return { key: key.toString('hex'), aad, plain: plain.toString('hex'), data: pauCrypto.encryptBuffer(plain, key, aad).toString('hex') };
  });
  write('gcm.json', gcm);

  // scrypt vectors (RFC 7914 test 2 and the license parameters).
  const sc = (pw, salt, N, r, p, len) => ({ password: pw, salt, N, r, p, len, hex: crypto.scryptSync(pw, salt, len, { N, r, p, maxmem: 256 * 1024 * 1024 }).toString('hex') });
  write('scrypt.json', [sc('password', 'NaCl', 1024, 8, 16, 64), sc('PY-7K2Q-9M4D-3X8B-5N6R', 'slsp-license/1|lid|HW-5E1F7E57A001', 16384, 8, 1, 32), sc('Learn12345', 'salt-1234567890ab', 16384, 8, 1, 64)]);

  // Deterministic orderings.
  const shuffles = ['a', 'q-123|m', 'abcdef|j', 'x'.repeat(40)].map((seed) => ({ seed, out: shuffle.seededShuffle([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], seed) }));
  const jig = ['q1', 'q2', 'zzz'].map((id) => ({ id, n: 9, out: shuffle.initialJigsaw(id, 9) }));
  const matchQ = course.doc.chapters[1].sections[1].questions[0];
  write('shuffle.json', { shuffles, jigsaw: jig, matching: { question: matchQ, items: shuffle.matchingItems(matchQ) } });

  write('machine.json', [{ seed: 'abc', id: machine.machineIdFrom('abc') }, { seed: '9774d56d682e549c', id: machine.machineIdFrom('9774d56d682e549c') }]);

  // Whole-assessment scoring from the reference scorer.
  const all = course.doc.chapters.reduce((a, c) => a.concat(c.sections.reduce((b, s) => b.concat(s.questions), [])), []);
  const titles = {};
  course.doc.chapters.forEach((c) => c.sections.forEach((s) => (titles[s.id] = s.title)));
  const asScorer = (src) => {
    const out = {};
    all.forEach((q) => {
      const r = src[q.id];
      if (r && r.type === 'matching' && r.pairs) {
        const m = {};
        r.pairs.forEach((pr) => (m[pr[0]] = pr[0]));
        out[q.id] = { type: 'matching', matches: m };
      } else if (r && r.type === 'jigsaw') out[q.id] = { type: 'jigsaw', placement: r.placement };
      else out[q.id] = r;
    });
    return out;
  };
  const a = course.doc.assessments[0];
  const mixed = Object.assign({}, asScorer(course.answers));
  all.slice(0, 3).forEach((q) => (mixed[q.id] = asScorer(course.wrong)[q.id]));
  const cases = [asScorer(course.answers), asScorer(course.wrong), mixed, {}].map((responses) => ({
    responses,
    result: scoring.scoreAssessment(a, all, responses, course.doc.categories, titles)
  }));
  const catA = Object.assign({}, a, { scoringMethod: 'comprehensive', categoryWeights: [{ categoryId: 'cat-math', enabled: true, weight: 60 }, { categoryId: 'cat-theory', enabled: true, weight: 40 }] });
  cases.push({ assessment: catA, responses: mixed, result: scoring.scoreAssessment(catA, all, mixed, course.doc.categories, titles) });
  write('exam-cases.json', { categories: course.doc.categories, questions: all, assessment: a, sectionTitles: titles, cases });

  const rules = browser.DEFAULT_SCORE_RULES;
  write('score-rules.json', {
    rules,
    exam: [[100, true, 60], [59.5, false, 60], [75, true, 60], [0, false, 60], [60, true, 60]].map(([p, ok, pass]) => ({ percent: p, passed: ok, passing: pass, points: scoreEngine.examPoints(rules, p, ok, pass) }))
  });

  write('passwords.json', { password: 'Learn12345', hash: students.hashPassword('Learn12345') });
  fs.copyFileSync(path.join(WLB, '..', 'problem_editor', 'test', 'fixtures', 'scoring-cases.json'), path.join(OUT, 'scoring-cases.json'));
  console.log('fixtures written to ' + OUT);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
