import * as assert from 'assert';
import { generateKeyPairSync } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { aadFor } from '../shared/pau';
import {
  bufferStream,
  ContainerReader,
  decryptBuffer,
  decryptStream,
  encryptBuffer,
  encryptStreamToFile,
  issueLicenseToken,
  newContentKey,
  parseLicenseToken,
  sign,
  unwrapLicenseKey,
  verify,
  writeContainer
} from '../electron/services/pauCrypto';
import { sanitizeDoc } from '../electron/services/sanitize';
import { isUnsafeEntryName, validateZip } from '../electron/services/zipValidator';
import { Writable } from 'stream';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-test-'));

function collect(): { sink: Writable; data: () => Buffer } {
  const parts: Buffer[] = [];
  return { sink: new Writable({ write: (c, _e, cb) => (parts.push(c), cb()) }), data: () => Buffer.concat(parts) };
}

describe('package encryption', () => {
  const key = newContentKey();
  const aad = aadFor('course-1', 1000000, 'content/course.bin');

  it('round-trips a buffer and rejects tampering, wrong key and wrong AAD', () => {
    const enc = encryptBuffer(Buffer.from('secret course'), key, aad);
    assert.strictEqual(decryptBuffer(enc, key, aad).toString(), 'secret course');
    const bad = Buffer.from(enc);
    bad[20] ^= 1;
    assert.throws(() => decryptBuffer(bad, key, aad));
    assert.throws(() => decryptBuffer(enc, newContentKey(), aad));
    assert.throws(() => decryptBuffer(enc, key, aadFor('course-1', 1000000, 'content/assets/x.bin')));
  });

  it('streams with compression and decrypts back', async () => {
    const plain = Buffer.from('abc'.repeat(100000));
    const file = path.join(tmp, 'e.bin');
    const info = await encryptStreamToFile(bufferStream(plain), key, aad, 6, file);
    assert.strictEqual(info.plainSize, plain.length);
    assert.ok(info.storedSize < plain.length / 10, 'compressed before encryption');
    const out = collect();
    await decryptStream(fs.createReadStream(file), key, aad, true, out.sink);
    assert.ok(out.data().equals(plain));
  });

  it('writes and reads the container', async () => {
    const file = path.join(tmp, 'c.pau');
    await writeContainer(file, [{ path: 'header.json', data: Buffer.from('{}') }, { path: 'content/x.bin', data: Buffer.from([1, 2, 3]) }]);
    const reader = await ContainerReader.open(file);
    assert.deepStrictEqual(reader.names().sort(), ['content/x.bin', 'header.json']);
    assert.deepStrictEqual(Array.from(await reader.read('content/x.bin')), [1, 2, 3]);
    reader.close();
  });

  it('signs and verifies with ECDSA P-256', () => {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const der = pair.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    const sig = sign(Buffer.from('header'), pair.privateKey);
    assert.ok(verify(Buffer.from('header'), sig, der));
    assert.ok(!verify(Buffer.from('header!'), sig, der));
  });
});

describe('QR license tokens', () => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const der = pair.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const cek = newContentKey();
  const input = { licenseId: 'lic-1', licenseNumber: 'CP-7F3D-9A2B-4C6E-1A2B', courseId: 'c1', packageId: 'p1', keyId: 'k1', machineBound: true, bindId: 'HW-9C4A2E7B1D8F', validUntil: null, issuedAt: new Date().toISOString() };
  const token = issueLicenseToken(input, cek, pair.privateKey);
  const tokenV1 = issueLicenseToken(Object.assign({}, input, { qrOnly: false }), cek, pair.privateKey);

  it('issues QR-only (version 2) licenses that unlock the key without a number', () => {
    const payload = parseLicenseToken(token, der);
    assert.strictEqual(payload.v, 2);
    assert.strictEqual(payload.b, 'HW-9C4A2E7B1D8F');
    assert.ok(unwrapLicenseKey(payload).equals(cek));
    assert.ok(unwrapLicenseKey(payload, 'anything').equals(cek));
    assert.strictEqual(token.indexOf('7F3D'), -1, 'license number must not appear in the QR text');
  });

  it('older version 1 licenses unlock the key only with the license number', () => {
    const payload = parseLicenseToken(tokenV1, der);
    assert.strictEqual(payload.v, 1);
    assert.ok(unwrapLicenseKey(payload, 'cp-7f3d-9a2b-4c6e-1a2b').equals(cek));
    assert.throws(() => unwrapLicenseKey(payload, 'CP-0000-0000-0000-0000'));
    assert.throws(() => unwrapLicenseKey(payload));
    assert.strictEqual(tokenV1.indexOf('7F3D'), -1, 'license number must not appear in the QR text');
  });

  it('rejects a modified token', () => {
    const parts = token.split('.');
    const forged = parts[0] + '.' + parts[1].slice(0, -2) + 'AA.' + parts[2];
    assert.throws(() => parseLicenseToken(forged, der));
  });
});

describe('ZIP validation', () => {
  it('accepts a good archive and detects corruption', async () => {
    const file = path.join(tmp, 'good.zip');
    await writeContainer(file, [{ path: 'a.txt', data: Buffer.from('hello world '.repeat(100)) }]);
    const ok = await validateZip(file);
    assert.ok(ok.valid, ok.errors.join(';'));
    assert.strictEqual(ok.entryCount, 1);
    const bytes = fs.readFileSync(file);
    bytes[40] ^= 0xff;
    const badFile = path.join(tmp, 'bad.zip');
    fs.writeFileSync(badFile, bytes);
    assert.ok(!(await validateZip(badFile)).valid);
  });

  it('flags path traversal names', () => {
    assert.ok(isUnsafeEntryName('../evil.exe'));
    assert.ok(isUnsafeEntryName('C:/Windows/x'));
    assert.ok(isUnsafeEntryName('a\\..\\..\\b'));
    assert.ok(!isUnsafeEntryName('folder/file.txt'));
  });
});

describe('content sanitising', () => {
  it('drops unknown nodes and unsafe links', () => {
    const doc = sanitizeDoc({
      type: 'doc',
      content: [
        { type: 'script', content: [{ type: 'text', text: 'x' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'click', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
        { type: 'image', attrs: { assetId: 'abc', src: 'file:///c:/secret', onerror: 'x' } }
      ]
    });
    const json = JSON.stringify(doc);
    assert.ok(json.indexOf('script') < 0);
    assert.ok(json.indexOf('javascript') < 0);
    assert.ok(json.indexOf('file:') < 0 && json.indexOf('onerror') < 0);
    assert.ok(json.indexOf('"assetId":"abc"') >= 0);
  });
});
