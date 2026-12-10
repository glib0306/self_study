/**
 * Encryption of the Problem Editor database file at rest.
 *
 * The SQLite file is sealed with AES-256-GCM under a random 256-bit key. The
 * key is kept in the editor's keys folder, protected with Windows DPAPI
 * (Electron safeStorage), so the file cannot be read or edited outside the
 * editor on this Windows account. Because the keys folder is part of every
 * backup, a backup restores together with the key that opens its database.
 * A plain SQLite file written by an older version is read as it is and is
 * encrypted the next time the editor saves.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { DbCodec } from '../db/database';
import { SecretProtector } from './keyStore';

export const DB_MAGIC = Buffer.from('PEDB1');
export const DB_KEY_FILE = 'database-key.json';
const SQLITE_HEADER = 'SQLite format 3\u0000';

export function isPlainSqlite(data: Buffer): boolean {
  return data.slice(0, 16).toString('latin1') === SQLITE_HEADER;
}

function seal(plain: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(DB_MAGIC);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([DB_MAGIC, iv, body, c.getAuthTag()]);
}

function unseal(data: Buffer, key: Buffer): Buffer {
  const start = DB_MAGIC.length;
  const d = createDecipheriv('aes-256-gcm', key, data.slice(start, start + 12));
  d.setAAD(DB_MAGIC);
  d.setAuthTag(data.slice(data.length - 16));
  return Buffer.concat([d.update(data.slice(start + 12, data.length - 16)), d.final()]);
}

/** Returns null when DPAPI is unavailable: the database then stays a plain SQLite file. */
export function databaseCodec(keysDir: string, protector: SecretProtector): DbCodec | null {
  if (!protector.isAvailable()) return null;
  const file = path.join(keysDir, DB_KEY_FILE);
  let key: Buffer;
  if (fs.existsSync(file)) {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { protectedKey: string };
    key = Buffer.from(protector.decrypt(Buffer.from(stored.protectedKey, 'base64')), 'base64');
  } else {
    key = randomBytes(32);
    fs.mkdirSync(keysDir, { recursive: true });
    const data = { algorithm: 'AES-256-GCM', protectedKey: protector.encrypt(key.toString('base64')).toString('base64'), createdAt: new Date().toISOString() };
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  }
  return {
    encode: (plain) => seal(plain, key),
    decode(stored) {
      if (isPlainSqlite(stored)) return stored;
      if (!stored.slice(0, DB_MAGIC.length).equals(DB_MAGIC)) throw new Error('Unknown database file format.');
      try {
        return unseal(stored, key);
      } catch (e) {
        throw new Error('The editor database cannot be decrypted on this Windows account (it was modified, or copied without its key).');
      }
    }
  };
}
