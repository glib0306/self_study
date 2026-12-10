/**
 * Keys of the QR License Number Generator (SRS 8, 10 "secure key management").
 *
 *  - Issuer key (ECDSA P-256): signs licenses, score codes, status files and
 *    the course catalog (.pcs). The generator certifies it itself (a
 *    self-signed SLSPC1 certificate); Learning Explorer trusts it when the
 *    student imports the generator's course catalog (.pcs).
 *  - Content keys come from the .pau header (header.escrow), wrapped for the
 *    built-in product key (productKey.ts). Older .paukey files were wrapped
 *    for this installation's own escrow key (RSA-3072), still accepted.
 *
 * Both private keys are generated on first use and stored only in protected
 * form (Windows DPAPI). No key material is part of the application source.
 */
import {
  constants as cryptoConstants,
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  KeyObject,
  privateDecrypt,
  randomBytes,
  scryptSync
} from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { IssuerStatus } from '../../shared/generator';
import { IssuerCertificate, IssuerCertificateFile } from '../../shared/license';
import { newId, nowIso, parseJson, UserError } from '../util/common';
import { audit, Ctx } from './context';
import { PRODUCT_ESCROW_FINGERPRINT, PRODUCT_ESCROW_PRIVATE_KEY } from './productKey';
import { issueIssuerCertificate, readIssuerCertificate, sha256Hex, verifyIssuerCertificate } from './pauCrypto';

interface KeyFile {
  createdAt: string;
  issuerPublicKey: string;
  issuerPrivateKey: string;
  escrowPublicKey: string;
  escrowPrivateKey: string;
}

interface StoredCertificate extends IssuerCertificateFile {
  importedAt: string;
}

export class KeyService {
  private cache: { issuer: KeyObject; issuerDer: Buffer; escrow: KeyObject; escrowDer: Buffer } | null = null;

  constructor(private ctx: Ctx, private organizationName: () => string) {}

  private get file(): string {
    return path.join(this.ctx.userDataDir, 'keys', 'generator-keys.json');
  }

  private keys(): { issuer: KeyObject; issuerDer: Buffer; escrow: KeyObject; escrowDer: Buffer } {
    if (this.cache) return this.cache;
    if (!this.ctx.secrets.available()) throw new UserError('Secure key storage (Windows DPAPI) is not available on this computer.');
    if (!fs.existsSync(this.file)) {
      const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const rsa = generateKeyPairSync('rsa', { modulusLength: 3072 });
      const data: KeyFile = {
        createdAt: nowIso(),
        issuerPublicKey: (ec.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64'),
        issuerPrivateKey: this.ctx.secrets.protect(Buffer.from(ec.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, 'utf8')),
        escrowPublicKey: rsa.publicKey.export({ type: 'spki', format: 'pem' }) as string,
        escrowPrivateKey: this.ctx.secrets.protect(Buffer.from(rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, 'utf8'))
      };
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(data, null, 2), 'utf8');
      audit(this.ctx, 'create_keys', 'keys', null, 'issuer ' + sha256Hex(Buffer.from(data.issuerPublicKey, 'base64')).slice(0, 16));
    }
    const data = parseJson<KeyFile | null>(fs.readFileSync(this.file, 'utf8'), null);
    if (!data) throw new UserError('The generator key file is damaged.');
    let issuer: KeyObject;
    let escrow: KeyObject;
    try {
      issuer = createPrivateKey(this.ctx.secrets.unprotect(data.issuerPrivateKey).toString('utf8'));
      escrow = createPrivateKey(this.ctx.secrets.unprotect(data.escrowPrivateKey).toString('utf8'));
    } catch (e) {
      throw new UserError('The generator keys cannot be read on this Windows account.');
    }
    const issuerDer = createPublicKey(issuer).export({ type: 'spki', format: 'der' }) as Buffer;
    if (issuerDer.toString('base64') !== data.issuerPublicKey) throw new UserError('The generator key file is damaged.');
    const escrowDer = createPublicKey(escrow).export({ type: 'spki', format: 'der' }) as Buffer;
    this.cache = { issuer, issuerDer, escrow, escrowDer };
    return this.cache;
  }

  /** The generator's self-signed certificate (created once, no end date, all courses). */
  private stored(): StoredCertificate {
    const raw = this.ctx.db.scalar("SELECT value FROM settings WHERE key = 'selfCertificate'");
    const k = this.keys();
    const old = raw ? parseJson<StoredCertificate | null>(String(raw), null) : null;
    if (old && old.publisherKey === k.issuerDer.toString('base64')) return old;
    const fp = sha256Hex(k.issuerDer);
    const cert: IssuerCertificate = {
      v: 1,
      id: newId(),
      iss: fp,
      key: k.issuerDer.toString('base64'),
      name: (this.organizationName() || 'QR License Number Generator').slice(0, 80),
      nb: new Date(Date.now() - 86400000).toISOString(),
      na: null,
      c: null
    };
    const stored: StoredCertificate = {
      format: 'slsp-issuer-certificate',
      formatVersion: 1,
      certificate: issueIssuerCertificate(cert, k.issuer),
      publisherKey: k.issuerDer.toString('base64'),
      publisherFingerprint: fp,
      escrowFingerprint: sha256Hex(k.escrowDer),
      importedAt: nowIso()
    };
    this.ctx.db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('selfCertificate', :v)", { v: JSON.stringify(stored) });
    audit(this.ctx, 'create', 'issuer_certificate', cert.id, 'self-signed ' + fp.slice(0, 16));
    return stored;
  }

  /** The issuer key and name (for the course catalog). */
  issuer(): { key: KeyObject; der: Buffer; fingerprint: string; name: string } {
    const k = this.keys();
    return { key: k.issuer, der: k.issuerDer, fingerprint: sha256Hex(k.issuerDer), name: readIssuerCertificate(this.stored().certificate).cert.name };
  }

  status(): IssuerStatus {
    const k = this.keys();
    const s = this.stored();
    let certificate: IssuerStatus['certificate'] = null;
    {
      const c = readIssuerCertificate(s.certificate).cert;
      const now = Date.now();
      const state = new Date(c.nb).getTime() > now + 600000 ? 'not_yet_valid' : c.na && new Date(c.na).getTime() < now ? 'expired' : 'valid';
      certificate = { id: c.id, name: c.name, publisherFingerprint: c.iss, validFrom: c.nb, validUntil: c.na, courses: c.c, state, importedAt: s.importedAt };
    }
    return { issuerFingerprint: sha256Hex(k.issuerDer), escrowFingerprint: sha256Hex(k.escrowDer), certificate };
  }

  /** The trust root of everything this generator signs: its own issuer key. */
  publisher(): { fingerprint: string; der: Buffer } {
    const s = this.stored();
    return { fingerprint: s.publisherFingerprint, der: Buffer.from(s.publisherKey, 'base64') };
  }

  /** Issuer key and certificate for signing; fails when the certificate is missing or not valid now. */
  signer(courseId: string): { key: KeyObject; certificate: string; cert: IssuerCertificate } {
    const s = this.stored();
    const cert = verifyIssuerCertificate(s.certificate, Buffer.from(s.publisherKey, 'base64'));
    if (cert.c && cert.c.indexOf(courseId) < 0) throw new UserError('The generator certificate does not cover this course.');
    return { key: this.keys().issuer, certificate: s.certificate, cert };
  }

  /**
   * Issuer key and certificate for signing a license status file, which may
   * cover several courses: the caller applies the certificate's course scope
   * (cert.c) per entry. Fails when the certificate is missing or not valid now.
   */
  statusSigner(): { key: KeyObject; certificate: string; cert: IssuerCertificate; issuerDer: Buffer } {
    const s = this.stored();
    const cert = verifyIssuerCertificate(s.certificate, Buffer.from(s.publisherKey, 'base64'));
    const k = this.keys();
    if (cert.key !== k.issuerDer.toString('base64')) throw new UserError('The generator certificate was issued for another generator installation.');
    return { key: k.issuer, certificate: s.certificate, cert, issuerDer: k.issuerDer };
  }

  /** Recovers a content key from the .pau header (wrapped for the built-in product key). */
  unwrapProduct(wrappedKeyBase64: string): Buffer {
    try {
      return privateDecrypt({ key: createPrivateKey(PRODUCT_ESCROW_PRIVATE_KEY), padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(wrappedKeyBase64, 'base64'));
    } catch (e) {
      throw new UserError('The content key in this package cannot be read.');
    }
  }

  /** Recovers a content key from an older .paukey escrow (RSA-OAEP SHA-256). */
  unwrapEscrow(wrappedKeyBase64: string): Buffer {
    try {
      return privateDecrypt({ key: this.keys().escrow, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(wrappedKeyBase64, 'base64'));
    } catch (e) {
      throw new UserError('The key file was made for another license generator; link this generator again and rebuild the package.');
    }
  }

  escrowFingerprint(): string {
    return sha256Hex(this.keys().escrowDer);
  }

  /* ---------------- organisation escrow keys ---------------- */
  // The installation's own RSA escrow key doubles as its organisation key. A
  // Problem Editor that imports the public half (.slsporg) wraps content keys
  // for it instead of the product key, so only this organisation's generators
  // can import those packages. Other generators of the same organisation get
  // the private half in a password-protected transfer file (.slsporgkey).

  private importedOrgKeys(): OrgKeyRecord[] {
    const raw = this.ctx.db.scalar("SELECT value FROM settings WHERE key = 'organizationKeys'");
    return raw ? parseJson<OrgKeyRecord[]>(String(raw), []) : [];
  }

  /** The organisation key this generator offers, and the other organisations' keys it holds. */
  organizationKeys(): OrganizationKeyInfo[] {
    const own: OrganizationKeyInfo = { fingerprint: this.escrowFingerprint(), name: this.organizationName() || 'This generator', own: true, importedAt: null };
    return [own].concat(this.importedOrgKeys().map((k) => ({ fingerprint: k.fingerprint, name: k.name, own: false, importedAt: k.importedAt })));
  }

  /** Public organisation key for the Problem Editor (.slsporg). */
  organizationPublicFile(): OrganizationKeyFile {
    const k = this.keys();
    return {
      format: ORG_KEY_FORMAT,
      formatVersion: 1,
      name: (this.organizationName() || 'QR License Number Generator').slice(0, 80),
      algorithm: 'RSA-OAEP-SHA256',
      publicKey: k.escrowDer.toString('base64'),
      fingerprint: sha256Hex(k.escrowDer),
      createdAt: nowIso()
    };
  }

  /** Private organisation key for another generator of the same organisation, sealed with a password. */
  exportOrganizationTransfer(password: string): OrganizationKeyTransfer {
    if (typeof password !== 'string' || password.length < 8) throw new UserError('The transfer password must have at least 8 characters.');
    const k = this.keys();
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 }), iv);
    c.setAAD(Buffer.from(ORG_TRANSFER_FORMAT));
    const pem = Buffer.from(k.escrow.export({ type: 'pkcs8', format: 'pem' }) as string, 'utf8');
    const data = Buffer.concat([c.update(pem), c.final()]);
    pem.fill(0);
    audit(this.ctx, 'export', 'organization_key', null, sha256Hex(k.escrowDer).slice(0, 16));
    return {
      format: ORG_TRANSFER_FORMAT,
      formatVersion: 1,
      name: (this.organizationName() || 'QR License Number Generator').slice(0, 80),
      fingerprint: sha256Hex(k.escrowDer),
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      data: data.toString('base64'),
      tag: c.getAuthTag().toString('base64'),
      createdAt: nowIso()
    };
  }

  /** Adds another generator's organisation key from its transfer file. */
  importOrganizationTransfer(text: string, password: string): OrganizationKeyInfo {
    const t = parseJson<OrganizationKeyTransfer | null>(text, null);
    if (!t || t.format !== ORG_TRANSFER_FORMAT || t.formatVersion !== 1 || typeof t.data !== 'string') throw new UserError('This is not an organisation key transfer file (.slsporgkey).');
    let key: KeyObject;
    try {
      const d = createDecipheriv('aes-256-gcm', scryptSync(String(password || ''), Buffer.from(t.salt, 'base64'), 32, { N: 16384, r: 8, p: 1 }), Buffer.from(t.iv, 'base64'));
      d.setAAD(Buffer.from(ORG_TRANSFER_FORMAT));
      d.setAuthTag(Buffer.from(t.tag, 'base64'));
      key = createPrivateKey(Buffer.concat([d.update(Buffer.from(t.data, 'base64')), d.final()]).toString('utf8'));
    } catch (e) {
      throw new UserError('The password is wrong or the transfer file is damaged.');
    }
    const der = createPublicKey(key).export({ type: 'spki', format: 'der' }) as Buffer;
    const fingerprint = sha256Hex(der);
    if (fingerprint !== t.fingerprint) throw new UserError('The transfer file is damaged.');
    if (fingerprint === this.escrowFingerprint()) throw new UserError('This is already the organisation key of this generator.');
    const list = this.importedOrgKeys().filter((k) => k.fingerprint !== fingerprint);
    const rec: OrgKeyRecord = {
      fingerprint,
      name: String(t.name || 'Organisation').slice(0, 80),
      protectedKey: this.ctx.secrets.protect(Buffer.from(key.export({ type: 'pkcs8', format: 'pem' }) as string, 'utf8')),
      importedAt: nowIso()
    };
    list.push(rec);
    this.ctx.db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('organizationKeys', :v)", { v: JSON.stringify(list) });
    audit(this.ctx, 'import', 'organization_key', null, rec.name + ' ' + fingerprint.slice(0, 16));
    return { fingerprint, name: rec.name, own: false, importedAt: rec.importedAt };
  }

  removeOrganizationKey(fingerprint: string): void {
    const list = this.importedOrgKeys();
    const next = list.filter((k) => k.fingerprint !== fingerprint);
    if (next.length === list.length) throw new UserError('Only organisation keys imported from another generator can be removed.');
    this.ctx.db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('organizationKeys', :v)", { v: JSON.stringify(next) });
    audit(this.ctx, 'delete', 'organization_key', null, fingerprint.slice(0, 16));
  }

  /** Recovers a content key from a .pau header escrow: product key, this organisation, or an imported one. */
  unwrapHeader(escrow: { recipientFingerprint: string; wrappedKey: string }): Buffer {
    if (escrow.recipientFingerprint === PRODUCT_ESCROW_FINGERPRINT) return this.unwrapProduct(escrow.wrappedKey);
    let key: KeyObject | null = null;
    if (escrow.recipientFingerprint === this.escrowFingerprint()) key = this.keys().escrow;
    else {
      const rec = this.importedOrgKeys().filter((k) => k.fingerprint === escrow.recipientFingerprint)[0];
      if (rec) key = createPrivateKey(this.ctx.secrets.unprotect(rec.protectedKey).toString('utf8'));
    }
    if (!key)
      throw new UserError(
        'This course was built for another organisation key (' + escrow.recipientFingerprint.slice(0, 16) + '…). Import that organisation key in Settings > License, then import the course again.'
      );
    try {
      return privateDecrypt({ key, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(escrow.wrappedKey, 'base64'));
    } catch (e) {
      throw new UserError('The content key in this package cannot be read.');
    }
  }
}

export const ORG_KEY_FORMAT = 'slsp-organization-key';
export const ORG_TRANSFER_FORMAT = 'slsp-organization-key-transfer';

interface OrgKeyRecord {
  fingerprint: string;
  name: string;
  protectedKey: string;
  importedAt: string;
}

export interface OrganizationKeyInfo {
  fingerprint: string;
  name: string;
  own: boolean;
  importedAt: string | null;
}

export interface OrganizationKeyFile {
  format: typeof ORG_KEY_FORMAT;
  formatVersion: 1;
  name: string;
  algorithm: 'RSA-OAEP-SHA256';
  publicKey: string;
  fingerprint: string;
  createdAt: string;
}

export interface OrganizationKeyTransfer {
  format: typeof ORG_TRANSFER_FORMAT;
  formatVersion: 1;
  name: string;
  fingerprint: string;
  salt: string;
  iv: string;
  data: string;
  tag: string;
  createdAt: string;
}
