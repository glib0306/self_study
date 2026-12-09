/**
 * Offline synchronisation by file exchange (SRS 7.4, 8.4 "track license
 * usage", "revoke licenses"). There is no backend server: every application
 * keeps its own SQLite database and data moves between them as files, e.g.
 * on a USB stick or through the "walbong" folder on Android phones.
 *
 *   Learning Explorer (Windows/Android)  --  .slspsync  -->  QR License Generator
 *       student profiles, license activations, progress, results, score events
 *
 *   QR License Generator  --  .slspstatus  -->  Learning Explorer (Windows/Android)
 *       status of licenses (revoked / deactivated / active again), signed
 *
 * This file is normative and is copied byte for byte into
 * windows_learning_browser/shared and QR_license_generator/shared; the Android
 * app (data/SyncFiles.java) implements the same rules.
 *
 * Conflict rules:
 *  - Changes are applied at most once per device: (deviceId, changeId) where
 *    changeId is the device's outbox row id. Importing the same file twice, or
 *    overlapping files, is harmless.
 *  - student:  last writer wins by payload.updatedAt; a student id belongs to
 *              the device that first reported it (others are rejected).
 *  - license:  device reports (activate/deactivate) are recorded as usage; they
 *              never change the license status in the generator, which stays
 *              authoritative.
 *  - progress: per student and section, monotonic: completed > in_progress >
 *              not_started; the earliest completedAt is kept.
 *  - result:   immutable, keyed by attempt id; repeats are ignored.
 *  - score:    append-only, keyed by event id; the current balance is the
 *              balance of the student's event with the highest seq.
 *  - Status file: a device applies an entry only when it is newer (updatedAt)
 *    than the entry it already applied for that license, so an older file
 *    never undoes a newer revocation.
 */

/* ---------------- device -> generator ---------------- */

export const SYNC_FILE_FORMAT = 'slsp-sync';
export const SYNC_FILE_EXTENSION = '.slspsync';
/**
 * Version 2: signed envelope (SignedSyncFile). Version 1 files (unsigned, from
 * older Learning Explorers) are rejected by the generator.
 */
export const SYNC_FILE_VERSION = 2;

export type SyncEntity = 'student' | 'license' | 'progress' | 'result' | 'score';
export const SYNC_ENTITIES: SyncEntity[] = ['student', 'license', 'progress', 'result', 'score'];
export const SYNC_OPS: Record<SyncEntity, string[]> = {
  student: ['create', 'update', 'delete'],
  license: ['activate', 'deactivate'],
  progress: ['upsert'],
  result: ['create'],
  score: ['create']
};
export type SyncPlatform = 'windows' | 'android';

/**
 * One outbox row. Payload shapes (all strings ISO-8601 where they are times):
 *  student  create/update: { id, username, displayName, updatedAt }; delete: {}
 *  license  activate: { courseId, packageId, deviceId, type ('m'|'f'), activatedAt }
 *           deactivate: { courseId, deviceId }
 *           entityId = license id (never the license number or a key)
 *  progress upsert: { courseId, sectionId, status ('not_started'|'in_progress'|'completed'), completedAt|null }
 *           entityId = studentId + ':' + sectionId
 *  result   create: { studentId (deviceId:username), studentName, courseId, courseTitle, assessmentId,
 *           assessmentTitle, score, totalScore, percent, passed, categoryScores, questionFractions, takenAt }
 *           entityId = attempt id
 *  score    create: { seq, kind, delta, balance, courseId|null, refId|null, description, at }
 *           entityId = event id
 */
export interface SyncChange {
  changeId: number;
  entity: SyncEntity;
  entityId: string;
  op: string;
  payload: Record<string, unknown>;
  studentId: string | null;
  createdAt: string;
}

export interface SyncFile {
  format: typeof SYNC_FILE_FORMAT;
  formatVersion: number;
  platform: SyncPlatform;
  /** The device's privacy-preserving ID (HW-...). */
  deviceId: string;
  /** Free text shown to the administrator (computer or phone name). */
  deviceName: string;
  appVersion: string;
  exportedAt: string;
  changes: SyncChange[];
}

/**
 * What is written to disk. body = base64url of the UTF-8 JSON of the SyncFile
 * (formatVersion 2); signature = ECDSA P-256 / SHA-256 (DER, base64url) over
 * the exact decoded body bytes, made with the device signing key whose public
 * point (base64url, 65 bytes) is deviceKey (shared/license.ts "Device keys").
 *
 * The generator accepts the file only when the signature verifies, deviceId
 * equals the body's deviceId, and deviceKey is the signing key it registered
 * for that device (from a purchase request or the device's first sync file).
 * A device whose key changed (reinstalled app) is refused until the
 * administrator resets its keys.
 */
export interface SignedSyncFile {
  format: typeof SYNC_FILE_FORMAT;
  formatVersion: number;
  deviceId: string;
  deviceKey: string;
  body: string;
  signature: string;
}

/** File name suggested when exporting, e.g. "HW-9C4A2E7B1D8F-20261208-1530.slspsync". */
export function syncFileName(deviceId: string, at: Date): string {
  const p = (n: number) => (n < 10 ? '0' : '') + n;
  return deviceId + '-' + at.getFullYear() + p(at.getMonth() + 1) + p(at.getDate()) + '-' + p(at.getHours()) + p(at.getMinutes()) + SYNC_FILE_EXTENSION;
}

export const MAX_SYNC_FILE_BYTES = 64 * 1024 * 1024;

/* ---------------- generator -> devices ---------------- */

export const STATUS_FILE_FORMAT = 'slsp-license-status';
export const STATUS_FILE_EXTENSION = '.slspstatus';
export const STATUS_FILE_VERSION = 1;

export type StatusFileLicenseStatus = 'issued' | 'activated' | 'deactivated' | 'revoked';

export interface StatusFileEntry {
  licenseId: string;
  courseId: string;
  status: StatusFileLicenseStatus;
  validUntil: string | null;
  reason: string;
  /** When the generator last changed this license; newer entries win on the device. */
  updatedAt: string;
}

/** The signed content (UTF-8 JSON, then base64url in StatusFile.body). */
export interface StatusFileBody {
  issuedAt: string;
  /** Name of the generator installation (its issuer certificate name). */
  issuer: string;
  licenses: StatusFileEntry[];
}

/**
 * Envelope. signature = ECDSA-P256-SHA256 (DER, base64) over the exact bytes of
 * base64url-decoded body, made with the generator's issuer key; certificate is
 * its SLSPC1 issuer certificate. A device accepts the file only when the
 * certificate verifies with a publisher key it trusts (as for SLSP2 licenses)
 * and the signature verifies with the certificate's key. Entries for courses
 * outside the certificate's course scope (cert.c, when set) are ignored.
 */
export interface StatusFile {
  format: typeof STATUS_FILE_FORMAT;
  formatVersion: number;
  certificate: string;
  body: string;
  signature: string;
}

/** A status that blocks the course on the device. */
export function statusBlocks(status: string | null | undefined): boolean {
  return status === 'revoked' || status === 'deactivated';
}
