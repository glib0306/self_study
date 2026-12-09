/**
 * Secure local storage (SRS 7.3/10 "secure local storage").
 *
 *  - SecretBox: small secrets (content keys, face templates) are encrypted
 *    with Windows DPAPI via Electron safeStorage, bound to the Windows user.
 *  - Database codec: the SQLite file is encrypted at rest with AES-256-GCM
 *    under a random 256-bit key, which is itself stored DPAPI-protected.
 *  - Backups are encrypted with a key derived (scrypt) from a password the
 *    student chooses, so they can be restored after Windows is reinstalled.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { DbCodec } from '../db/database';
import { UserError } from '../util/common';
import { SecretBox } from './context';

export interface OsProtector {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

export function makeSecretBox(os: OsProtector): SecretBox {
  return {
    available: () => os.isAvailable(),
    protect(plain: Buffer): string {
      if (!os.isAvailable()) throw new UserError('Secure storage is not available.');
      return os.encrypt(plain.toString('base64')).toString('base64');
    },
    unprotect(stored: string): Buffer {
      if (!os.isAvailable()) throw new UserError('Secure storage is not available.');
      return Buffer.from(os.decrypt(Buffer.from(stored, 'base64')), 'base64');
    }
  };
}

const DB_MAGIC = Buffer.from('LEDB1');

function seal(plain: Buffer, key: Buffer, magic: Buffer, extra: Buffer = Buffer.alloc(0)): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(magic);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([magic, extra, iv, body, c.getAuthTag()]);
}

function open(data: Buffer, key: Buffer, magic: Buffer, extraLen: number): Buffer {
  const start = magic.length + extraLen;
  const iv = data.slice(start, start + 12);
  const tag = data.slice(data.length - 16);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(magic);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data.slice(start + 12, data.length - 16)), d.final()]);
}

/**
 * Codec for the database file. Returns null when DPAPI is unavailable (the
 * database then stays unencrypted and Settings > Security says so).
 */
export function databaseCodec(keyFile: string, box: SecretBox): DbCodec | null {
  if (!box.available()) return null;
  let key: Buffer;
  if (fs.existsSync(keyFile)) key = box.unprotect(fs.readFileSync(keyFile, 'utf8').trim());
  else {
    key = randomBytes(32);
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, box.protect(key), 'utf8');
  }
  return {
    encode: (plain) => seal(plain, key, DB_MAGIC),
    decode(stored) {
      // A database written before encryption was available is plain SQLite.
      if (stored.slice(0, 16).toString('latin1') === 'SQLite format 3\u0000') return stored;
      if (!stored.slice(0, DB_MAGIC.length).equals(DB_MAGIC)) throw new Error('Unknown database file format.');
      try {
        return open(stored, key, DB_MAGIC, 0);
      } catch (e) {
        throw new Error('The learning database cannot be decrypted on this Windows account (it was modified or copied from another computer).');
      }
    }
  };
}

const BACKUP_MAGIC = Buffer.from('LEBAK1');

function backupKey(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
}

export function encryptBackup(plain: Buffer, password: string): Buffer {
  const salt = randomBytes(16);
  return seal(plain, backupKey(password, salt), BACKUP_MAGIC, salt);
}

export function decryptBackup(data: Buffer, password: string): Buffer {
  if (!data.slice(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) throw new UserError('This is not a Learning Explorer backup file.');
  const salt = data.slice(BACKUP_MAGIC.length, BACKUP_MAGIC.length + 16);
  try {
    return open(data, backupKey(password, salt), BACKUP_MAGIC, 16);
  } catch (e) {
    throw new UserError('The backup password is wrong or the file is damaged.');
  }
}
