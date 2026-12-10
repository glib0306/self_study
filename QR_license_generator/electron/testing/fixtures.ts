/**
 * Test fixtures for the self-test: plays the Problem Editor's part with the
 * same formats and primitives (shared/pau.ts, shared/license.ts): a publisher
 * key, signed and encrypted .pau packages with .paukey escrow files for this
 * generator's RSA key, and the issuer certificate for its link request.
 */
import { constants as cryptoConstants, createPublicKey, generateKeyPairSync, KeyObject, publicEncrypt } from 'crypto';
import * as fs from 'fs';
import * as zlib from 'zlib';
import { IssuerCertificateFile, IssuerLinkRequest } from '../../shared/license';
import { SignedSyncFile, SYNC_FILE_FORMAT, SYNC_FILE_VERSION, SyncChange, SyncFile, SyncPlatform } from '../../shared/syncfile';
import { PRODUCT_ESCROW_FINGERPRINT, PRODUCT_ESCROW_PUBLIC_KEY } from '../services/productKey';
import { aadFor, PAU_ENTRIES, PAU_KEY_EXTENSION, PAU_KEY_WRAP_ALGORITHM, PauCourseDocument, PauEntryInfo, PauHeader, PauKeyEscrow } from '../../shared/pau';
import { base64url, newId } from '../util/common';
import {
  buildPurchaseRequest,
  DeviceKeys,
  encryptBuffer,
  generateDeviceKeys,
  issueIssuerCertificate,
  newContentKey,
  sha256Hex,
  sign,
  signWithDevice,
  writeContainer
} from '../services/pauCrypto';

export interface Publisher {
  privateKey: KeyObject;
  publicDer: Buffer;
  fingerprint: string;
}

export function makePublisher(): Publisher {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicDer = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  return { privateKey, publicDer, fingerprint: sha256Hex(publicDer) };
}

export function sampleDoc(courseId: string, title: string, versionLabel: string): PauCourseDocument {
  const now = new Date().toISOString();
  return {
    formatVersion: 1,
    course: { id: courseId, code: title.split(' ').map((w) => w[0]).join('').toUpperCase() + '-101', title, description: 'Test course', author: 'Education Center', objectives: [], language: 'en', coverAssetId: null, versionLabel, publishedAt: now },
    categories: [],
    chapters: [{ id: newId(), title: 'Getting Started', position: 0, sections: [{ id: newId(), title: 'Introduction', position: 0, doc: { type: 'doc', content: [] }, tags: [], materials: [], questions: [] }] }],
    assessments: [],
    assets: []
  } as unknown as PauCourseDocument;
}

export interface BuiltPackage {
  file: string;
  header: PauHeader;
  headerBytes: Buffer;
  cek: Buffer;
}

/** Writes a .pau package: escrow 'product' puts the content key in the header (the editor's way); a PEM writes a legacy .paukey. */
export async function writePackage(
  file: string,
  doc: PauCourseDocument,
  version: number,
  publisher: Publisher,
  escrowPem: string | null | 'product' | { organizationKeyDer: Buffer }
): Promise<BuiltPackage> {
  const cek = newContentKey();
  const courseId = doc.course.id;
  const json = Buffer.from(JSON.stringify(doc), 'utf8');
  const course = encryptBuffer(zlib.deflateRawSync(json), cek, aadFor(courseId, version, PAU_ENTRIES.course));
  const entries: PauEntryInfo[] = [{ path: PAU_ENTRIES.course, kind: 'course', assetId: null, plainSize: json.length, compression: 'deflate', sha256: sha256Hex(course) }];
  const header: PauHeader = {
    format: 'pau',
    formatVersion: 1,
    packageId: newId(),
    createdAt: new Date().toISOString(),
    generator: 'Problem Editor (test fixture)',
    course: { id: courseId, title: doc.course.title, version },
    encryption: { algorithm: 'AES-256-GCM', keyId: newId() },
    publisher: { algorithm: 'ECDSA-P256-SHA256', keyFingerprint: publisher.fingerprint, publicKey: publisher.publicDer.toString('base64') },
    entries
  };
  if (escrowPem === 'product') {
    // Like the Problem Editor today: the content key travels in the header, wrapped for the product key.
    header.escrow = {
      algorithm: PAU_KEY_WRAP_ALGORITHM,
      recipientFingerprint: PRODUCT_ESCROW_FINGERPRINT,
      wrappedKey: publicEncrypt({ key: createPublicKey(PRODUCT_ESCROW_PUBLIC_KEY), padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, cek).toString('base64')
    };
    escrowPem = null;
  } else if (escrowPem && typeof escrowPem === 'object') {
    // An editor with an organisation key (Settings > Organisation key): wrapped only for that key.
    const der = escrowPem.organizationKeyDer;
    header.escrow = {
      algorithm: PAU_KEY_WRAP_ALGORITHM,
      recipientFingerprint: sha256Hex(der),
      wrappedKey: publicEncrypt({ key: createPublicKey({ key: der, format: 'der', type: 'spki' }), padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, cek).toString('base64')
    };
    escrowPem = null;
  }
  const headerBytes = Buffer.from(JSON.stringify(header, null, 2), 'utf8');
  await writeContainer(file, [
    { path: PAU_ENTRIES.header, data: headerBytes },
    { path: PAU_ENTRIES.signature, data: sign(headerBytes, publisher.privateKey) },
    { path: PAU_ENTRIES.course, data: course }
  ]);
  if (typeof escrowPem === 'string') writeEscrow(file.replace(/\.pau$/, PAU_KEY_EXTENSION), escrowPem, header, headerBytes, cek, publisher);
  return { file, header, headerBytes, cek };
}

/** The editor's key escrow file (packages.ts writeEscrow). */
export function writeEscrow(file: string, escrowPem: string, header: PauHeader, headerBytes: Buffer, cek: Buffer, publisher: Publisher): void {
  const key = createPublicKey(escrowPem);
  const der = key.export({ type: 'spki', format: 'der' }) as Buffer;
  const body: Omit<PauKeyEscrow, 'signature'> = {
    format: 'paukey',
    formatVersion: 1,
    packageId: header.packageId,
    courseId: header.course.id,
    courseVersion: header.course.version,
    keyId: header.encryption.keyId,
    createdAt: new Date().toISOString(),
    wrap: { algorithm: 'RSA-OAEP-SHA256', recipientFingerprint: sha256Hex(der) },
    wrappedKey: publicEncrypt({ key, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, cek).toString('base64'),
    headerSha256: sha256Hex(headerBytes),
    publisherFingerprint: publisher.fingerprint
  };
  const signature = sign(Buffer.from(JSON.stringify(body), 'utf8'), publisher.privateKey).toString('base64');
  fs.writeFileSync(file, JSON.stringify(Object.assign({}, body, { signature }), null, 2), 'utf8');
}

/** What the editor's "Link generator..." does with a link request. */
export function certificateFor(req: IssuerLinkRequest, publisher: Publisher, opts: { validUntil?: string | null; courses?: string[] | null; issuerKey?: string } = {}): IssuerCertificateFile {
  const escrowDer = createPublicKey(req.escrowKey).export({ type: 'spki', format: 'der' }) as Buffer;
  const certificate = issueIssuerCertificate(
    {
      v: 1,
      id: newId(),
      iss: publisher.fingerprint,
      key: opts.issuerKey || req.issuerKey,
      name: req.name,
      nb: new Date(Date.now() - 60000).toISOString(),
      na: opts.validUntil === undefined ? new Date(Date.now() + 3 * 365 * 86400000).toISOString() : opts.validUntil,
      c: opts.courses || null
    },
    publisher.privateKey
  );
  return { format: 'slsp-issuer-certificate', formatVersion: 1, certificate, publisherKey: publisher.publicDer.toString('base64'), publisherFingerprint: publisher.fingerprint, escrowFingerprint: sha256Hex(escrowDer) };
}

/* ---------------- Learning Explorer sync files (shared/syncfile.ts) ---------------- */

/** Builds a .slspsync file as a Learning Explorer's outbox export writes it. */
export function syncFile(deviceId: string, platform: SyncPlatform, deviceName: string, changes: Array<Omit<SyncChange, 'createdAt'> & { createdAt?: string }>): SyncFile {
  return {
    format: SYNC_FILE_FORMAT,
    formatVersion: SYNC_FILE_VERSION,
    platform,
    deviceId,
    deviceName,
    appVersion: '1.0.0',
    exportedAt: new Date().toISOString(),
    changes: changes.map((c) => Object.assign({ createdAt: new Date().toISOString() }, c) as SyncChange)
  };
}

/** The text of a .slspsync file: the signed envelope a Learning Explorer writes (SignedSyncFile). */
export function signSyncFile(file: SyncFile, keys: DeviceKeys): string {
  const body = Buffer.from(JSON.stringify(file), 'utf8');
  const envelope: SignedSyncFile = {
    format: SYNC_FILE_FORMAT,
    formatVersion: SYNC_FILE_VERSION,
    deviceId: file.deviceId,
    deviceKey: base64url(keys.signPublic),
    body: base64url(body),
    signature: base64url(signWithDevice(body, keys))
  };
  return JSON.stringify(envelope);
}

/** A Learning Explorer installation for the tests: its device keys and a purchase request builder (SLSP-REQ2). */
export interface TestDevice {
  deviceId: string;
  keys: DeviceKeys;
  request(header: PauHeader, rebindLicenseId?: string | null): string;
}

export function makeDevice(deviceId: string, keys: DeviceKeys = generateDeviceKeys()): TestDevice {
  return {
    deviceId,
    keys,
    request: (header, rebindLicenseId) =>
      buildPurchaseRequest({ courseId: header.course.id, packageId: header.packageId, machineId: deviceId, courseTitle: header.course.title, rebindLicenseId: rebindLicenseId || null }, keys)
  };
}

export interface SyncFixture {
  file: SyncFile;
  studentId: string;
  username: string;
  sectionIds: string[];
  attemptId: string;
  scoreEventIds: string[];
}

/**
 * One file with every entity, using the payload shapes of the Android outbox
 * (Accounts.profile, Licenses.activate/remove, Learning.recordProgress,
 * Exams.record, ScoreEngine.insert): a student registers, activates the
 * license, works through two sections, submits an assessment and earns
 * learning-score points; then a second license is removed from the device.
 */
export function fullSyncFixture(o: { deviceId: string; licenseId: string; courseId: string; packageId: string; otherLicenseId: string; otherCourseId: string; firstChangeId: number }): SyncFixture {
  const studentId = newId();
  const username = 'alice.c';
  const sectionIds = [newId(), newId()];
  const attemptId = newId();
  const scoreEventIds = [newId(), newId()];
  const t = (minutes: number) => new Date(Date.now() - 3600000 + minutes * 60000).toISOString();
  let id = o.firstChangeId;
  const file = syncFile(o.deviceId, 'android', 'Alice phone', [
    { changeId: id++, entity: 'student', entityId: studentId, op: 'create', payload: { id: studentId, username, displayName: 'Alice C.', updatedAt: t(0) }, studentId, createdAt: t(0) },
    {
      changeId: id++,
      entity: 'license',
      entityId: o.licenseId,
      op: 'activate',
      payload: { courseId: o.courseId, packageId: o.packageId, deviceId: o.deviceId, type: 'm', activatedAt: t(1) },
      studentId,
      createdAt: t(1)
    },
    { changeId: id++, entity: 'progress', entityId: studentId + ':' + sectionIds[0], op: 'upsert', payload: { courseId: o.courseId, sectionId: sectionIds[0], status: 'in_progress', completedAt: null }, studentId, createdAt: t(2) },
    { changeId: id++, entity: 'progress', entityId: studentId + ':' + sectionIds[1], op: 'upsert', payload: { courseId: o.courseId, sectionId: sectionIds[1], status: 'completed', completedAt: t(10) }, studentId, createdAt: t(10) },
    {
      changeId: id++,
      entity: 'result',
      entityId: attemptId,
      op: 'create',
      payload: {
        studentId: o.deviceId + ':' + username,
        studentName: 'Alice C.',
        courseId: o.courseId,
        courseTitle: 'Computer Programming',
        assessmentId: 'exam-1',
        assessmentTitle: 'Chapter 1 Quiz',
        score: 8,
        totalScore: 10,
        percent: 80,
        passed: true,
        categoryScores: [{ categoryName: 'Basics', percent: 80 }],
        questionFractions: { q1: 1, q2: 0.5 },
        takenAt: t(12)
      },
      studentId,
      createdAt: t(12)
    },
    { changeId: id++, entity: 'score', entityId: scoreEventIds[0], op: 'create', payload: { seq: 1, kind: 'start', delta: 10, balance: 10, courseId: null, refId: null, description: 'Welcome', at: t(0) }, studentId, createdAt: t(0) },
    { changeId: id++, entity: 'score', entityId: scoreEventIds[1], op: 'create', payload: { seq: 2, kind: 'exam', delta: 15, balance: 25, courseId: o.courseId, refId: attemptId, description: 'Passed Chapter 1 Quiz', at: t(12) }, studentId, createdAt: t(12) },
    { changeId: id++, entity: 'license', entityId: o.otherLicenseId, op: 'deactivate', payload: { courseId: o.otherCourseId, deviceId: o.deviceId }, studentId, createdAt: t(20) }
  ]);
  return { file, studentId, username, sectionIds, attemptId, scoreEventIds };
}
