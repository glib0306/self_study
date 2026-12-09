/**
 * Media library: images, audio, video, animations, source code, ZIP attachments
 * and documents. Files are stored under the media directory by asset id; the
 * database keeps metadata and a SHA-256 for integrity checks.
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Asset, ASSET_KINDS, AssetFolder, AssetKind, ZipValidation } from '../../shared/domain';
import { newId, nowIso, optionalId, requireId, requireOneOf, requireText, safeFileName, UserError } from '../util/common';
import { audit, Ctx } from './context';
import { detectType, imageSize, SIZE_LIMITS } from './fileTypes';
import { validateZip } from './zipValidator';

const COLUMNS =
  'id, folder_id AS folderId, kind, file_name AS fileName, mime_type AS mimeType, size, sha256, width, height, created_at AS createdAt, updated_at AS updatedAt';

export interface MediaFilter {
  kind?: AssetKind | null;
  folderId?: string | null;
  search?: string;
  sort?: 'newest' | 'oldest' | 'name' | 'size';
}

export interface MediaStats {
  totalBytes: number;
  quotaBytes: number;
  totalCount: number;
  byKind: Record<AssetKind, { count: number; bytes: number }>;
}

export interface AssetReference {
  type: 'course' | 'section' | 'material' | 'question';
  id: string;
  title: string;
}

const ALL_FILES_FILTER = [{ name: 'All supported files', extensions: ['*'] }];

const KIND_FILTERS: Partial<Record<AssetKind, Array<{ name: string; extensions: string[] }>>> = {
  image: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'] }],
  animation: [{ name: 'Animations', extensions: ['gif', 'webp', 'png', 'apng', 'mp4', 'webm'] }],
  audio: [{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'flac'] }],
  video: [{ name: 'Video', extensions: ['mp4', 'webm', 'm4v'] }],
  zip: [{ name: 'ZIP archives', extensions: ['zip'] }],
  code: [{ name: 'Source code', extensions: ['py', 'js', 'ts', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'html', 'htm', 'css', 'sql', 'json', 'xml', 'txt', 'kt', 'go'] }]
};

/** Kinds a placeholder expecting `wanted` may accept. */
function acceptable(wanted: AssetKind, actual: AssetKind): boolean {
  if (wanted === actual) return true;
  if (wanted === 'image') return actual === 'animation';
  if (wanted === 'animation') return actual === 'image' || actual === 'video';
  if (wanted === 'video') return actual === 'animation';
  return false;
}

function hashAndCopy(source: string, target: string): Promise<{ sha256: string; size: number; head: Buffer }> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    let size = 0;
    const headParts: Buffer[] = [];
    let headLen = 0;
    const input = fs.createReadStream(source);
    const output = fs.createWriteStream(target);
    input.on('data', (chunk: Buffer) => {
      hash.update(chunk);
      size += chunk.length;
      if (headLen < 512 * 1024) {
        headParts.push(chunk);
        headLen += chunk.length;
      }
    });
    input.on('error', reject);
    output.on('error', reject);
    output.on('finish', () => resolve({ sha256: hash.digest('hex'), size, head: Buffer.concat(headParts) }));
    input.pipe(output);
  });
}

function readHead(file: string, bytes = 512 * 1024): Buffer {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.slice(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

export class MediaService {
  constructor(private ctx: Ctx, private quotaBytes: () => number) {}

  filePath(id: string): string {
    return path.join(this.ctx.paths.media, requireId(id));
  }

  get(id: unknown): Asset {
    const row = this.ctx.db.get<Asset>('SELECT ' + COLUMNS + ' FROM assets WHERE id = :id', { id: requireId(id) });
    if (!row) throw new UserError('File not found in the media library.');
    return row;
  }

  find(id: string): Asset | undefined {
    return this.ctx.db.get<Asset>('SELECT ' + COLUMNS + ' FROM assets WHERE id = :id', { id });
  }

  list(filter: unknown): Asset[] {
    const f = (filter || {}) as MediaFilter;
    const where: string[] = [];
    const params: Record<string, string> = {};
    if (f.kind) {
      where.push('kind = :kind');
      params.kind = requireOneOf(f.kind, ASSET_KINDS, 'type');
    }
    if (f.folderId) {
      where.push('folder_id = :folder');
      params.folder = requireId(f.folderId);
    }
    if (f.search && typeof f.search === 'string' && f.search.trim()) {
      where.push("file_name LIKE :search ESCAPE '\\'");
      params.search = '%' + f.search.trim().slice(0, 100).replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    }
    const order = f.sort === 'oldest' ? 'created_at ASC' : f.sort === 'name' ? 'file_name COLLATE NOCASE' : f.sort === 'size' ? 'size DESC' : 'created_at DESC';
    return this.ctx.db.all<Asset>('SELECT ' + COLUMNS + ' FROM assets' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY ' + order, params);
  }

  stats(): MediaStats {
    const byKind = {} as Record<AssetKind, { count: number; bytes: number }>;
    ASSET_KINDS.forEach((k) => (byKind[k] = { count: 0, bytes: 0 }));
    let totalBytes = 0;
    let totalCount = 0;
    this.ctx.db.all<{ kind: AssetKind; n: number; bytes: number }>('SELECT kind, COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM assets GROUP BY kind').forEach((r) => {
      byKind[r.kind] = { count: r.n, bytes: r.bytes };
      totalBytes += r.bytes;
      totalCount += r.n;
    });
    return { totalBytes, quotaBytes: this.quotaBytes(), totalCount, byKind };
  }

  /* ---------------- folders ---------------- */

  listFolders(): Array<AssetFolder & { count: number }> {
    return this.ctx.db.all(
      'SELECT f.id, f.name, f.created_at AS createdAt, (SELECT COUNT(*) FROM assets a WHERE a.folder_id = f.id) AS count FROM asset_folders f ORDER BY f.name COLLATE NOCASE'
    );
  }

  createFolder(name: unknown): AssetFolder {
    const id = newId();
    try {
      this.ctx.db.run('INSERT INTO asset_folders (id, name, created_at) VALUES (:id, :n, :now)', { id, n: requireText(name, 'Folder name', 1, 100), now: nowIso() });
    } catch (e) {
      if (e instanceof UserError) throw e;
      throw new UserError('A folder with this name already exists.');
    }
    return this.listFolders().filter((f) => f.id === id)[0];
  }

  renameFolder(id: unknown, name: unknown): void {
    try {
      this.ctx.db.run('UPDATE asset_folders SET name = :n WHERE id = :id', { id: requireId(id), n: requireText(name, 'Folder name', 1, 100) });
    } catch (e) {
      if (e instanceof UserError) throw e;
      throw new UserError('A folder with this name already exists.');
    }
  }

  removeFolder(id: unknown): void {
    this.ctx.db.run('DELETE FROM asset_folders WHERE id = :id', { id: requireId(id) });
  }

  /* ---------------- files ---------------- */

  /** Copies a file into the library after type and size checks. */
  async importPath(source: string, folderId: string | null, expected?: AssetKind, fileName?: string): Promise<Asset> {
    const stat = fs.statSync(source);
    if (!stat.isFile()) throw new UserError('Not a file: ' + path.basename(source));
    const name = safeFileName(fileName || path.basename(source));
    const type = detectType(name, readHead(source));
    if (expected && !acceptable(expected, type.kind))
      throw new UserError('"' + name + '" is not a valid ' + expected + ' file (detected: ' + type.mimeType + ').');
    if (stat.size > SIZE_LIMITS[type.kind]) throw new UserError('"' + name + '" is too large for a ' + type.kind + ' file.');
    const stats = this.stats();
    if (stats.totalBytes + stat.size > stats.quotaBytes) throw new UserError('The media storage quota is full. Increase it in Settings > Storage & Paths.');
    if (type.kind === 'zip') {
      const validation = await validateZip(source, name);
      if (!validation.valid) throw new UserError('ZIP validation failed for "' + name + '": ' + validation.errors[0]);
    }
    fs.mkdirSync(this.ctx.paths.media, { recursive: true });
    const id = newId();
    const target = this.filePath(id);
    const copied = await hashAndCopy(source, target);
    const dims = type.kind === 'image' || type.kind === 'animation' ? imageSize(copied.head, type.mimeType) : null;
    const now = nowIso();
    this.ctx.db.run(
      'INSERT INTO assets (id, folder_id, kind, file_name, mime_type, size, sha256, width, height, created_at, updated_at) VALUES (:id, :f, :k, :n, :m, :s, :h, :w, :hh, :now, :now)',
      { id, f: folderId, k: type.kind, n: name, m: type.mimeType, s: copied.size, h: copied.sha256, w: dims ? dims.width : null, hh: dims ? dims.height : null, now }
    );
    audit(this.ctx, 'upload', 'asset', id, name);
    return this.get(id);
  }

  /** Opens a file dialog and imports the chosen files. */
  async upload(folderId: unknown, kind: unknown, multiple: unknown): Promise<Asset[]> {
    const folder = optionalId(folderId, 'folder');
    const expected = kind ? requireOneOf<AssetKind>(kind, ASSET_KINDS, 'type') : undefined;
    const files = await this.ctx.dialogs.openFiles({
      title: 'Upload files',
      filters: (expected && KIND_FILTERS[expected]) || ALL_FILES_FILTER,
      multiple: multiple !== false
    });
    const result: Asset[] = [];
    for (const file of files) result.push(await this.importPath(file, folder, expected));
    return result;
  }

  rename(id: unknown, fileName: unknown): Asset {
    const asset = this.get(id);
    const name = safeFileName(requireText(fileName, 'File name', 1, 150));
    this.ctx.db.run('UPDATE assets SET file_name = :n, updated_at = :now WHERE id = :id', { n: name, now: nowIso(), id: asset.id });
    return this.get(asset.id);
  }

  move(id: unknown, folderId: unknown): Asset {
    const asset = this.get(id);
    this.ctx.db.run('UPDATE assets SET folder_id = :f, updated_at = :now WHERE id = :id', { f: optionalId(folderId, 'folder'), now: nowIso(), id: asset.id });
    return this.get(asset.id);
  }

  async copy(id: unknown): Promise<Asset> {
    const asset = this.get(id);
    const ext = path.extname(asset.fileName);
    const base = asset.fileName.slice(0, asset.fileName.length - ext.length);
    return this.importPath(this.filePath(asset.id), asset.folderId, undefined, base + ' (copy)' + ext);
  }

  /** Replaces the stored file in place, so every reference keeps working. */
  async replace(id: unknown): Promise<Asset | null> {
    const asset = this.get(id);
    const files = await this.ctx.dialogs.openFiles({ title: 'Replace ' + asset.fileName, filters: KIND_FILTERS[asset.kind] || ALL_FILES_FILTER, multiple: false });
    if (files.length === 0) return null;
    const incoming = await this.importPath(files[0], asset.folderId, asset.kind);
    this.ctx.db.tx(() => {
      this.ctx.db.run(
        'UPDATE assets SET file_name = :n, mime_type = :m, size = :s, sha256 = :h, width = :w, height = :hh, kind = :k, updated_at = :now WHERE id = :id',
        { n: incoming.fileName, m: incoming.mimeType, s: incoming.size, h: incoming.sha256, w: incoming.width, hh: incoming.height, k: incoming.kind, now: nowIso(), id: asset.id }
      );
      this.ctx.db.run('DELETE FROM assets WHERE id = :id', { id: incoming.id });
    });
    fs.renameSync(this.filePath(incoming.id), this.filePath(asset.id));
    audit(this.ctx, 'replace', 'asset', asset.id, incoming.fileName);
    return this.get(asset.id);
  }

  references(id: unknown): AssetReference[] {
    const assetId = requireId(id);
    const like = '%"' + assetId + '"%';
    const refs: AssetReference[] = [];
    this.ctx.db.all<{ id: string; title: string }>('SELECT id, title FROM courses WHERE cover_asset_id = :id', { id: assetId }).forEach((r) => refs.push({ type: 'course', id: r.id, title: r.title }));
    this.ctx.db.all<{ id: string; title: string }>('SELECT id, title FROM sections WHERE doc LIKE :l', { l: like }).forEach((r) => refs.push({ type: 'section', id: r.id, title: r.title }));
    this.ctx.db.all<{ id: string; title: string }>('SELECT id, title FROM materials WHERE body LIKE :l', { l: like }).forEach((r) => refs.push({ type: 'material', id: r.id, title: r.title }));
    this.ctx.db
      .all<{ id: string; title: string }>('SELECT id, title FROM questions WHERE spec LIKE :l OR content LIKE :l', { l: like })
      .forEach((r) => refs.push({ type: 'question', id: r.id, title: r.title }));
    return refs;
  }

  remove(id: unknown, force: unknown): void {
    const asset = this.get(id);
    const refs = this.references(asset.id);
    if (refs.length > 0 && force !== true)
      throw new UserError('"' + asset.fileName + '" is used in ' + refs.length + ' place(s), e.g. ' + refs[0].type + ' "' + refs[0].title + '".');
    this.ctx.db.run('DELETE FROM assets WHERE id = :id', { id: asset.id });
    try {
      fs.unlinkSync(this.filePath(asset.id));
    } catch (e) {
      /* file already missing */
    }
    audit(this.ctx, 'delete', 'asset', asset.id, asset.fileName);
  }

  async saveAs(id: unknown): Promise<string | null> {
    const asset = this.get(id);
    const target = await this.ctx.dialogs.saveFile({ title: 'Save file', defaultPath: asset.fileName, filters: ALL_FILES_FILTER });
    if (!target) return null;
    fs.copyFileSync(this.filePath(asset.id), target);
    return target;
  }

  readText(id: unknown): string {
    const asset = this.get(id);
    if (asset.size > 2 * 1024 * 1024) throw new UserError('The file is too large to preview.');
    return fs.readFileSync(this.filePath(asset.id), 'utf8');
  }

  async validateZip(id: unknown): Promise<ZipValidation> {
    const asset = this.get(id);
    if (asset.kind !== 'zip') throw new UserError('Only ZIP files can be validated.');
    const result = await validateZip(this.filePath(asset.id), asset.fileName);
    if (result.sha256 !== asset.sha256) result.errors.unshift('The stored file was modified after upload (SHA-256 mismatch).');
    result.valid = result.errors.length === 0;
    return result;
  }

  /** Recomputes the SHA-256 of a stored file and compares it with the database. */
  verifyIntegrity(asset: Asset): Promise<boolean> {
    return new Promise((resolve) => {
      const hash = createHash('sha256');
      fs.createReadStream(this.filePath(asset.id))
        .on('data', (d) => hash.update(d))
        .on('error', () => resolve(false))
        .on('end', () => resolve(hash.digest('hex') === asset.sha256));
    });
  }

  /** Deletes assets no content refers to. Returns the number removed. */
  removeUnused(): number {
    let removed = 0;
    this.list({}).forEach((a) => {
      if (this.references(a.id).length === 0) {
        this.remove(a.id, true);
        removed += 1;
      }
    });
    return removed;
  }
}
