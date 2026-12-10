/**
 * Course catalog file (.pcs): the QR License Number Generator exports the
 * summary of its registered course packages; Learning Explorer imports it,
 * shows the courses and imports the .pau files the student chooses (from the
 * folder of the .pcs file).
 *
 * The file is signed by the generator's issuer key (ECDSA P-256, SHA-256,
 * DER signature over the UTF-8 JSON bytes of the body). The body travels as
 * Base64 of exactly those bytes, so every platform (also the Android app,
 * whose JSON library cannot reproduce JavaScript's JSON.stringify) checks
 * the signature without re-encoding anything. Importing it makes Learning
 * Explorer trust that generator: its licenses, score codes and status files
 * are then accepted for the packages the catalog lists, although the packages
 * themselves are signed by the Problem Editor's publisher key.
 *
 * Identical copy in QR_license_generator/shared and windows_learning_browser/shared.
 */

export const CATALOG_FORMAT = 'slsp-course-catalog';
export const CATALOG_FORMAT_VERSION = 1;
export const CATALOG_EXTENSION = '.pcs';
export const MAX_CATALOG_BYTES = 4 * 1024 * 1024;

export interface CatalogCourse {
  packageId: string;
  courseId: string;
  title: string;
  code: string;
  version: number;
  versionLabel: string;
  /** File name of the .pau (looked up next to the .pcs file). */
  fileName: string;
  size: number;
  /** Hex SHA-256 of the package header bytes: binds the entry to exactly that .pau file. */
  headerSha256: string;
  /** Hex SHA-256 fingerprint of the Problem Editor publisher key that signed the package. */
  publisherFingerprint: string;
  price: number | null;
  currency: string;
}

export interface CatalogBody {
  format: typeof CATALOG_FORMAT;
  formatVersion: number;
  /** Organization name of the generator. */
  issuerName: string;
  /** Base64 SPKI DER of the generator's ECDSA P-256 issuer public key. */
  issuerKey: string;
  /** Hex SHA-256 of the issuer key DER. */
  issuerFingerprint: string;
  createdAt: string;
  courses: CatalogCourse[];
}

export interface CatalogFile {
  format: typeof CATALOG_FORMAT;
  formatVersion: number;
  /** Base64 of the UTF-8 JSON of CatalogBody: the signed bytes. */
  body: string;
  /** Base64 DER ECDSA signature over the body bytes. */
  signature: string;
}

/** Writes a signed course list (the signer is a callback so this file stays free of Node crypto). */
export function makeCatalogFile(body: CatalogBody, sign: (bytes: Buffer) => Buffer): CatalogFile {
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  return { format: CATALOG_FORMAT, formatVersion: CATALOG_FORMAT_VERSION, body: bytes.toString('base64'), signature: sign(bytes).toString('base64') };
}

/**
 * The signed bytes and the parsed body of a course list file, or null when the
 * file is not a course list. Lists from the first build carried the body as
 * an object signed over JSON.stringify(body); they are still read here.
 */
export function readCatalogFile(f: unknown): { bytes: Buffer; body: CatalogBody; signature: string } | null {
  const o = f as { body?: unknown; signature?: unknown } | null;
  if (!o || typeof o !== 'object' || typeof o.signature !== 'string') return null;
  let bytes: Buffer;
  if (typeof o.body === 'string') bytes = Buffer.from(o.body, 'base64');
  else if (o.body && typeof o.body === 'object') bytes = Buffer.from(JSON.stringify(o.body), 'utf8');
  else return null;
  let body: CatalogBody;
  try {
    body = JSON.parse(bytes.toString('utf8')) as CatalogBody;
  } catch (e) {
    return null;
  }
  if (!body || body.format !== CATALOG_FORMAT) return null;
  return { bytes, body, signature: o.signature };
}
