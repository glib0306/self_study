/**
 * SQLite storage through sql.js (SQLite compiled to WebAssembly). It needs no
 * native module rebuild, which keeps the build working with Node 12 on
 * Windows 7. The database lives in memory and is written atomically to disk
 * shortly after every change and on exit.
 *
 * Learning Explorer addition: an optional codec encrypts the file at rest
 * (AES-256-GCM with a key protected by Windows DPAPI, see secureStore.ts), so
 * progress, scores and license records cannot be read or edited outside the app.
 */
import * as fs from 'fs';
import * as path from 'path';
import initSqlJs, { Database, SqlValue } from 'sql.js';
import { MIGRATIONS } from './migrations';

export type SqlParams = Record<string, SqlValue | boolean | undefined> | SqlValue[];

function normalizeParams(params?: SqlParams): any {
  if (!params) return undefined;
  if (Array.isArray(params)) return params.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v));
  const out: Record<string, SqlValue> = {};
  Object.keys(params).forEach((k) => {
    const v = params[k];
    out[k.charAt(0) === ':' || k.charAt(0) === '$' || k.charAt(0) === '@' ? k : ':' + k] =
      typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v;
  });
  return out;
}

export interface DbCodec {
  encode(plain: Buffer): Buffer;
  decode(stored: Buffer): Buffer;
}

export class Db {
  private saveTimer: NodeJS.Timeout | null = null;
  private dirty = false;
  private txDepth = 0;

  private constructor(private sql: Database, readonly file: string, private codec: DbCodec | null) {}

  get encrypted(): boolean {
    return !!this.codec;
  }

  static async open(file: string, wasmDir?: string, codec: DbCodec | null = null): Promise<Db> {
    const dir = wasmDir || path.dirname(require.resolve('sql.js'));
    const SQL = await initSqlJs({ locateFile: (f: string) => path.join(dir, f) });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const stored = fs.existsSync(file) ? fs.readFileSync(file) : null;
    const data = stored && codec ? codec.decode(stored) : stored;
    const db = new Db(data ? new SQL.Database(new Uint8Array(data)) : new SQL.Database(), file, codec);
    db.sql.run('PRAGMA foreign_keys = ON');
    db.migrate();
    if (!data) db.saveNow();
    return db;
  }

  private migrate(): void {
    const current = Number(this.scalar('PRAGMA user_version') || 0);
    MIGRATIONS.filter((m) => m.version > current)
      .sort((a, b) => a.version - b.version)
      .forEach((m) => {
        this.tx(() => {
          this.sql.exec(m.sql);
          this.sql.run('PRAGMA user_version = ' + m.version);
        });
      });
  }

  run(sql: string, params?: SqlParams): void {
    this.sql.run(sql, normalizeParams(params));
    this.markDirty();
  }

  all<T>(sql: string, params?: SqlParams): T[] {
    const stmt = this.sql.prepare(sql);
    try {
      const p = normalizeParams(params);
      if (p) stmt.bind(p);
      const rows: T[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject() as unknown as T);
      return rows;
    } finally {
      stmt.free();
    }
  }

  get<T>(sql: string, params?: SqlParams): T | undefined {
    return this.all<T>(sql, params)[0];
  }

  scalar(sql: string, params?: SqlParams): SqlValue | undefined {
    const stmt = this.sql.prepare(sql);
    try {
      const p = normalizeParams(params);
      if (p) stmt.bind(p);
      return stmt.step() ? stmt.get()[0] : undefined;
    } finally {
      stmt.free();
    }
  }

  /** Runs fn in a transaction; nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.txDepth > 0) return fn();
    this.sql.run('BEGIN');
    this.txDepth += 1;
    try {
      const result = fn();
      this.sql.run('COMMIT');
      this.markDirty();
      return result;
    } catch (e) {
      try {
        this.sql.run('ROLLBACK');
      } catch (ignored) {
        /* transaction already closed */
      }
      throw e;
    } finally {
      this.txDepth -= 1;
    }
  }

  integrityCheck(): string {
    return String(this.scalar('PRAGMA integrity_check'));
  }

  private markDirty(): void {
    if (this.txDepth > 0) return;
    this.dirty = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 400);
  }

  /** Writes the database file atomically (temp file + rename). */
  saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const bytes = this.sql.export();
    // sql.js resets connection pragmas on export.
    this.sql.run('PRAGMA foreign_keys = ON');
    const tmp = this.file + '.tmp';
    const plain = Buffer.from(bytes);
    fs.writeFileSync(tmp, this.codec ? this.codec.encode(plain) : plain);
    fs.renameSync(tmp, this.file);
    this.dirty = false;
  }

  flush(): void {
    if (this.dirty) this.saveNow();
  }

  /** Plain SQLite bytes (for backups, which are re-encrypted by the caller). */
  exportBytes(): Buffer {
    const bytes = Buffer.from(this.sql.export());
    this.sql.run('PRAGMA foreign_keys = ON');
    return bytes;
  }

  close(): void {
    this.flush();
    this.sql.close();
  }
}
