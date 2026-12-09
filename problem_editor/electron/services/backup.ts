/**
 * Backup and restore of the course database, media library and keys.
 * The publisher private key in a backup stays protected by Windows DPAPI, so
 * it can only be restored for the same Windows account.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yauzl from 'yauzl';
import { audit, Ctx } from './context';
import { ContainerEntry, writeContainer } from './pauCrypto';
import { isUnsafeEntryName } from './zipValidator';
import { UserError } from '../util/common';

export interface BackupInfo {
  file: string;
  sizeBytes: number;
  createdAt: string;
}

interface Manifest {
  format: 'slsp-editor-backup';
  formatVersion: 1;
  createdAt: string;
  appVersion: string;
  mediaFiles: number;
}

function stamp(d: Date): string {
  const p = (n: number) => (n < 10 ? '0' : '') + n;
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

export class BackupService {
  constructor(private ctx: Ctx) {}

  list(): BackupInfo[] {
    const dir = this.ctx.paths.backup;
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => /^SLSP-backup-.*\.zip$/.test(f))
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { file: path.join(dir, f), sizeBytes: st.size, createdAt: st.mtime.toISOString() };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async backupNow(): Promise<BackupInfo> {
    this.ctx.db.saveNow();
    const dir = this.ctx.paths.backup;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'SLSP-backup-' + stamp(new Date()) + '.zip');
    const mediaDir = this.ctx.paths.media;
    const media = fs.existsSync(mediaDir) ? fs.readdirSync(mediaDir).filter((f) => /^[A-Za-z0-9_-]{1,64}$/.test(f)) : [];
    const manifest: Manifest = { format: 'slsp-editor-backup', formatVersion: 1, createdAt: new Date().toISOString(), appVersion: this.ctx.appVersion, mediaFiles: media.length };
    const entries: ContainerEntry[] = [
      { path: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) },
      { path: 'database/problem_editor.db', file: this.ctx.db.file }
    ];
    media.forEach((m) => entries.push({ path: 'media/' + m, file: path.join(mediaDir, m) }));
    const keysDir = path.join(this.ctx.userDataDir, 'keys');
    if (fs.existsSync(keysDir)) fs.readdirSync(keysDir).forEach((k) => entries.push({ path: 'keys/' + k, file: path.join(keysDir, k) }));
    const tmp = file + '.partial';
    await writeContainer(tmp, entries);
    fs.renameSync(tmp, file);
    audit(this.ctx, 'backup', 'system', null, file);
    return { file, sizeBytes: fs.statSync(file).size, createdAt: manifest.createdAt };
  }

  /**
   * Extracts a backup into a staging folder and returns it. The caller swaps it
   * in (applyStaged) while the database is closed, then restarts the app.
   */
  async stageRestore(file?: string): Promise<string | null> {
    let source = file;
    if (!source) {
      const files = await this.ctx.dialogs.openFiles({ title: 'Restore backup', filters: [{ name: 'Backup', extensions: ['zip'] }], multiple: false });
      if (files.length === 0) return null;
      source = files[0];
    }
    const staging = path.join(this.ctx.userDataDir, 'restore-staging');
    if (fs.existsSync(staging)) fs.rmdirSync(staging, { recursive: true });
    fs.mkdirSync(staging, { recursive: true });
    await new Promise<void>((resolve, reject) => {
      yauzl.open(source as string, { lazyEntries: true }, (err, zip) => {
        if (err || !zip) return reject(new UserError('The backup file cannot be opened.'));
        zip.on('error', () => reject(new UserError('The backup file is damaged.')));
        zip.on('end', () => resolve());
        zip.on('entry', (entry: yauzl.Entry) => {
          const name = entry.fileName;
          if (/\/$/.test(name)) return zip.readEntry();
          if (isUnsafeEntryName(name) || !/^(manifest\.json|database\/problem_editor\.db|media\/[A-Za-z0-9_-]{1,64}|keys\/[A-Za-z0-9._-]{1,64})$/.test(name)) {
            zip.close();
            return reject(new UserError('Unexpected file in backup: ' + name));
          }
          const target = path.join(staging, name);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          zip.openReadStream(entry, (e, stream) => {
            if (e || !stream) return reject(new UserError('Cannot read ' + name));
            stream.pipe(fs.createWriteStream(target)).on('finish', () => zip.readEntry()).on('error', reject);
          });
        });
        zip.readEntry();
      });
    });
    const manifestFile = path.join(staging, 'manifest.json');
    const manifest = fs.existsSync(manifestFile) ? (JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Manifest) : null;
    if (!manifest || manifest.format !== 'slsp-editor-backup' || !fs.existsSync(path.join(staging, 'database', 'problem_editor.db')))
      throw new UserError('This is not a Problem Editor backup.');
    audit(this.ctx, 'restore', 'system', null, source as string);
    this.ctx.db.saveNow();
    return staging;
  }
}

/** Moves a staged restore into place. Run only while the database is closed. */
export function applyStaged(staging: string, dbFile: string, mediaDir: string, keysDir: string): void {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  fs.copyFileSync(path.join(staging, 'database', 'problem_editor.db'), dbFile);
  const stagedMedia = path.join(staging, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  if (fs.existsSync(stagedMedia)) fs.readdirSync(stagedMedia).forEach((f) => fs.copyFileSync(path.join(stagedMedia, f), path.join(mediaDir, f)));
  const stagedKeys = path.join(staging, 'keys');
  if (fs.existsSync(stagedKeys)) {
    fs.mkdirSync(keysDir, { recursive: true });
    fs.readdirSync(stagedKeys).forEach((f) => fs.copyFileSync(path.join(stagedKeys, f), path.join(keysDir, f)));
  }
  fs.rmdirSync(staging, { recursive: true });
}
