/**
 * Key management (SRS 5.3, 10).
 *
 * - Publisher signing key (ECDSA P-256): generated once per installation. The
 *   private key is protected with the OS secure storage (Windows DPAPI through
 *   Electron safeStorage) and never leaves this machine. It signs .pau headers
 *   and QR license tokens; Learning Browsers trust its public key.
 * - Content encryption keys (CEK, AES-256): one per built package, stored only
 *   in protected form, used to issue licenses later.
 *
 * No key material is ever embedded in application source code.
 */
import { createHash, createPublicKey, generateKeyPairSync, KeyObject, createPrivateKey } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { UserError } from '../util/common';

export interface SecretProtector {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

interface PublisherFile {
  algorithm: 'ECDSA-P256';
  publicKey: string;
  fingerprint: string;
  protectedPrivateKey: string;
  createdAt: string;
}

export interface PublisherKey {
  privateKey: KeyObject;
  publicKeyDer: Buffer;
  fingerprint: string;
}

export function fingerprintOf(spkiDer: Buffer): string {
  return createHash('sha256').update(spkiDer).digest('hex');
}

export class KeyStore {
  private cached: PublisherKey | null = null;

  constructor(private dir: string, private protector: SecretProtector) {}

  private get file(): string {
    return path.join(this.dir, 'publisher-key.json');
  }

  available(): boolean {
    return this.protector.isAvailable();
  }

  publisherFingerprint(): string | null {
    if (!fs.existsSync(this.file)) return null;
    try {
      return (JSON.parse(fs.readFileSync(this.file, 'utf8')) as PublisherFile).fingerprint;
    } catch (e) {
      return null;
    }
  }

  /** Loads the publisher key, generating it on first use. */
  publisher(): PublisherKey {
    if (this.cached) return this.cached;
    if (!this.protector.isAvailable()) throw new UserError('Secure key storage (Windows DPAPI) is not available on this computer.');
    if (!fs.existsSync(this.file)) {
      const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
      const der = pair.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
      const data: PublisherFile = {
        algorithm: 'ECDSA-P256',
        publicKey: der.toString('base64'),
        fingerprint: fingerprintOf(der),
        protectedPrivateKey: this.protector.encrypt(pem).toString('base64'),
        createdAt: new Date().toISOString()
      };
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(data, null, 2), 'utf8');
    }
    const data = JSON.parse(fs.readFileSync(this.file, 'utf8')) as PublisherFile;
    const pem = this.protector.decrypt(Buffer.from(data.protectedPrivateKey, 'base64'));
    const privateKey = createPrivateKey(pem);
    const publicKeyDer = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }) as Buffer;
    if (fingerprintOf(publicKeyDer) !== data.fingerprint) throw new UserError('The publisher key file is damaged.');
    this.cached = { privateKey, publicKeyDer, fingerprint: data.fingerprint };
    return this.cached;
  }

  /** Exports the publisher public key (PEM) for Learning Browsers and the license server. */
  publicKeyPem(): string {
    const key = this.publisher();
    return createPublicKey({ key: key.publicKeyDer, format: 'der', type: 'spki' }).export({ type: 'spki', format: 'pem' }) as string;
  }

  protectKey(cek: Buffer): string {
    return this.protector.encrypt(cek.toString('base64')).toString('base64');
  }

  unprotectKey(protectedKey: string): Buffer {
    return Buffer.from(this.protector.decrypt(Buffer.from(protectedKey, 'base64')), 'base64');
  }
}
