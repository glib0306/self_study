/**
 * Cryptographic primitives and container I/O for .pau packages and QR license
 * tokens (formats defined in shared/pau.ts and shared/license.ts). Pure Node
 * code with no Electron dependency so it can be unit-tested.
 */
import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  DecipherGCM,
  createHash,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  KeyObject,
  randomBytes,
  scryptSync
} from 'crypto';
import * as fs from 'fs';
import { PassThrough, Readable, Transform, TransformCallback, Writable } from 'stream';
import * as zlib from 'zlib';
import * as yauzl from 'yauzl';
import * as yazl from 'yazl';
import { PAU_IV_BYTES, PAU_KEY_BYTES, PAU_TAG_BYTES } from '../../shared/pau';
import {
  DEVICE_ECIES_LABEL,
  DEVICE_KEY_FINGERPRINT_HEX,
  ISSUER_CERT_CLOCK_SKEW_MS,
  ISSUER_CERT_PREFIX,
  IssuerCertificate,
  LICENSE_COMPACT_FORMAT,
  LICENSE_QR_PREFIX_COMPACT,
  LICENSE_QR_PREFIX_DELEGATED,
  LICENSE_FORMAT_VERSION,
  LICENSE_FORMAT_VERSION_DEVICE_KEY,
  LICENSE_FORMAT_VERSION_QR_ONLY,
  MACHINE_ID_PATTERN,
  PURCHASE_REQUEST_PREFIX,
  PURCHASE_REQUEST_PREFIX_LEGACY,
  PurchaseRequestBody,
  LICENSE_SUPPORTED_VERSIONS,
  licenseNeedsNumber,
  QR_ONLY_WRAP_SECRET,
  LICENSE_KDF,
  LICENSE_QR_PREFIX,
  LicensePayload,
  licenseKdfSalt,
  licenseWrapAad,
  normalizeLicenseNumber,
  SCORE_CODE_MAX_POINTS,
  SCORE_CODE_PREFIX,
  SCORE_CODE_PREFIX_COMPACT,
  SCORE_CODE_VERSION,
  SCORE_CODE_VERSION_COMPACT,
  ScoreCodePayload
} from '../../shared/license';
import { base64url, fromBase64url, UserError } from '../util/common';

export const CIPHER = 'aes-256-gcm';

export function newContentKey(): Buffer {
  return randomBytes(PAU_KEY_BYTES);
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/* ---------------- AES-256-GCM entries: iv || ciphertext || tag ---------------- */

export function encryptBuffer(plain: Buffer, key: Buffer, aad: string): Buffer {
  const iv = randomBytes(PAU_IV_BYTES);
  const cipher = createCipheriv(CIPHER, key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]);
}

export function decryptBuffer(data: Buffer, key: Buffer, aad: string): Buffer {
  if (data.length < PAU_IV_BYTES + PAU_TAG_BYTES) throw new UserError('Encrypted data is truncated.');
  const iv = data.slice(0, PAU_IV_BYTES);
  const tag = data.slice(data.length - PAU_TAG_BYTES);
  const decipher = createDecipheriv(CIPHER, key, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(data.slice(PAU_IV_BYTES, data.length - PAU_TAG_BYTES)), decipher.final()]);
  } catch (e) {
    throw new UserError('Decryption failed: the data was modified or the key is wrong.');
  }
}

export interface EncryptedFileInfo {
  sha256: string;
  plainSize: number;
  storedSize: number;
}

/**
 * Streams input -> (optional raw deflate) -> AES-256-GCM -> file, writing
 * iv || ciphertext || tag and hashing the stored bytes on the way.
 */
export function encryptStreamToFile(input: Readable, key: Buffer, aad: string, deflateLevel: number | null, outFile: string): Promise<EncryptedFileInfo> {
  return new Promise((resolve, reject) => {
    const iv = randomBytes(PAU_IV_BYTES);
    const cipher = createCipheriv(CIPHER, key, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const hash = createHash('sha256');
    const out = fs.createWriteStream(outFile);
    let plainSize = 0;
    let storedSize = 0;
    const write = (chunk: Buffer) => {
      hash.update(chunk);
      storedSize += chunk.length;
      out.write(chunk);
    };
    const fail = (e: Error) => {
      out.destroy();
      reject(e);
    };
    write(iv);
    input.on('data', (c: Buffer) => (plainSize += c.length));
    input.on('error', fail);
    let source: Readable = input;
    if (deflateLevel !== null) {
      const deflate = zlib.createDeflateRaw({ level: deflateLevel });
      deflate.on('error', fail);
      source = input.pipe(deflate);
    }
    source.pipe(cipher);
    cipher.on('data', (c: Buffer) => write(c));
    cipher.on('error', fail);
    cipher.on('end', () => {
      write(cipher.getAuthTag());
      out.end(() => resolve({ sha256: hash.digest('hex'), plainSize, storedSize }));
    });
    out.on('error', fail);
  });
}

/** Holds back the trailing GCM tag while streaming ciphertext through a decipher. */
class GcmDecryptStream extends Transform {
  private header = Buffer.alloc(0);
  private pending = Buffer.alloc(0);
  private decipher: DecipherGCM | null = null;

  constructor(private key: Buffer, private aad: string) {
    super();
  }

  _transform(chunk: Buffer, _enc: string, cb: TransformCallback): void {
    try {
      let data = chunk;
      if (!this.decipher) {
        this.header = Buffer.concat([this.header, data]);
        if (this.header.length < PAU_IV_BYTES) return cb();
        this.decipher = createDecipheriv(CIPHER, this.key, this.header.slice(0, PAU_IV_BYTES)) as DecipherGCM;
        this.decipher.setAAD(Buffer.from(this.aad, 'utf8'));
        data = this.header.slice(PAU_IV_BYTES);
      }
      const all = Buffer.concat([this.pending, data]);
      const keep = Math.min(PAU_TAG_BYTES, all.length);
      this.pending = all.slice(all.length - keep);
      const ready = all.slice(0, all.length - keep);
      if (ready.length > 0) this.push(this.decipher.update(ready));
      cb();
    } catch (e) {
      cb(e as Error);
    }
  }

  _flush(cb: TransformCallback): void {
    try {
      if (!this.decipher || this.pending.length !== PAU_TAG_BYTES) throw new Error('truncated');
      this.decipher.setAuthTag(this.pending);
      this.push(this.decipher.final());
      cb();
    } catch (e) {
      cb(new UserError('Decryption failed: the data was modified or the key is wrong.'));
    }
  }
}

/** Decrypts a stored entry stream into a writable (inflating when compressed). */
export function decryptStream(input: Readable, key: Buffer, aad: string, compressed: boolean, output: Writable): Promise<void> {
  return new Promise((resolve, reject) => {
    const dec = new GcmDecryptStream(key, aad);
    let stream: Readable = input.pipe(dec);
    input.on('error', reject);
    dec.on('error', reject);
    if (compressed) {
      const inflate = zlib.createInflateRaw();
      inflate.on('error', () => reject(new UserError('Package data is corrupt (decompression failed).')));
      stream = stream.pipe(inflate);
    }
    stream.pipe(output);
    output.on('error', reject);
    output.on('finish', () => resolve());
  });
}

export function nullSink(): Writable {
  return new Writable({ write: (_c, _e, cb) => cb() });
}

/* ---------------- signatures ---------------- */

export function sign(data: Buffer, privateKey: KeyObject): Buffer {
  const s = createSign('SHA256');
  s.update(data);
  s.end();
  return s.sign(privateKey);
}

export function verify(data: Buffer, signature: Buffer, publicKeyDer: Buffer): boolean {
  try {
    const key = createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' });
    const v = createVerify('SHA256');
    v.update(data);
    v.end();
    return v.verify(key, signature);
  } catch (e) {
    return false;
  }
}

/* ---------------- ZIP container ---------------- */

export interface ContainerEntry {
  path: string;
  file?: string;
  data?: Buffer;
}

export function writeContainer(outFile: string, entries: ContainerEntry[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    entries.forEach((e) => {
      if (e.file) zip.addFile(e.file, e.path, { compress: false, mtime: new Date(0) });
      else if (e.data) zip.addBuffer(e.data, e.path, { compress: false, mtime: new Date(0) });
    });
    const out = fs.createWriteStream(outFile);
    out.on('error', reject);
    out.on('close', () => resolve(fs.statSync(outFile).size));
    zip.outputStream.on('error', reject);
    zip.outputStream.pipe(out);
    zip.end();
  });
}

export class ContainerReader {
  private constructor(private zip: yauzl.ZipFile, private entries: Map<string, yauzl.Entry>) {}

  static open(file: string): Promise<ContainerReader> {
    return new Promise((resolve, reject) => {
      yauzl.open(file, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (err, zip) => {
        if (err || !zip) return reject(new UserError('The file is not a valid .pau package.'));
        const entries = new Map<string, yauzl.Entry>();
        zip.on('entry', (e: yauzl.Entry) => {
          if (entries.has(e.fileName)) {
            zip.close();
            return reject(new UserError('The package contains duplicate entries.'));
          }
          entries.set(e.fileName, e);
          zip.readEntry();
        });
        zip.on('end', () => resolve(new ContainerReader(zip, entries)));
        zip.on('error', () => reject(new UserError('The package archive is damaged.')));
        zip.readEntry();
      });
    });
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  names(): string[] {
    return Array.from(this.entries.keys());
  }

  stream(name: string): Promise<Readable> {
    const entry = this.entries.get(name);
    if (!entry) return Promise.reject(new UserError('Package entry missing: ' + name));
    return new Promise((resolve, reject) => {
      this.zip.openReadStream(entry, (err, s) => (err || !s ? reject(new UserError('Cannot read package entry ' + name)) : resolve(s)));
    });
  }

  async read(name: string, maxBytes = 512 * 1024 * 1024): Promise<Buffer> {
    const entry = this.entries.get(name);
    if (!entry) throw new UserError('Package entry missing: ' + name);
    if (entry.uncompressedSize > maxBytes) throw new UserError('Package entry too large: ' + name);
    const s = await this.stream(name);
    const parts: Buffer[] = [];
    return new Promise((resolve, reject) => {
      s.on('data', (c: Buffer) => parts.push(c));
      s.on('error', reject);
      s.on('end', () => resolve(Buffer.concat(parts)));
    });
  }

  async sha256(name: string): Promise<string> {
    const s = await this.stream(name);
    const hash = createHash('sha256');
    return new Promise((resolve, reject) => {
      s.on('data', (c: Buffer) => hash.update(c));
      s.on('error', reject);
      s.on('end', () => resolve(hash.digest('hex')));
    });
  }

  close(): void {
    this.zip.close();
  }
}

/** Wraps a buffer as a readable stream. */
export function bufferStream(data: Buffer): Readable {
  const s = new PassThrough();
  s.end(data);
  return s;
}

/* ---------------- QR license tokens ---------------- */

function licenseWrapKey(licenseNumber: string, licenseId: string, bindId: string | null): Buffer {
  return scryptSync(normalizeLicenseNumber(licenseNumber), licenseKdfSalt(licenseId, bindId), LICENSE_KDF.keyLength, {
    N: LICENSE_KDF.N,
    r: LICENSE_KDF.r,
    p: LICENSE_KDF.p
  });
}

export interface LicenseTokenInput {
  licenseId: string;
  licenseNumber: string;
  courseId: string;
  packageId: string;
  keyId: string;
  machineBound: boolean;
  bindId: string | null;
  validUntil: string | null;
  issuedAt: string;
  /** Version 2 QR-only license (default). false issues a version 1 license that needs the license number. */
  qrOnly?: boolean;
  /**
   * Device encryption public key (65-byte point) of the bound installation, from
   * its signed purchase request. When given, a version 3 license is issued.
   * Issuers require it for every device-bound license; versions 1 and 2 with a
   * binding are kept only for compatibility tests.
   */
  deviceKey?: Buffer | null;
}

function licensePayload(input: LicenseTokenInput, cek: Buffer): Buffer {
  const base = { lid: input.licenseId, c: input.courseId, p: input.packageId, k: input.keyId };
  const payload: LicensePayload = {
    v: LICENSE_FORMAT_VERSION_QR_ONLY,
    lid: input.licenseId,
    c: input.courseId,
    p: input.packageId,
    k: input.keyId,
    t: input.machineBound ? 'm' : 'f',
    b: input.bindId,
    e: input.validUntil,
    i: input.issuedAt,
    w: ''
  };
  if (input.deviceKey) {
    if (!input.machineBound || !input.bindId) throw new UserError('A device key can only be used for a device-bound license.');
    const d = deviceKeyFingerprint(input.deviceKey);
    const eph = createECDH('prime256v1');
    eph.generateKeys();
    const z = eph.computeSecret(checkPoint(input.deviceKey));
    const key = deviceWrapKey(z, input.licenseId, input.bindId, d);
    payload.v = LICENSE_FORMAT_VERSION_DEVICE_KEY;
    payload.w = base64url(encryptBuffer(cek, key, licenseWrapAad(base)));
    payload.x = base64url(eph.getPublicKey());
    payload.d = d;
    z.fill(0);
    key.fill(0);
  } else {
    const qrOnly = input.qrOnly !== false;
    const secret = qrOnly ? QR_ONLY_WRAP_SECRET : input.licenseNumber;
    payload.v = qrOnly ? LICENSE_FORMAT_VERSION_QR_ONLY : LICENSE_FORMAT_VERSION;
    payload.w = base64url(encryptBuffer(cek, licenseWrapKey(secret, input.licenseId, input.bindId), licenseWrapAad(base)));
  }
  return Buffer.from(JSON.stringify(payload), 'utf8');
}

/* ---------------- device keys (shared/license.ts "Device keys") ---------------- */

const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');

/** Checks a raw uncompressed P-256 point (04 || X || Y) and returns it. */
function checkPoint(raw: Buffer): Buffer {
  if (!Buffer.isBuffer(raw) || raw.length !== 65 || raw[0] !== 4) throw new UserError('The device key is invalid.');
  return raw;
}

/** SPKI DER of a raw P-256 public point (for signature verification). */
export function p256Spki(raw: Buffer): Buffer {
  return Buffer.concat([P256_SPKI_PREFIX, checkPoint(raw)]);
}

/** Raw point of a P-256 SPKI DER public key. */
export function p256Point(spki: Buffer): Buffer {
  if (spki.length !== P256_SPKI_PREFIX.length + 65 || !spki.slice(0, P256_SPKI_PREFIX.length).equals(P256_SPKI_PREFIX)) throw new UserError('The device key is invalid.');
  return checkPoint(spki.slice(P256_SPKI_PREFIX.length));
}

/** Fingerprint of a device encryption public key (payload field d). */
export function deviceKeyFingerprint(raw: Buffer): string {
  return sha256Hex(checkPoint(raw)).slice(0, DEVICE_KEY_FINGERPRINT_HEX);
}

/** HKDF-SHA256 (RFC 5869) with one output block of 32 bytes. */
export function hkdf32(ikm: Buffer, salt: string, info: string): Buffer {
  const prk = createHmac('sha256', Buffer.from(salt, 'utf8')).update(ikm).digest();
  return createHmac('sha256', prk).update(Buffer.concat([Buffer.from(info, 'utf8'), Buffer.from([1])])).digest();
}

function deviceWrapKey(z: Buffer, licenseId: string, bindId: string, fingerprint: string): Buffer {
  return hkdf32(z, DEVICE_ECIES_LABEL, DEVICE_ECIES_LABEL + '|' + licenseId + '|' + bindId + '|' + fingerprint);
}

/** A Learning Explorer installation's key pairs (private parts stay in the key store). */
export interface DeviceKeys {
  /** Device encryption key: 32-byte private scalar and 65-byte public point. */
  encPrivate: Buffer;
  encPublic: Buffer;
  /** Device signing key: PKCS#8 PEM private key and 65-byte public point. */
  signPrivatePem: string;
  signPublic: Buffer;
}

export function generateDeviceKeys(): DeviceKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  let priv = ecdh.getPrivateKey();
  if (priv.length < 32) priv = Buffer.concat([Buffer.alloc(32 - priv.length), priv]);
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1', publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  return { encPrivate: priv, encPublic: ecdh.getPublicKey(), signPrivatePem: pair.privateKey, signPublic: p256Point(pair.publicKey) };
}

/** Serialises device keys for protected storage (JSON, then DPAPI). */
export function serializeDeviceKeys(k: DeviceKeys): Buffer {
  return Buffer.from(JSON.stringify({ v: 1, ep: k.encPrivate.toString('base64'), eq: k.encPublic.toString('base64'), sp: k.signPrivatePem, sq: k.signPublic.toString('base64') }), 'utf8');
}

export function parseDeviceKeys(data: Buffer): DeviceKeys {
  const o = JSON.parse(data.toString('utf8')) as { v: number; ep: string; eq: string; sp: string; sq: string };
  if (!o || o.v !== 1) throw new UserError('The device keys are damaged.');
  const k: DeviceKeys = { encPrivate: Buffer.from(o.ep, 'base64'), encPublic: checkPoint(Buffer.from(o.eq, 'base64')), signPrivatePem: o.sp, signPublic: checkPoint(Buffer.from(o.sq, 'base64')) };
  // The stored public halves must belong to the private halves.
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(k.encPrivate);
  if (!ecdh.getPublicKey().equals(k.encPublic)) throw new UserError('The device keys are damaged.');
  if (!p256Point(createPublicKey(createPrivateKey(k.signPrivatePem)).export({ type: 'spki', format: 'der' }) as Buffer).equals(k.signPublic)) throw new UserError('The device keys are damaged.');
  return k;
}

/** Signs data with the device signing key (ECDSA P-256 / SHA-256, DER). */
export function signWithDevice(data: Buffer, keys: DeviceKeys): Buffer {
  return sign(data, createPrivateKey(keys.signPrivatePem));
}

/** Verifies a device signature with a raw public point. */
export function verifyDeviceSignature(data: Buffer, signature: Buffer, signPublic: Buffer): boolean {
  try {
    return verify(data, signature, p256Spki(signPublic));
  } catch (e) {
    return false;
  }
}

/* ---------------- purchase requests (SLSP-REQ2) ---------------- */

export interface PurchaseRequestInput {
  courseId: string;
  packageId: string;
  machineId: string;
  courseTitle: string;
  rebindLicenseId?: string | null;
  at?: string;
}

/** Builds a signed purchase / re-binding request (Learning Explorer). */
export function buildPurchaseRequest(input: PurchaseRequestInput, keys: DeviceKeys): string {
  const body: PurchaseRequestBody = {
    v: 2,
    c: input.courseId,
    p: input.packageId,
    m: input.machineId,
    t: input.courseTitle.slice(0, 60),
    at: input.at || new Date().toISOString(),
    ek: base64url(keys.encPublic),
    sk: base64url(keys.signPublic)
  };
  if (input.rebindLicenseId) body.r = input.rebindLicenseId;
  const json = Buffer.from(JSON.stringify(body), 'utf8');
  return PURCHASE_REQUEST_PREFIX + '.' + base64url(json) + '.' + base64url(signWithDevice(json, keys));
}

export interface VerifiedPurchaseRequest {
  /** The request code (SLSP-REQ2...) exactly as found. */
  code: string;
  body: PurchaseRequestBody;
  encKey: Buffer;
  signKey: Buffer;
}

/**
 * Finds and verifies a purchase request code in pasted text or a request file.
 * Throws a UserError for older unsigned requests and for bare device IDs.
 */
export function readPurchaseRequest(text: string): VerifiedPurchaseRequest {
  const t = String(text || '');
  if (t.length > 64 * 1024) throw new UserError('This is not a valid license request code.');
  const m = /SLSP-REQ2\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)/.exec(t);
  if (!m) {
    if (t.indexOf(PURCHASE_REQUEST_PREFIX_LEGACY + '.') >= 0)
      throw new UserError('This purchase request was made by an older Learning Explorer that cannot receive a device-bound license. Update Learning Explorer and send a new request.');
    if (/^HW-[0-9A-F]{12}$/i.test(t.trim().split(/\r?\n/)[0].trim()))
      throw new UserError('A device ID alone is not enough for a device-bound license. Ask the student for the purchase request (QR code, request file or SLSP-REQ2 code) from Learning Explorer > License (QR).');
    throw new UserError('This is not a valid license request code.');
  }
  const json = fromBase64url(m[1]);
  let body: PurchaseRequestBody;
  try {
    body = JSON.parse(json.toString('utf8')) as PurchaseRequestBody;
  } catch (e) {
    throw new UserError('This is not a valid license request code.');
  }
  const str = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;
  if (!body || body.v !== 2 || !str(body.c, 64) || !str(body.p, 64) || !str(body.m, 64) || !MACHINE_ID_PATTERN.test(body.m) || !str(body.ek, 100) || !str(body.sk, 100) || (body.r !== undefined && !str(body.r, 64)))
    throw new UserError('This is not a valid license request code.');
  let encKey: Buffer;
  let signKey: Buffer;
  try {
    encKey = checkPoint(fromBase64url(body.ek));
    signKey = checkPoint(fromBase64url(body.sk));
    // The encryption key must be a valid curve point (ECDH rejects others).
    const probe = createECDH('prime256v1');
    probe.generateKeys();
    probe.computeSecret(encKey);
  } catch (e) {
    throw new UserError('The device key in this request is invalid.');
  }
  if (!verifyDeviceSignature(json, fromBase64url(m[2]), signKey)) throw new UserError('The purchase request signature is invalid; the request was changed after the student made it.');
  body.m = body.m.toUpperCase();
  body.t = String(body.t || '').slice(0, 120);
  return { code: m[0], body, encKey, signKey };
}

/** Builds the signed QR text for a license (shared/license.ts). */
export function issueLicenseToken(input: LicenseTokenInput, cek: Buffer, privateKey: KeyObject): string {
  const json = licensePayload(input, cek);
  return LICENSE_QR_PREFIX + '.' + base64url(json) + '.' + base64url(sign(json, privateKey));
}

/* ---------------- delegated issuing (QR License Number Generator) ---------------- */

/** Signs an issuer certificate with the publisher key (Problem Editor). */
export function issueIssuerCertificate(cert: IssuerCertificate, publisherKey: KeyObject): string {
  const json = Buffer.from(JSON.stringify(cert), 'utf8');
  return ISSUER_CERT_PREFIX + '.' + base64url(json) + '.' + base64url(sign(json, publisherKey));
}

/** Splits an SLSPC1 text into the certificate, its exact bytes and the signature (no checks). */
export function readIssuerCertificate(text: string): { cert: IssuerCertificate; json: Buffer; signature: Buffer } {
  const parts = String(text || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== ISSUER_CERT_PREFIX) throw new UserError('This is not a license generator certificate.');
  const json = fromBase64url(parts[1]);
  let cert: IssuerCertificate;
  try {
    cert = JSON.parse(json.toString('utf8')) as IssuerCertificate;
  } catch (e) {
    throw new UserError('The license generator certificate is damaged.');
  }
  return { cert, json, signature: fromBase64url(parts[2]) };
}

function checkCertificate(cert: IssuerCertificate, nowMs: number): void {
  if (!cert || cert.v !== 1 || typeof cert.key !== 'string' || typeof cert.iss !== 'string') throw new UserError('Unsupported license generator certificate.');
  const nb = new Date(cert.nb).getTime();
  if (isNaN(nb) || nb - ISSUER_CERT_CLOCK_SKEW_MS > nowMs) throw new UserError('The license generator certificate is not valid yet.');
  if (cert.na) {
    const na = new Date(cert.na).getTime();
    if (isNaN(na) || na + ISSUER_CERT_CLOCK_SKEW_MS < nowMs) throw new UserError('The license generator certificate has expired.');
  }
}

/** Verifies an issuer certificate against a publisher key. */
export function verifyIssuerCertificate(text: string, publisherKeyDer: Buffer, nowMs = Date.now()): IssuerCertificate {
  const c = readIssuerCertificate(text);
  if (c.cert.iss !== sha256Hex(publisherKeyDer) || !verify(c.json, c.signature, publisherKeyDer)) throw new UserError('The license generator certificate was not signed by this publisher.');
  checkCertificate(c.cert, nowMs);
  return c.cert;
}

/** Builds an SLSP2 token signed by the generator's issuer key, carrying its certificate. */
export function issueDelegatedLicenseToken(input: LicenseTokenInput, cek: Buffer, issuerKey: KeyObject, certificate: string): string {
  const c = readIssuerCertificate(certificate);
  const json = licensePayload(input, cek);
  return LICENSE_QR_PREFIX_DELEGATED + '.' + base64url(json) + '.' + base64url(sign(json, issuerKey)) + '.' + base64url(c.json) + '.' + base64url(c.signature);
}

export interface TrustedPublisherKey {
  fingerprint: string;
  der: Buffer;
}

export interface ParsedLicense {
  payload: LicensePayload;
  /** Fingerprint of the publisher the license counts as issued by. */
  fingerprint: string;
  /** The generator certificate for SLSP2 tokens. */
  issuer: IssuerCertificate | null;
}

/** Verifies an SLSP1 or SLSP2 token against the trusted publisher keys (shared/license.ts). */
export function parseAnyLicenseToken(text: string, trusted: TrustedPublisherKey[], nowMs = Date.now()): ParsedLicense {
  const t = expandLicenseToken(text);
  if (t.length > 8000) throw new UserError('This is not a course license QR code.');
  const parts = t.split('.');
  if (parts[0] === LICENSE_QR_PREFIX) {
    for (const k of trusted) {
      try {
        return { payload: parseLicenseToken(t, k.der), fingerprint: k.fingerprint, issuer: null };
      } catch (e) {
        if ((e as Error).message.indexOf('signature') < 0) throw e;
      }
    }
    throw new UserError('The license signature is invalid or it was issued by an untrusted publisher.');
  }
  if (parts[0] !== LICENSE_QR_PREFIX_DELEGATED || parts.length !== 5) throw new UserError('This is not a course license QR code.');
  const certJson = fromBase64url(parts[3]);
  let cert: IssuerCertificate;
  try {
    cert = JSON.parse(certJson.toString('utf8')) as IssuerCertificate;
  } catch (e) {
    throw new UserError('This is not a course license QR code.');
  }
  const publisher = trusted.filter((k) => k.fingerprint === cert.iss)[0];
  if (!publisher || !verify(certJson, fromBase64url(parts[4]), publisher.der))
    throw new UserError('The license signature is invalid or it was issued by an untrusted publisher.');
  checkCertificate(cert, nowMs);
  const json = fromBase64url(parts[1]);
  if (!verify(json, fromBase64url(parts[2]), Buffer.from(cert.key, 'base64'))) throw new UserError('The license signature is invalid or it was issued by an untrusted publisher.');
  let payload: LicensePayload;
  try {
    payload = JSON.parse(json.toString('utf8')) as LicensePayload;
  } catch (e) {
    throw new UserError('This is not a course license QR code.');
  }
  if (LICENSE_SUPPORTED_VERSIONS.indexOf(payload.v) < 0) throw new UserError('Unsupported license version.');
  if (cert.c && cert.c.indexOf(payload.c) < 0) throw new UserError('The license generator is not authorised to license this course.');
  return { payload, fingerprint: cert.iss, issuer: cert };
}

/** Verifies a QR license token signature and returns its payload. */
export function parseLicenseToken(text: string, publisherKeyDer: Buffer): LicensePayload {
  const parts = expandLicenseToken(text).split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_QR_PREFIX) throw new UserError('This is not a course license QR code.');
  const json = fromBase64url(parts[1]);
  if (!verify(json, fromBase64url(parts[2]), publisherKeyDer)) throw new UserError('The license signature is invalid.');
  const payload = JSON.parse(json.toString('utf8')) as LicensePayload;
  if (LICENSE_SUPPORTED_VERSIONS.indexOf(payload.v) < 0) throw new UserError('Unsupported license version.');
  return payload;
}

/**
 * Recovers the content key from a verified payload. Version 2 (QR-only) licenses
 * need no license number; version 1 licenses need the one given with the license;
 * version 3 licenses need this installation's device keys.
 */
export function unwrapLicenseKey(payload: LicensePayload, licenseNumber?: string | null, device?: DeviceKeys | null): Buffer {
  if (payload.v === LICENSE_FORMAT_VERSION_DEVICE_KEY) {
    if (!device) throw new UserError('This license needs the device keys of the Learning Explorer it was issued for.');
    if (payload.t !== 'm' || !payload.b || !payload.x || !payload.d) throw new UserError('This license is damaged.');
    if (payload.d !== deviceKeyFingerprint(device.encPublic))
      throw new UserError('This license was issued for another installation of Learning Explorer (for example before it was reinstalled). Send a new purchase request from this device.');
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(device.encPrivate);
    let z: Buffer;
    try {
      z = ecdh.computeSecret(checkPoint(fromBase64url(payload.x)));
    } catch (e) {
      throw new UserError('This license is damaged.');
    }
    const key = deviceWrapKey(z, payload.lid, payload.b, payload.d);
    try {
      return decryptBuffer(fromBase64url(payload.w), key, licenseWrapAad(payload));
    } finally {
      z.fill(0);
      key.fill(0);
    }
  }
  let secret = QR_ONLY_WRAP_SECRET;
  if (licenseNeedsNumber(payload)) {
    if (!licenseNumber || !normalizeLicenseNumber(licenseNumber)) throw new UserError('This older license needs its license number. Enter the number you received with the QR code.');
    secret = licenseNumber;
  }
  return decryptBuffer(fromBase64url(payload.w), licenseWrapKey(secret, payload.lid, payload.b), licenseWrapAad(payload));
}


/* ---------------- learning score codes (shared/license.ts) ---------------- */

/** Builds an SLSPS1 score code (the first form; still accepted, used by tests). */
export function issueScoreCodeV1(payload: ScoreCodePayload, issuerKey: KeyObject, certificate: string): string {
  const c = readIssuerCertificate(certificate);
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  return SCORE_CODE_PREFIX + '.' + base64url(json) + '.' + base64url(sign(json, issuerKey)) + '.' + base64url(c.json) + '.' + base64url(c.signature);
}

/** A new SLSPS2 score code id (9 random bytes, 12 base64url characters). */
export function newScoreCodeId(): string {
  return base64url(randomBytes(9));
}

const SCORE_DIGITS_FOR_BYTES = [0, 3, 5, 8, 10, 13, 15];

/** SLSPS2 digits: groups of 6 bytes -> 15 digits, a last group of k bytes -> SCORE_DIGITS_FOR_BYTES[k]. */
export function scoreCodeBytesToDigits(bytes: Buffer): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 6) {
    const k = Math.min(6, bytes.length - i);
    let n = 0;
    for (let j = 0; j < k; j++) n = n * 256 + bytes[i + j];
    let s = String(n);
    while (s.length < SCORE_DIGITS_FOR_BYTES[k]) s = '0' + s;
    out += s;
  }
  return out;
}

/** Inverse of scoreCodeBytesToDigits; null when the digits cannot be such an encoding. */
export function scoreCodeDigitsToBytes(digits: string): Buffer | null {
  if (!/^[0-9]*$/.test(digits)) return null;
  const full = Math.floor(digits.length / 15);
  const rest = digits.length - full * 15;
  const lastBytes = SCORE_DIGITS_FOR_BYTES.indexOf(rest);
  if (lastBytes < 0 || lastBytes === 6) return null;
  const out = Buffer.alloc(full * 6 + lastBytes);
  let pos = 0;
  for (let g = 0; g <= full; g++) {
    const k = g < full ? 6 : lastBytes;
    if (!k) break;
    const n = Number(digits.substr(g * 15, SCORE_DIGITS_FOR_BYTES[k]));
    if (n >= Math.pow(256, k)) return null;
    let v = n;
    for (let j = k - 1; j >= 0; j--) {
      out[pos + j] = v % 256;
      v = Math.floor(v / 256);
    }
    pos += k;
  }
  return out;
}

/** DER ECDSA signature -> raw r||s (64 bytes). */
function derToRaw(der: Buffer): Buffer {
  const fail = () => new UserError('Unexpected signature format.');
  if (der[0] !== 0x30) throw fail();
  let p = der[1] & 0x80 ? 2 + (der[1] & 0x7f) : 2;
  const out = Buffer.alloc(64);
  for (let i = 0; i < 2; i++) {
    if (der[p] !== 0x02) throw fail();
    let len = der[p + 1];
    let start = p + 2;
    p = start + len;
    while (len > 32 && der[start] === 0) {
      start++;
      len--;
    }
    if (len > 32) throw fail();
    der.copy(out, i * 32 + 32 - len, start, start + len);
  }
  return out;
}

/** Raw r||s (64 bytes) -> DER ECDSA signature. */
function rawToDer(raw: Buffer): Buffer {
  const int = (b: Buffer) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v = b.slice(i);
    if (v[0] & 0x80) v = Buffer.concat([Buffer.from([0]), v]);
    return Buffer.concat([Buffer.from([0x02, v.length]), v]);
  };
  const body = Buffer.concat([int(raw.slice(0, 32)), int(raw.slice(32, 64))]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body]);
}

function u48(ms: number): Buffer {
  const b = Buffer.alloc(6);
  b.writeUIntBE(ms, 0, 6);
  return b;
}

function jsonString(s: string): string {
  return JSON.stringify(s);
}

/** The exact certificate JSON rebuilt from the SLSPS2 certificate fields. */
function scoreCertJson(v: number, id: string, iss: string, key: string, name: string, nb: string, na: string | null): Buffer {
  return Buffer.from(
    '{"v":' + v + ',"id":' + jsonString(id) + ',"iss":' + jsonString(iss) + ',"key":' + jsonString(key) + ',"name":' + jsonString(name) +
      ',"nb":' + jsonString(nb) + ',"na":' + (na === null ? 'null' : jsonString(na)) + ',"c":null}',
    'utf8'
  );
}

/** SLSPS2 certificate fields, or null when the certificate JSON cannot be rebuilt exactly from them. */
function compactCertificate(cert: IssuerCertificate, json: Buffer): Buffer | null {
  try {
    if (cert.v !== 1 || cert.c !== null || typeof cert.name !== 'string') return null;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(cert.id) || !/^[0-9a-f]{64}$/.test(cert.iss)) return null;
    const point = p256Point(Buffer.from(cert.key, 'base64'));
    const name = Buffer.from(cert.name, 'utf8');
    if (name.length > 255) return null;
    const nb = new Date(cert.nb).getTime();
    const na = cert.na ? new Date(cert.na).getTime() : null;
    if (isNaN(nb) || (na !== null && isNaN(na))) return null;
    const rebuilt = scoreCertJson(1, cert.id, cert.iss, p256Spki(point).toString('base64'), cert.name, new Date(nb).toISOString(), na === null ? null : new Date(na).toISOString());
    if (!rebuilt.equals(json)) return null;
    return Buffer.concat([
      Buffer.from([1]),
      Buffer.from(cert.id.replace(/-/g, ''), 'hex'),
      Buffer.from(cert.iss, 'hex'),
      point,
      Buffer.from([name.length]),
      name,
      u48(nb),
      Buffer.from([na === null ? 0 : 1]),
      na === null ? Buffer.alloc(0) : u48(na)
    ]);
  } catch (e) {
    return null;
  }
}

/** The signed SLSPS2 payload bytes. pts may exceed SCORE_CODE_MAX_POINTS only so tests can build such codes. */
function scorePayloadBytes(payload: ScoreCodePayload): Buffer {
  const id = /^[A-Za-z0-9_-]{12}$/.test(payload.id) ? fromBase64url(payload.id) : Buffer.alloc(0);
  if (id.length !== 9) throw new UserError('A score code id must be 12 base64url characters.');
  const m = /^HW-([0-9A-F]{12})$/.exec(String(payload.b || ''));
  if (!m) throw new UserError('A score code needs a device ID of HW- and 12 characters.');
  if (!(payload.pts >= 0 && payload.pts <= 0xffff) || Math.round(payload.pts) !== payload.pts) throw new UserError('Points do not fit a score code.');
  const issued = new Date(payload.i).getTime();
  if (isNaN(issued) || issued < 0) throw new UserError('The issue time is invalid.');
  const user = Buffer.from(payload.u || '', 'utf8');
  if (user.length > 255) throw new UserError('The username is too long for a score code.');
  const pts = Buffer.alloc(2);
  pts.writeUInt16BE(payload.pts, 0);
  return Buffer.concat([Buffer.from([SCORE_CODE_VERSION_COMPACT]), id, Buffer.from(m[1], 'hex'), pts, u48(issued), Buffer.from([user.length]), user]);
}

/**
 * Builds an SLSPS2 score code signed by the generator's issuer key, carrying its
 * certificate. payload.id must come from newScoreCodeId(); payload.v is ignored.
 */
export function issueScoreCode(payload: ScoreCodePayload, issuerKey: KeyObject, certificate: string): string {
  const c = readIssuerCertificate(certificate);
  const body = scorePayloadBytes(payload);
  const fields = compactCertificate(c.cert, c.json);
  const certPart = fields ? Buffer.concat([Buffer.from([0]), fields]) : Buffer.concat([Buffer.from([1, c.json.length >> 8, c.json.length & 0xff]), c.json]);
  const bytes = Buffer.concat([Buffer.from([SCORE_CODE_VERSION_COMPACT, body.length]), body, derToRaw(sign(body, issuerKey)), certPart, derToRaw(c.signature)]);
  return SCORE_CODE_PREFIX_COMPACT + '.' + scoreCodeBytesToDigits(bytes);
}

/** The QR segments of a score code: SLSPS2 codes use numeric mode for the digits. */
export function scoreCodeQrSegments(code: string): Array<{ data: string; mode: 'alphanumeric' | 'numeric' | 'byte' }> {
  const head = SCORE_CODE_PREFIX_COMPACT + '.';
  if (code.indexOf(head) === 0) return [{ data: head, mode: 'alphanumeric' }, { data: code.slice(head.length), mode: 'numeric' }];
  return [{ data: code, mode: 'byte' }];
}

/** Reads the SLSPS2 bytes (no signature checks). */
function readCompactScoreCode(digits: string): { body: Buffer; bodySig: Buffer; cert: IssuerCertificate; certJson: Buffer; certSig: Buffer } {
  const bytes = scoreCodeDigitsToBytes(digits);
  const damaged = () => new UserError('The score code is damaged.');
  if (!bytes || bytes.length < 2) throw damaged();
  if (bytes[0] !== SCORE_CODE_VERSION_COMPACT) throw new UserError('Unsupported learning score code.');
  let p = 2;
  const need = (n: number) => {
    if (p + n > bytes.length) throw damaged();
    const s = bytes.slice(p, p + n);
    p += n;
    return s;
  };
  const body = need(bytes[1]);
  const bodySig = need(64);
  const form = need(1)[0];
  let certJson: Buffer;
  if (form === 0) {
    const v = need(1)[0];
    const idHex = need(16).toString('hex');
    const id = idHex.slice(0, 8) + '-' + idHex.slice(8, 12) + '-' + idHex.slice(12, 16) + '-' + idHex.slice(16, 20) + '-' + idHex.slice(20);
    const iss = need(32).toString('hex');
    let key: string;
    try {
      key = p256Spki(need(65)).toString('base64');
    } catch (e) {
      throw damaged();
    }
    const name = need(need(1)[0]).toString('utf8');
    const nb = new Date(need(6).readUIntBE(0, 6)).toISOString();
    const hasNa = need(1)[0];
    if (hasNa > 1) throw damaged();
    const na = hasNa ? new Date(need(6).readUIntBE(0, 6)).toISOString() : null;
    certJson = scoreCertJson(v, id, iss, key, name, nb, na);
  } else if (form === 1) {
    const len = need(2).readUInt16BE(0);
    certJson = need(len);
  } else throw damaged();
  const certSig = need(64);
  if (p !== bytes.length) throw damaged();
  let cert: IssuerCertificate;
  try {
    cert = JSON.parse(certJson.toString('utf8')) as IssuerCertificate;
  } catch (e) {
    throw damaged();
  }
  return { body, bodySig, cert, certJson, certSig };
}

function readCompactScorePayload(body: Buffer): ScoreCodePayload {
  if (body.length < 25 || body[0] !== SCORE_CODE_VERSION_COMPACT) throw new UserError('Unsupported learning score code.');
  const ulen = body[24];
  if (body.length !== 25 + ulen) throw new UserError('The score code is damaged.');
  return {
    v: SCORE_CODE_VERSION_COMPACT,
    id: base64url(body.slice(1, 10)),
    b: 'HW-' + body.slice(10, 16).toString('hex').toUpperCase(),
    u: ulen ? body.slice(25).toString('utf8') : null,
    pts: body.readUInt16BE(16),
    i: new Date(body.readUIntBE(18, 6)).toISOString()
  };
}

/** Verifies an SLSPS2 (or older SLSPS1) score code against the trusted publisher keys; device and single use are checked by the caller. */
export function parseScoreCode(text: string, trusted: TrustedPublisherKey[], nowMs = Date.now()): { payload: ScoreCodePayload; issuer: IssuerCertificate } {
  const t = String(text || '').replace(/\s+/g, '');
  if (t.length > 6000) throw new UserError('This is not a learning score code.');
  let cert: IssuerCertificate;
  let certJson: Buffer;
  let certSig: Buffer;
  let body: Buffer;
  let bodySig: Buffer;
  const compact = t.indexOf(SCORE_CODE_PREFIX_COMPACT + '.') === 0;
  if (compact) {
    const c = readCompactScoreCode(t.slice(SCORE_CODE_PREFIX_COMPACT.length + 1));
    cert = c.cert;
    certJson = c.certJson;
    certSig = rawToDer(c.certSig);
    body = c.body;
    bodySig = rawToDer(c.bodySig);
  } else {
    const parts = t.split('.');
    if (parts.length !== 5 || parts[0] !== SCORE_CODE_PREFIX) throw new UserError('This is not a learning score code.');
    certJson = fromBase64url(parts[3]);
    try {
      cert = JSON.parse(certJson.toString('utf8')) as IssuerCertificate;
    } catch (e) {
      throw new UserError('This is not a learning score code.');
    }
    certSig = fromBase64url(parts[4]);
    body = fromBase64url(parts[1]);
    bodySig = fromBase64url(parts[2]);
  }
  const publisher = (trusted || []).filter((k) => cert && k.fingerprint === cert.iss)[0];
  if (!publisher || !verify(certJson, certSig, publisher.der)) throw new UserError('The score code was not issued by a trusted license generator.');
  checkCertificate(cert, nowMs);
  if (!verify(body, bodySig, Buffer.from(cert.key, 'base64'))) throw new UserError('The score code signature is invalid. It was changed or damaged.');
  let payload: ScoreCodePayload;
  if (compact) payload = readCompactScorePayload(body);
  else {
    try {
      payload = JSON.parse(body.toString('utf8')) as ScoreCodePayload;
    } catch (e) {
      throw new UserError('This is not a learning score code.');
    }
    if (!payload || payload.v !== SCORE_CODE_VERSION || typeof payload.id !== 'string' || typeof payload.b !== 'string') throw new UserError('Unsupported learning score code.');
  }
  if (typeof payload.pts !== 'number' || !isFinite(payload.pts) || payload.pts < 1 || payload.pts > SCORE_CODE_MAX_POINTS || Math.round(payload.pts) !== payload.pts) throw new UserError('The score code is damaged.');
  return { payload, issuer: cert };
}

/* ---------------- compact license QR codes (SLSP3, shared/license.ts) ---------------- */

/** Keys of license payloads and issuer certificates, stored as one byte. */
const CJ_KEYS = ['v', 'lid', 'c', 'p', 'k', 't', 'b', 'e', 'i', 'w', 'x', 'd', 'id', 'iss', 'key', 'name', 'nb', 'na'];
const CJ_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type CjValue = null | number | string | CjValue[];

function cjLen(n: number, max: number): Buffer {
  if (n > max) throw new Error('too long');
  return max > 255 ? Buffer.from([n >> 8, n & 255]) : Buffer.from([n]);
}

/** One JSON value as tagged bytes (shared/license.ts lists the tags). */
function cjEncodeValue(v: CjValue): Buffer {
  if (v === null) return Buffer.from([0]);
  if (typeof v === 'number') {
    if (!Number.isInteger(v) || v < 0 || v > 255) throw new Error('number');
    return Buffer.from([1, v]);
  }
  if (Array.isArray(v)) return Buffer.concat([Buffer.from([10]), cjLen(v.length, 255)].concat(v.map(cjEncodeValue)));
  if (typeof v !== 'string') throw new Error('type');
  if (CJ_UUID.test(v)) return Buffer.concat([Buffer.from([2]), Buffer.from(v.replace(/-/g, ''), 'hex')]);
  if (/^HW-[0-9A-F]{12}$/.test(v)) return Buffer.concat([Buffer.from([4]), Buffer.from(v.slice(3), 'hex')]);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)) {
    const ms = new Date(v).getTime();
    if (ms >= 0 && new Date(ms).toISOString() === v) return Buffer.concat([Buffer.from([3]), u48(ms)]);
  }
  if (/^[A-Za-z0-9+/]+=*$/.test(v)) {
    const b = Buffer.from(v, 'base64');
    if (b.toString('base64') === v) {
      try {
        const point = p256Point(b);
        return Buffer.concat([Buffer.from([8]), point]);
      } catch (e) {
        /* not a P-256 key */
      }
    }
  }
  if (/^([0-9a-f]{2})+$/.test(v) && v.length <= 510) return Buffer.concat([Buffer.from([5]), cjLen(v.length / 2, 255), Buffer.from(v, 'hex')]);
  if (/^[A-Za-z0-9_-]+$/.test(v)) {
    const b = fromBase64url(v);
    if (base64url(b) === v && b.length <= 255) return Buffer.concat([Buffer.from([6]), cjLen(b.length, 255), b]);
  }
  if (/^[A-Za-z0-9+/]+=*$/.test(v)) {
    const b = Buffer.from(v, 'base64');
    if (b.toString('base64') === v && b.length <= 255) return Buffer.concat([Buffer.from([7]), cjLen(b.length, 255), b]);
  }
  const s = Buffer.from(v, 'utf8');
  return Buffer.concat([Buffer.from([9]), cjLen(s.length, 65535), s]);
}

function cjEncodeObject(o: Record<string, CjValue>): Buffer {
  const keys = Object.keys(o);
  const parts: Buffer[] = [cjLen(keys.length, 255)];
  for (const k of keys) {
    const i = CJ_KEYS.indexOf(k);
    if (i >= 0) parts.push(Buffer.from([i]));
    else {
      const kb = Buffer.from(k, 'utf8');
      parts.push(Buffer.from([255]), cjLen(kb.length, 255), kb);
    }
    parts.push(cjEncodeValue(o[k]));
  }
  return Buffer.concat(parts);
}

class CjReader {
  p = 0;
  constructor(private b: Buffer) {}
  take(n: number): Buffer {
    if (n < 0 || this.p + n > this.b.length) throw new Error('short');
    const s = this.b.slice(this.p, this.p + n);
    this.p += n;
    return s;
  }
  u8(): number {
    return this.take(1)[0];
  }
  u16(): number {
    return this.take(2).readUInt16BE(0);
  }
  done(): boolean {
    return this.p === this.b.length;
  }
}

/** Decodes one tagged value straight to its JSON text. */
function cjDecodeValue(r: CjReader): string {
  const tag = r.u8();
  switch (tag) {
    case 0:
      return 'null';
    case 1:
      return String(r.u8());
    case 2: {
      const h = r.take(16).toString('hex');
      return JSON.stringify(h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20));
    }
    case 3:
      return JSON.stringify(new Date(r.take(6).readUIntBE(0, 6)).toISOString());
    case 4:
      return JSON.stringify('HW-' + r.take(6).toString('hex').toUpperCase());
    case 5:
      return JSON.stringify(r.take(r.u8()).toString('hex'));
    case 6:
      return JSON.stringify(base64url(r.take(r.u8())));
    case 7:
      return JSON.stringify(r.take(r.u8()).toString('base64'));
    case 8:
      return JSON.stringify(p256Spki(r.take(65)).toString('base64'));
    case 9:
      return JSON.stringify(r.take(r.u16()).toString('utf8'));
    case 10: {
      const n = r.u8();
      const items: string[] = [];
      for (let i = 0; i < n; i++) items.push(cjDecodeValue(r));
      return '[' + items.join(',') + ']';
    }
    default:
      throw new Error('tag');
  }
}

/** Decodes a tagged object to the exact JSON bytes it was made from. */
function cjDecodeObject(r: CjReader): Buffer {
  const n = r.u8();
  const items: string[] = [];
  for (let i = 0; i < n; i++) {
    const ki = r.u8();
    let key: string;
    if (ki === 255) key = r.take(r.u8()).toString('utf8');
    else if (ki < CJ_KEYS.length) key = CJ_KEYS[ki];
    else throw new Error('key');
    items.push(JSON.stringify(key) + ':' + cjDecodeValue(r));
  }
  return Buffer.from('{' + items.join(',') + '}', 'utf8');
}

/** Tagged form of exact JSON bytes, or null when the bytes would not be rebuilt identically. */
function cjCompact(json: Buffer): Buffer | null {
  try {
    const o = JSON.parse(json.toString('utf8')) as Record<string, CjValue>;
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    const bytes = cjEncodeObject(o);
    const r = new CjReader(bytes);
    const back = cjDecodeObject(r);
    return r.done() && back.equals(json) ? bytes : null;
  } catch (e) {
    return null;
  }
}

/**
 * The SLSP3 form of an SLSP1 or SLSP2 token: the same signed bytes in far fewer
 * QR modules. Returns the token unchanged when it cannot be packed exactly.
 */
export function compactLicenseToken(token: string): string {
  try {
    const parts = String(token || '').trim().split('.');
    const kind = parts[0] === LICENSE_QR_PREFIX && parts.length === 3 ? 1 : parts[0] === LICENSE_QR_PREFIX_DELEGATED && parts.length === 5 ? 2 : 0;
    if (!kind) return token;
    const payload = cjCompact(fromBase64url(parts[1]));
    if (!payload) return token;
    const out: Buffer[] = [Buffer.from([LICENSE_COMPACT_FORMAT, kind]), payload, derToRaw(fromBase64url(parts[2]))];
    if (kind === 2) {
      const cert = cjCompact(fromBase64url(parts[3]));
      if (!cert) return token;
      out.push(cert, derToRaw(fromBase64url(parts[4])));
    }
    const compact = LICENSE_QR_PREFIX_COMPACT + '.' + scoreCodeBytesToDigits(Buffer.concat(out));
    return expandLicenseToken(compact) === parts.join('.') ? compact : token;
  } catch (e) {
    return token;
  }
}

/** Turns an SLSP3 token back into its SLSP1 / SLSP2 text; other text is only trimmed. */
export function expandLicenseToken(text: string): string {
  const t = String(text || '').trim();
  const head = LICENSE_QR_PREFIX_COMPACT + '.';
  if (t.indexOf(head) !== 0) return t;
  const damaged = () => new UserError('The license QR code is damaged. Scan it again or ask for a new one.');
  const bytes = scoreCodeDigitsToBytes(t.slice(head.length).replace(/\s+/g, ''));
  if (!bytes || bytes.length < 2) throw damaged();
  if (bytes[0] !== LICENSE_COMPACT_FORMAT || (bytes[1] !== 1 && bytes[1] !== 2)) throw new UserError('Unsupported license version.');
  try {
    const r = new CjReader(bytes.slice(2));
    const json = cjDecodeObject(r);
    const sig = rawToDer(r.take(64));
    if (bytes[1] === 1) {
      if (!r.done()) throw new Error('extra');
      return LICENSE_QR_PREFIX + '.' + base64url(json) + '.' + base64url(sig);
    }
    const cert = cjDecodeObject(r);
    const certSig = rawToDer(r.take(64));
    if (!r.done()) throw new Error('extra');
    return LICENSE_QR_PREFIX_DELEGATED + '.' + base64url(json) + '.' + base64url(sig) + '.' + base64url(cert) + '.' + base64url(certSig);
  } catch (e) {
    throw damaged();
  }
}

/** QR segments for a license token: SLSP3 digits in numeric mode (compacted here when possible). */
export function licenseQrSegments(token: string): Array<{ data: string; mode: 'alphanumeric' | 'numeric' | 'byte' }> {
  const c = compactLicenseToken(token);
  const head = LICENSE_QR_PREFIX_COMPACT + '.';
  if (c.indexOf(head) === 0) return [{ data: head, mode: 'alphanumeric' }, { data: c.slice(head.length), mode: 'numeric' }];
  return [{ data: c, mode: 'byte' }];
}
