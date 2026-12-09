/**
 * Machine-level preferences stored as JSON in the Electron userData folder.
 * They are read synchronously at startup (before the database opens) because
 * they decide where the database lives and whether GPU acceleration is used.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Preferences, StoragePaths } from '../shared/domain';

export function defaultPaths(documentsDir: string): StoragePaths {
  const root = path.join(documentsDir, 'SLSP');
  return {
    projects: path.join(root, 'Courses'),
    media: path.join(root, 'Media'),
    packages: path.join(root, 'Packages'),
    backup: path.join(root, 'Backup')
  };
}

export class PrefsStore {
  private data: Preferences;

  constructor(private file: string, documentsDir: string) {
    const defaults: Preferences = { hardwareAcceleration: false, paths: defaultPaths(documentsDir), lastSession: null };
    let loaded: Partial<Preferences> = {};
    try {
      if (fs.existsSync(file)) loaded = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Preferences>;
    } catch (e) {
      loaded = {};
    }
    this.data = {
      hardwareAcceleration: loaded.hardwareAcceleration === true,
      paths: Object.assign({}, defaults.paths, loaded.paths || {}),
      lastSession: loaded.lastSession || null
    };
  }

  get(): Preferences {
    return JSON.parse(JSON.stringify(this.data)) as Preferences;
  }

  update(patch: Partial<Preferences>): Preferences {
    this.data = Object.assign({}, this.data, patch, { paths: Object.assign({}, this.data.paths, patch.paths || {}) });
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    return this.get();
  }
}
