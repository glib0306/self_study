/**
 * Keys of the QR License Number Generator (SRS 8, 10 "secure key management").
 *
 *  - Issuer key (ECDSA P-256): signs SLSP2 license tokens. It is authorised by
 *    an issuer certificate that the Problem Editor signs with the publisher
 *    key, which itself never leaves the editor (shared/license.ts).
 *  - Escrow key (RSA-3072): the editor wraps each package's content key for
 *    it in the .paukey file (RSA-OAEP / SHA-256).
 *
 * Both private keys are generated on first use and stored only in protected
 * form (Windows DPAPI). No key material is part of the application source.
 */
import { constants as cryptoConstants, createPrivateKey, createPublicKey, generateKeyPairSync, KeyObject, privateDecrypt } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { IssuerStatus } from '../../shared/generator';
import { IssuerCertificate, IssuerCertificateFile, IssuerLinkRequest } from '../../shared/license';
import { nowIso, parseJson, safeFileName, UserError } from '../util/common';
import { audit, Ctx, requirePermission } from './context';
import { readIssuerCertificate, sha256Hex, verifyIssuerCertificate } from './pauCrypto';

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

  private stored(): StoredCertificate | null {
    const raw = this.ctx.db.scalar("SELECT value FROM settings WHERE key = 'issuerCertificate'");
    return raw ? parseJson<StoredCertificate | null>(String(raw), null) : null;
  }

  status(): IssuerStatus {
    const k = this.keys();
    const s = this.stored();
    let certificate: IssuerStatus['certificate'] = null;
    if (s) {
      const c = readIssuerCertificate(s.certificate).cert;
      const now = Date.now();
      const state = new Date(c.nb).getTime() > now + 600000 ? 'not_yet_valid' : c.na && new Date(c.na).getTime() < now ? 'expired' : 'valid';
      certificate = { id: c.id, name: c.name, publisherFingerprint: c.iss, validFrom: c.nb, validUntil: c.na, courses: c.c, state, importedAt: s.importedAt };
    }
    return { issuerFingerprint: sha256Hex(k.issuerDer), escrowFingerprint: sha256Hex(k.escrowDer), certificate };
  }

  /** Writes the link request the Problem Editor signs (Settings > Licensing > Link generator). */
  async saveLinkRequest(): Promise<string | null> {
    requirePermission(this.ctx, 'keys');
    const k = this.keys();
    const req: IssuerLinkRequest = {
      format: 'slsp-issuer-request',
      formatVersion: 1,
      name: (this.organizationName() || 'QR License Number Generator').slice(0, 80),
      issuerKey: k.issuerDer.toString('base64'),
      escrowKey: createPublicKey(k.escrow).export({ type: 'spki', format: 'pem' }) as string,
      createdAt: nowIso()
    };
    const target = await this.ctx.dialogs.saveFile({
      title: 'Save link request for the Problem Editor',
      defaultPath: safeFileName(req.name, 'generator') + '.slspreq',
      filters: [{ name: 'Link request', extensions: ['slspreq'] }]
    });
    if (!target) return null;
    fs.writeFileSync(target, JSON.stringify(req, null, 2), 'utf8');
    audit(this.ctx, 'export', 'link_request', null, target);
    return target;
  }

  /** Imports the certificate file written by the Problem Editor. */
  async importCertificate(file?: string): Promise<IssuerStatus> {
    requirePermission(this.ctx, 'keys');
    if (!file) {
      const files = await this.ctx.dialogs.openFiles({ title: 'Import generator certificate', filters: [{ name: 'Generator certificate', extensions: ['slspcert'] }], multiple: false });
      if (files.length === 0) return this.status();
      file = files[0];
    }
    if (fs.statSync(file).size > 64 * 1024) throw new UserError('The file is not a generator certificate.');
    const f = parseJson<IssuerCertificateFile | null>(fs.readFileSync(file, 'utf8'), null);
    if (!f || f.format !== 'slsp-issuer-certificate' || f.formatVersion !== 1 || typeof f.certificate !== 'string' || typeof f.publisherKey !== 'string')
      throw new UserError('The file is not a generator certificate.');
    const publisherDer = Buffer.from(f.publisherKey, 'base64');
    const cert = verifyIssuerCertificate(f.certificate, publisherDer);
    const k = this.keys();
    if (cert.key !== k.issuerDer.toString('base64')) throw new UserError('This certificate was issued for another generator installation.');
    if (f.escrowFingerprint !== sha256Hex(k.escrowDer)) throw new UserError('The Problem Editor uses a different key escrow key; link this generator again.');
    const stored: StoredCertificate = Object.assign({}, f, { publisherFingerprint: cert.iss, importedAt: nowIso() });
    this.ctx.db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('issuerCertificate', :v)", { v: JSON.stringify(stored) });
    audit(this.ctx, 'import', 'issuer_certificate', cert.id, cert.name + ' / publisher ' + cert.iss.slice(0, 16));
    return this.status();
  }

  /** The publisher this generator issues for (from the certificate). */
  publisher(): { fingerprint: string; der: Buffer } {
    const s = this.stored();
    if (!s) throw new UserError('Link this generator with the Problem Editor first (Settings > License).');
    return { fingerprint: s.publisherFingerprint, der: Buffer.from(s.publisherKey, 'base64') };
  }

  /** Issuer key and certificate for signing; fails when the certificate is missing or not valid now. */
  signer(courseId: string): { key: KeyObject; certificate: string; cert: IssuerCertificate } {
    const s = this.stored();
    if (!s) throw new UserError('Link this generator with the Problem Editor first (Settings > License).');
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
    if (!s) throw new UserError('Link this generator with the Problem Editor first (Settings > License).');
    const cert = verifyIssuerCertificate(s.certificate, Buffer.from(s.publisherKey, 'base64'));
    const k = this.keys();
    if (cert.key !== k.issuerDer.toString('base64')) throw new UserError('The generator certificate was issued for another generator installation.');
    return { key: k.issuer, certificate: s.certificate, cert, issuerDer: k.issuerDer };
  }

  /** Recovers a content key from a .paukey escrow (RSA-OAEP SHA-256). */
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
}
