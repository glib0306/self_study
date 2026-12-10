/**
 * .pau encrypted course package, format version 1 (SRS 5).
 *
 * This file is the normative definition of the format. The Problem Editor
 * writes it; the Windows and Android Learning Browsers read it.
 *
 * Container: a ZIP archive with these entries
 *
 *   header.json             UTF-8 JSON, PauHeader (plaintext, not secret)
 *   header.sig              ECDSA P-256 / SHA-256 signature (DER) over the exact bytes of header.json
 *   content/course.bin      encrypted PauCourseDocument (JSON, deflate-compressed before encryption)
 *   content/assets/<id>.bin encrypted asset bytes (not compressed)
 *
 * Encrypted entry layout: iv (12 bytes) || ciphertext || GCM tag (16 bytes)
 * Cipher: AES-256-GCM with the course content key (CEK), a fresh random IV per entry and
 * AAD = aadFor(courseId, version, entryPath), which binds every entry to its
 * package and path so entries cannot be swapped between packages.
 *
 * Integrity: header.json lists the SHA-256 of every stored encrypted entry and is
 * signed by the publisher key. A reader verifies, in order:
 *   1. header.sig against a trusted publisher public key,
 *   2. SHA-256 of each entry against header.json,
 *   3. the GCM tag while decrypting.
 *
 * Key management: the CEK is never stored in the package. It reaches an
 * authorised device in one of two ways:
 *  - QR license (offline): the CEK travels inside a signed QR license token,
 *    encrypted with a key derived from the license number (see shared/license.ts).
 *  - License server (online): the editor writes a key-escrow file
 *    (<name>.paukey, PauKeyEscrow) with the CEK wrapped by RSA-OAEP (SHA-256) for
 *    the license server's public key; the server delivers it after verification.
 */

import { Assessment, AssessmentCategory, Asset, Material, Question, RichDoc } from './domain';

export const PAU_FORMAT = 'pau';
export const PAU_FORMAT_VERSION = 1;
export const PAU_EXTENSION = '.pau';
export const PAU_KEY_EXTENSION = '.paukey';

export const PAU_ENTRIES = {
  header: 'header.json',
  signature: 'header.sig',
  course: 'content/course.bin',
  assetPrefix: 'content/assets/'
};

export const PAU_CIPHER = 'AES-256-GCM';
export const PAU_SIGNATURE_ALGORITHM = 'ECDSA-P256-SHA256';
export const PAU_KEY_WRAP_ALGORITHM = 'RSA-OAEP-SHA256';
export const PAU_IV_BYTES = 12;
export const PAU_TAG_BYTES = 16;
export const PAU_KEY_BYTES = 32;

export function aadFor(courseId: string, version: number, entryPath: string): string {
  return 'pau/' + PAU_FORMAT_VERSION + '|' + courseId + '|' + version + '|' + entryPath;
}

export interface PauEntryInfo {
  path: string;
  kind: 'course' | 'asset';
  assetId: string | null;
  /** Size of the plaintext before compression/encryption. */
  plainSize: number;
  compression: 'deflate' | 'none';
  /** Hex SHA-256 of the stored (encrypted) bytes. */
  sha256: string;
}

export interface PauHeader {
  format: typeof PAU_FORMAT;
  formatVersion: number;
  /** Unique per exported file. */
  packageId: string;
  createdAt: string;
  generator: string;
  course: {
    id: string;
    title: string;
    version: number;
  };
  encryption: {
    algorithm: typeof PAU_CIPHER;
    /** Identifies the CEK; the license server looks the key up by this id. */
    keyId: string;
  };
  publisher: {
    algorithm: typeof PAU_SIGNATURE_ALGORITHM;
    /** Hex SHA-256 of the SPKI DER public key. */
    keyFingerprint: string;
    /** Base64 SPKI DER public key (readers must check it against a trusted list). */
    publicKey: string;
  };
  /**
   * The content key wrapped (RSA-OAEP SHA-256) for the built-in key of the QR
   * License Number Generator product, so the generator imports the .pau
   * directly. Covered by the header signature. Missing in older packages.
   */
  escrow?: {
    algorithm: typeof PAU_KEY_WRAP_ALGORITHM;
    recipientFingerprint: string;
    wrappedKey: string;
  };
  entries: PauEntryInfo[];
}

export interface PauKeyEscrow {
  format: 'paukey';
  formatVersion: number;
  packageId: string;
  courseId: string;
  courseVersion: number;
  keyId: string;
  createdAt: string;
  wrap: {
    algorithm: typeof PAU_KEY_WRAP_ALGORITHM;
    /** Hex SHA-256 of the license server's SPKI DER public key. */
    recipientFingerprint: string;
  };
  /** Base64 RSA-OAEP ciphertext of the 32-byte CEK. */
  wrappedKey: string;
  /** Hex SHA-256 of header.json in the matching package. */
  headerSha256: string;
  publisherFingerprint: string;
  /** Base64 publisher signature over this object without the signature field (canonical JSON). */
  signature: string;
}

/** Decrypted content of content/course.bin. */
export interface PauCourseDocument {
  formatVersion: number;
  course: {
    id: string;
    code: string;
    title: string;
    description: string;
    author: string;
    objectives: string[];
    language: string;
    coverAssetId: string | null;
    versionLabel: string;
    publishedAt: string | null;
  };
  /** Categories referenced by questions or assessments in this package. */
  categories: AssessmentCategory[];
  chapters: PauChapter[];
  assessments: Assessment[];
  /** Metadata of every asset stored under content/assets/. */
  assets: Asset[];
}

export interface PauChapter {
  id: string;
  title: string;
  position: number;
  sections: PauSection[];
}

export interface PauSection {
  id: string;
  title: string;
  position: number;
  doc: RichDoc;
  tags: string[];
  materials: Material[];
  questions: Question[];
}
