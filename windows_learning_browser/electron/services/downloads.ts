/**
 * Downloads: .pau packages found in watched folders (Downloads, a USB stick,
 * a classroom network share), compared with the installed courses so the
 * student can install new courses and updates.
 */
import * as fs from 'fs';
import * as path from 'path';
import { DownloadItem } from '../../shared/browser';
import { UserError } from '../util/common';
import { LibraryService, readHeader, versionLabel } from './library';

const MAX_FILES = 300;

function findPackages(folder: string, depth: number, out: string[]): void {
  if (out.length >= MAX_FILES) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch (e) {
    return;
  }
  entries.forEach((e) => {
    if (out.length >= MAX_FILES) return;
    const full = path.join(folder, e.name);
    if (e.isFile() && /\.pau$/i.test(e.name)) out.push(full);
    else if (e.isDirectory() && depth > 0 && e.name.charAt(0) !== '.' && e.name.toLowerCase() !== 'node_modules') findPackages(full, depth - 1, out);
  });
}

export class DownloadService {
  constructor(private library: LibraryService, private folders: () => string[], private coursesDir: () => string) {}

  async scan(): Promise<{ folders: Array<{ path: string; exists: boolean }>; items: DownloadItem[] }> {
    const folders = this.folders();
    const installedDir = path.resolve(this.coursesDir()).toLowerCase();
    const files: string[] = [];
    folders.forEach((f) => {
      if (fs.existsSync(f)) findPackages(f, 1, files);
    });
    const unique = files.filter((f, i) => files.indexOf(f) === i && path.resolve(path.dirname(f)).toLowerCase() !== installedDir);
    const items: DownloadItem[] = [];
    for (const file of unique) {
      const st = fs.statSync(file);
      const base: DownloadItem = {
        path: file,
        fileName: path.basename(file),
        folder: path.dirname(file),
        size: st.size,
        modifiedAt: st.mtime.toISOString(),
        courseId: null,
        title: path.basename(file, path.extname(file)),
        versionLabel: '',
        version: 0,
        state: 'invalid',
        error: null
      };
      try {
        const { header, signatureValid } = await readHeader(file);
        const installed = this.library.findPackage(header.course.id);
        let state: DownloadItem['state'] = 'new';
        if (!signatureValid) state = 'invalid';
        else if (installed && installed.id === header.packageId) state = 'installed';
        else if (installed && installed.version < header.course.version) state = 'update';
        else if (installed) state = installed.version === header.course.version ? 'update' : 'older';
        items.push(
          Object.assign(base, {
            courseId: header.course.id,
            title: header.course.title,
            versionLabel: versionLabel(header.course.version),
            version: header.course.version,
            state,
            error: signatureValid ? null : 'Signature invalid (file modified or damaged)'
          })
        );
      } catch (e) {
        items.push(Object.assign(base, { error: (e as Error).message }));
      }
    }
    const order = { update: 0, new: 1, installed: 2, older: 3, invalid: 4 };
    items.sort((a, b) => order[a.state] - order[b.state] || a.title.localeCompare(b.title));
    return { folders: folders.map((f) => ({ path: f, exists: fs.existsSync(f) })), items };
  }

  /** Only files that a scan of the watched folders can find may be installed through this call. */
  async install(file: string): Promise<ReturnType<LibraryService['importFile']>> {
    if (typeof file !== 'string') throw new UserError('Invalid file.');
    const resolved = path.resolve(file);
    const allowed = this.folders().some((f) => {
      const rel = path.relative(path.resolve(f), resolved);
      return !!rel && rel.indexOf('..') !== 0 && !path.isAbsolute(rel);
    });
    if (!allowed) throw new UserError('The file is not in a watched folder.');
    return this.library.importFile(resolved);
  }
}
