/**
 * Offline QR course license, format version 1 (SRS 6.5, 6.6, 8.3).
 *
 * QR text:   SLSP1.<base64url(payload JSON)>.<base64url(signature)>
 * Signature: ECDSA P-256 / SHA-256 (DER) by the publisher key over the exact
 *            bytes of the payload JSON. The same publisher key signs .pau headers.
 *
 * The content key (CEK) inside the QR code is encrypted with AES-256-GCM.
 *   - Payload version 3 (device-bound licenses, issued from a signed purchase
 *     request): the key is encrypted to the requesting installation's device
 *     encryption key (ECDH P-256 + HKDF, see "Device keys" below). Scanning the
 *     QR code activates it, but only on that installation.
 * For versions 1 and 2 the wrapping key is derived with scrypt and bound to the
 * license id and machine identifier:
 *   - Payload version 2 (QR-only, issued by default): the scrypt secret is the
 *     fixed QR_ONLY_WRAP_SECRET, so scanning the QR code activates the license
 *     without typing anything. The license number stays a reference for records
 *     and support. Protection comes from the signature, the course/package
 *     checks, the device binding (machine_bound) and the expiry date.
 *   - Payload version 1 (older licenses): the scrypt secret is the license
 *     number, which the purchaser received separately and must type once.
 * The Learning Browser:
 *   1. verifies the signature with the trusted publisher key,
 *   2. checks courseId / packageId / keyId against the imported .pau header,
 *   3. checks bindId against its own machine identifier (machine_bound licenses),
 *   4. checks validUntil,
 *   5. derives the wrapping key (version 1: asks for the license number) and
 *      decrypts the CEK.
 */

export const LICENSE_QR_PREFIX = 'SLSP1';
export const LICENSE_FORMAT_VERSION = 1;
/** QR-only payload version: no license number is needed to unlock the content key. */
export const LICENSE_FORMAT_VERSION_QR_ONLY = 2;
/** Device-key payload version: the content key is encrypted to the requesting installation's device key. */
export const LICENSE_FORMAT_VERSION_DEVICE_KEY = 3;
export const LICENSE_SUPPORTED_VERSIONS: number[] = [LICENSE_FORMAT_VERSION, LICENSE_FORMAT_VERSION_QR_ONLY, LICENSE_FORMAT_VERSION_DEVICE_KEY];
/** scrypt secret of version 2 payloads (instead of the license number). */
export const QR_ONLY_WRAP_SECRET = 'SLSP-QR-ONLY-V2';

/** True when activating this license needs the separately given license number (version 1). */
export function licenseNeedsNumber(payload: { v: number }): boolean {
  return payload.v === LICENSE_FORMAT_VERSION;
}

/* ------------------------------------------------------------------ */
/* Device keys: payload version 3, purchase requests, signed sync files */
/* ------------------------------------------------------------------ */
/*
 * Every Learning Explorer installation creates two NIST P-256 key pairs on first
 * use and keeps the private halves in the platform key store (Windows DPAPI,
 * Android Keystore):
 *   - the device encryption key (ECDH), to which device-bound licenses are
 *     encrypted, and
 *   - the device signing key (ECDSA P-256 / SHA-256), which signs purchase
 *     requests and synchronisation files.
 * Public keys travel as base64url of the 65-byte uncompressed point (04 || X || Y).
 *
 * Purchase request (shown as QR code or saved as a text file):
 *   SLSP-REQ2.<base64url(PurchaseRequestBody JSON)>.<base64url(signature)>
 * signature = ECDSA P-256 / SHA-256 (DER) by the device signing key (body.sk)
 * over the exact JSON bytes. It proves that the sender holds the private key of
 * body.sk; it contains no secret. Issuers bind body.m to body.ek and body.sk
 * the first time they see the device and refuse other keys for it later.
 *
 * Payload version 3 (device-bound licenses, t = 'm', issued only from a
 * purchase request):
 *   eph   = fresh P-256 key pair of the issuer;  x = eph public point
 *   Z     = ECDH(eph private, device encryption public key)
 *   K     = HKDF-SHA256(ikm = Z, salt = "slsp-license-ecies/3",
 *                       info = "slsp-license-ecies/3|" + lid + "|" + b + "|" + d), 32 bytes
 *   w     = AES-256-GCM(K, CEK, AAD = licenseWrapAad) as iv || ct || tag
 *   d     = hex SHA-256 of the device encryption public point (first 32 hex digits)
 * Only the installation holding the device encryption private key can recover
 * the CEK, so a copied QR code is useless elsewhere even to someone who knows
 * this format. Floating licenses (t = 'f') are portable by design and stay
 * version 2; version 1 and 2 tokens remain valid.
 */
export const PURCHASE_REQUEST_PREFIX = 'SLSP-REQ2';
/** Purchase requests of older Learning Explorers (no device key): no longer accepted by issuers. */
export const PURCHASE_REQUEST_PREFIX_LEGACY = 'SLSP-REQ1';
export const DEVICE_ECIES_LABEL = 'slsp-license-ecies/3';

export interface PurchaseRequestBody {
  v: 2;
  /** Course id and package id the license is requested for. */
  c: string;
  p: string;
  /** Device identifier (HW-...). */
  m: string;
  /** Course title (shown to the administrator only, max 60 characters). */
  t: string;
  /** Time of the request (ISO-8601). */
  at: string;
  /** License id to move to this device (re-binding), when present. */
  r?: string;
  /** Device encryption public key and device signing public key (base64url, 65-byte points). */
  ek: string;
  sk: string;
}

/** Device key fingerprint stored in version 3 payloads (field d). */
export const DEVICE_KEY_FINGERPRINT_HEX = 32;

/** scrypt parameters for deriving the CEK wrapping key from the license number. */
export const LICENSE_KDF = { N: 16384, r: 8, p: 1, keyLength: 32 };

export interface LicensePayload {
  v: number;
  /** License record id. */
  lid: string;
  /** Course id. */
  c: string;
  /** Package id. */
  p: string;
  /** Content key id (PauHeader.encryption.keyId). */
  k: string;
  /** 'm' machine-bound, 'f' floating. */
  t: 'm' | 'f';
  /** Machine identifier the license is bound to, or null. */
  b: string | null;
  /** Expiry (ISO-8601) or null for permanent. */
  e: string | null;
  /** Issue time (ISO-8601). */
  i: string;
  /** Base64url of iv(12) || ciphertext || tag(16): the CEK encrypted under the derived key. */
  w: string;
  /** Version 3 only: issuer's ephemeral P-256 public point (base64url, 65 bytes). */
  x?: string;
  /** Version 3 only: fingerprint of the device encryption key the CEK is encrypted to. */
  d?: string;
}

/** Normalises a typed license number: uppercase, no spaces. */
export function normalizeLicenseNumber(value: string): string {
  return value.replace(/\s+/g, '').toUpperCase();
}

/** scrypt salt for a license: binds the derived key to the license id and machine. */
export function licenseKdfSalt(licenseId: string, bindId: string | null): string {
  return 'slsp-license/1|' + licenseId + '|' + (bindId || '');
}

/** AAD for the CEK wrap: binds the wrapped key to its course, package and key id. */
export function licenseWrapAad(payload: Pick<LicensePayload, 'lid' | 'c' | 'p' | 'k'>): string {
  return 'slsp-license-wrap/1|' + payload.lid + '|' + payload.c + '|' + payload.p + '|' + payload.k;
}

export const MACHINE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{3,63}$/;

/* ------------------------------------------------------------------ */
/* Delegated issuing: QR License Number Generator (SRS 8)               */
/* ------------------------------------------------------------------ */
/*
 * The publisher key never leaves the Problem Editor. A QR License Number
 * Generator has its own ECDSA P-256 issuer key; the editor authorises it with
 * an issuer certificate:
 *
 *   SLSPC1.<base64url(IssuerCertificate JSON)>.<base64url(publisher signature)>
 *
 * The signature is ECDSA P-256 / SHA-256 (DER) by the publisher key over the
 * exact bytes of the certificate JSON. Licenses issued by the generator are:
 *
 *   SLSP2.<base64url(payload JSON)>.<base64url(issuer signature)>.<base64url(certificate JSON)>.<base64url(certificate signature)>
 *
 * The payload is the same LicensePayload as SLSP1 (version 3 for device-bound
 * licenses, version 2 for floating ones, version 1 with the license number in
 * older licenses). A Learning Browser accepts an SLSP2 token when:
 *   1. the certificate signature verifies with a trusted publisher key whose
 *      SHA-256 SPKI fingerprint equals certificate.iss,
 *   2. the certificate is version 1, valid now (nb <= now <= na) and, when it
 *      lists courses, lists payload.c,
 *   3. the token signature verifies with the certificate's issuer key.
 * The license then counts as issued by publisher certificate.iss, so all
 * SLSP1 checks (same publisher as the package, course, package, key, device,
 * expiry) apply unchanged.
 *
 * Course content keys reach the generator in the editor's key escrow files
 * (.paukey, see shared/pau.ts), wrapped with the generator's RSA key.
 */

export const LICENSE_QR_PREFIX_DELEGATED = 'SLSP2';
export const ISSUER_CERT_PREFIX = 'SLSPC1';

export interface IssuerCertificate {
  v: number;
  /** Certificate id. */
  id: string;
  /** Hex SHA-256 fingerprint of the publisher (signing) key. */
  iss: string;
  /** Base64 SPKI DER of the generator's ECDSA P-256 issuer public key. */
  key: string;
  /** Name of the generator installation (shown in the browsers). */
  name: string;
  /** Valid from / until (ISO-8601); na null = no end date. */
  nb: string;
  na: string | null;
  /** Course ids the generator may license, or null for all courses of the publisher. */
  c: string[] | null;
}

/** Link request written by the generator and imported by the Problem Editor. */
export interface IssuerLinkRequest {
  format: 'slsp-issuer-request';
  formatVersion: 1;
  name: string;
  /** Base64 SPKI DER of the issuer (ECDSA P-256) public key. */
  issuerKey: string;
  /** PEM SPKI of the RSA key the editor uses for .paukey key escrow. */
  escrowKey: string;
  createdAt: string;
}

/** Certificate file written by the Problem Editor and imported by the generator. */
export interface IssuerCertificateFile {
  format: 'slsp-issuer-certificate';
  formatVersion: 1;
  /** SLSPC1 text. */
  certificate: string;
  /** Base64 SPKI DER of the publisher public key (to verify packages and .paukey files). */
  publisherKey: string;
  publisherFingerprint: string;
  /** Hex SHA-256 fingerprint of the RSA escrow key the editor now uses. */
  escrowFingerprint: string;
}

/** Allowed clock difference when checking certificate validity. */
export const ISSUER_CERT_CLOCK_SKEW_MS = 10 * 60 * 1000;
