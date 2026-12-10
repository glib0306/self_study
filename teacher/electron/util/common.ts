import { randomBytes } from 'crypto';

/** Error whose message is safe and meaningful to show to the user. */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

/** RFC 4122 version-4 UUID (works on Node 12 for tests, unlike crypto.randomUUID). */
export function newId(): string {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(text: string): Buffer {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64 + '==='.slice((b64.length + 3) % 4), 'base64');
}

/** Removes characters that are not allowed in Windows file names. */
export function safeFileName(name: string, fallback = 'file'): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  return cleaned.length > 0 ? cleaned.slice(0, 150) : fallback;
}

/* ---------------- input validation for IPC arguments ---------------- */

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function requireId(value: unknown, field = 'id'): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw new UserError('Invalid ' + field + '.');
  return value;
}

export function optionalId(value: unknown, field = 'id'): string | null {
  if (value == null || value === '') return null;
  return requireId(value, field);
}

export function requireIds(value: unknown, field: string, max = 5000): string[] {
  if (!Array.isArray(value) || value.length > max) throw new UserError('Invalid ' + field + '.');
  return value.map((v) => requireId(v, field));
}

export function requireText(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== 'string') throw new UserError(field + ' must be text.');
  const trimmed = value.trim();
  if (trimmed.length < min) throw new UserError(min === 1 ? field + ' is required.' : field + ' is too short.');
  if (trimmed.length > max) throw new UserError(field + ' must be at most ' + max + ' characters.');
  return trimmed;
}

export function optionalText(value: unknown, field: string, max: number): string {
  if (value == null) return '';
  if (typeof value !== 'string') throw new UserError(field + ' must be text.');
  if (value.length > max) throw new UserError(field + ' must be at most ' + max + ' characters.');
  return value;
}

export function requireNumber(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !isFinite(value) || value < min || value > max)
    throw new UserError(field + ' must be between ' + min + ' and ' + max + '.');
  return value;
}

export function requireIndex(value: unknown): number {
  if (typeof value !== 'number' || !isFinite(value) || value < 0) throw new UserError('Invalid position.');
  return Math.floor(value);
}

export function requireBool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new UserError('Invalid ' + field + '.');
  return value;
}

export function requireOneOf<T extends string>(value: unknown, allowed: ReadonlyArray<T>, field: string): T {
  if (typeof value !== 'string' || allowed.indexOf(value as T) < 0) throw new UserError('Invalid ' + field + '.');
  return value as T;
}

export function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) throw new UserError('Invalid ' + field + '.');
  return value as Record<string, unknown>;
}

export function requireStringList(value: unknown, field: string, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value) || value.length > maxItems) throw new UserError('Invalid ' + field + '.');
  return value.map((v) => {
    if (typeof v !== 'string' || v.length > maxLength) throw new UserError('Invalid ' + field + '.');
    return v;
  });
}

/** Serialises JSON with a size cap, protecting the database from oversized payloads. */
export function boundedJson(value: unknown, field: string, maxBytes: number): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new UserError('Invalid ' + field + '.');
  if (Buffer.byteLength(json, 'utf8') > maxBytes) throw new UserError(field + ' is too large.');
  return json;
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (text == null || text === '') return fallback;
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    return fallback;
  }
}
