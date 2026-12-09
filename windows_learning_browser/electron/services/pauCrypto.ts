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
  normalizeLicenseNumber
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
  const t = String(text || '').trim();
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
  const parts = text.trim().split('.');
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
