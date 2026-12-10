/**
 * Electron main process of the QR License Number Generator (SRS 8).
 *
 * Security model: the UI runs with context isolation, the Chromium sandbox and
 * no Node integration; it reaches the main process only through the "lg:api"
 * channel (preload.ts, api.ts), which checks sign-in and role permissions.
 * Keys, content keys and the database are protected with Windows DPAPI; no
 * key material is part of the application. The app works offline: it makes
 * no network requests, and navigation and new windows are blocked.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, protocol, safeStorage, session, shell } from 'electron';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import jsQR from 'jsqr';
import { createApi, dispatch, Shell } from './api';
import { Db } from './db/database';
import { AuthService } from './services/auth';
import { Ctx, Dialogs } from './services/context';
import { databaseCodec, makeSecretBox } from './services/secureStore';
import { runSelfTest } from './selfTest';
import { decodeBmp, isBmp } from './util/bmp';
import { UserError } from './util/common';

const APP_SCHEME = 'app';
const APP_HOST = 'generator';
const WINDOW_TITLE = 'Self-Learning Support Program \u2013 QR License Number Generator';
const DEV_URL = process.env.LG_DEV_URL || '';
const arg = (name: string) => {
  const a = process.argv.filter((x) => x.indexOf('--' + name + '=') === 0)[0];
  return a ? a.slice(name.length + 3) : '';
};
const SELF_TEST_DIR = arg('self-test') ? path.resolve(arg('self-test')) : '';

if (SELF_TEST_DIR) {
  fs.mkdirSync(SELF_TEST_DIR, { recursive: true });
  app.setPath('userData', path.join(SELF_TEST_DIR, 'profile'));
}

protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let mainWindow: BrowserWindow | null = null;
let db: Db | null = null;

if (!SELF_TEST_DIR && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(start).catch((e) => {
    dialog.showErrorBox('QR License Number Generator could not start', e instanceof Error ? e.message : String(e));
    app.exit(1);
  });
}

function rendererDir(): string {
  return path.join(__dirname, '..', '..', 'out');
}

/** Decodes a QR code from an image file (PNG/JPEG/BMP/GIF) with jsQR. */
export function decodeQrFile(file: string): string | null {
  // nativeImage cannot read BMP, the format the QR License Number Generator saves (util/bmp.ts).
  const bytes = fs.readFileSync(file);
  if (isBmp(bytes)) {
    const bmp = decodeBmp(bytes);
    if (!bmp) throw new UserError('This BMP image format is not supported. Save the QR code as PNG, JPEG or a 24-bit BMP.');
    const found = jsQR(bmp.data, bmp.width, bmp.height, { inversionAttempts: 'attemptBoth' });
    return found ? found.data : null;
  }
  let img = nativeImage.createFromPath(file);
  if (img.isEmpty()) throw new UserError('The image could not be read.');
  if (img.getSize().width > 1600) img = img.resize({ width: 1600, quality: 'best' });
  const { width, height } = img.getSize();
  const bgra = img.toBitmap();
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = bgra[i * 4 + 2];
    rgba[i * 4 + 1] = bgra[i * 4 + 1];
    rgba[i * 4 + 2] = bgra[i * 4];
    rgba[i * 4 + 3] = 255;
  }
  const code = jsQR(rgba, width, height, { inversionAttempts: 'attemptBoth' });
  return code ? code.data : null;
}

let diskCache: { at: number; dir: string; value: { free: number; total: number } | null } | null = null;
function diskSpace(dir: string): { free: number; total: number } | null {
  if (diskCache && diskCache.dir === dir && Date.now() - diskCache.at < 60000) return diskCache.value;
  const drive = (path.parse(path.resolve(dir)).root || 'C:\\').slice(0, 1);
  diskCache = { at: Date.now(), dir, value: diskCache && diskCache.dir === dir ? diskCache.value : null };
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', '$d = Get-PSDrive ' + drive + '; Write-Output ($d.Free); Write-Output ($d.Used)'],
    { windowsHide: true, timeout: 15000 },
    (err, out) => {
      if (err || !diskCache) return;
      const nums = String(out).trim().split(/\s+/).map(Number);
      if (nums.length >= 2 && nums.every((n) => isFinite(n))) diskCache.value = { free: nums[0], total: nums[0] + nums[1] };
    }
  );
  return diskCache.value;
}

function registerProtocol(): void {
  const root = rendererDir();
  protocol.registerFileProtocol(APP_SCHEME, (request, callback) => {
    try {
      const url = new URL(request.url);
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      if (rel === '' || rel.slice(-1) === '/') rel += 'index.html';
      let file = path.normalize(path.join(root, rel));
      if (file.indexOf(root) !== 0) return callback({ error: -10 });
      if (!fs.existsSync(file) && path.extname(file) === '') file = fs.existsSync(file + '.html') ? file + '.html' : path.join(root, 'index.html');
      callback({ path: file });
    } catch (e) {
      callback({ error: -2 });
    }
  });
}

function isOwnPage(url: string): boolean {
  return DEV_URL ? url.indexOf(DEV_URL) === 0 : url.indexOf(APP_SCHEME + '://' + APP_HOST) === 0;
}

function hardenSession(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isOwnPage(url) && url.indexOf('data:text/html') !== 0) event.preventDefault();
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

function makeDialogs(): Dialogs {
  return {
    async openFiles(o) {
      const r = await dialog.showOpenDialog(mainWindow as BrowserWindow, { title: o.title, filters: o.filters, properties: o.multiple ? ['openFile', 'multiSelections'] : ['openFile'] });
      return r.canceled ? [] : r.filePaths;
    },
    async saveFile(o) {
      const r = await dialog.showSaveDialog(mainWindow as BrowserWindow, { title: o.title, defaultPath: o.defaultPath, filters: o.filters });
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    async openDirectory(o) {
      const r = await dialog.showOpenDialog(mainWindow as BrowserWindow, { title: o.title, defaultPath: o.defaultPath, properties: ['openDirectory', 'createDirectory'] });
      return r.canceled ? null : r.filePaths[0] || null;
    }
  };
}

/** Loads an HTML document (license cards, reports) into a hidden, script-free window. */
async function htmlWindow(html: string): Promise<BrowserWindow> {
  const w = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const tmp = path.join(app.getPath('temp'), 'qrlg-print-' + process.pid + '-' + Date.now() + '.html');
  fs.writeFileSync(tmp, html, 'utf8');
  try {
    await w.loadFile(tmp);
  } finally {
    setTimeout(() => fs.unlink(tmp, () => undefined), 60000);
  }
  return w;
}

/** Applies a restore prepared by Settings > Database before the database is opened. */
function applyPendingRestore(dataDir: string, dbFile: string, keyFile: string, codec: ReturnType<typeof databaseCodec>, secrets: ReturnType<typeof makeSecretBox>): void {
  const pending = path.join(dataDir, 'restore-pending');
  const backup = (f: string) => {
    if (fs.existsSync(f)) fs.copyFileSync(f, f + '.before-restore');
  };
  if (fs.existsSync(pending)) {
    backup(dbFile);
    fs.copyFileSync(pending, dbFile);
    fs.unlinkSync(pending);
    if (fs.existsSync(pending + '.keys')) {
      backup(keyFile);
      fs.copyFileSync(pending + '.keys', keyFile);
      fs.unlinkSync(pending + '.keys');
    }
  }
  if (fs.existsSync(pending + '.plain')) {
    backup(dbFile);
    const plain = fs.readFileSync(pending + '.plain');
    fs.writeFileSync(dbFile, codec ? codec.encode(plain) : plain);
    fs.unlinkSync(pending + '.plain');
    if (fs.existsSync(pending + '.portablekeys')) {
      const k = JSON.parse(fs.readFileSync(pending + '.portablekeys', 'utf8'));
      backup(keyFile);
      fs.mkdirSync(path.dirname(keyFile), { recursive: true });
      fs.writeFileSync(
        keyFile,
        JSON.stringify(
          {
            createdAt: k.createdAt,
            issuerPublicKey: k.issuerPublicKey,
            issuerPrivateKey: secrets.protect(Buffer.from(k.issuerPrivateKeyPem, 'utf8')),
            escrowPublicKey: k.escrowPublicKey,
            escrowPrivateKey: secrets.protect(Buffer.from(k.escrowPrivateKeyPem, 'utf8'))
          },
          null,
          2
        ),
        'utf8'
      );
      fs.unlinkSync(pending + '.portablekeys');
    }
  }
}

/**
 * After a portable restore: protects the restored course content keys for
 * this Windows account (the DPAPI-protected copies in the database came from
 * the account that made the backup).
 */
function applyPendingContentKeys(target: Db, file: string, secrets: ReturnType<typeof makeSecretBox>): void {
  if (!fs.existsSync(file)) return;
  try {
    const keys = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>;
    target.tx(() =>
      Object.keys(keys).forEach((id) => target.run('UPDATE packages SET protected_cek = :k WHERE id = :id', { k: secrets.protect(Buffer.from(String(keys[id]), 'base64')), id }))
    );
    target.flush();
  } catch (e) {
    console.error('[restore] content keys', e);
  } finally {
    fs.unlinkSync(file);
  }
}

async function start(): Promise<void> {
  const userData = app.getPath('userData');
  const dataDir = path.join(userData, 'data');
  const keyDir = path.join(userData, 'keys');
  fs.mkdirSync(dataDir, { recursive: true });
  const secrets = makeSecretBox({
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (data) => safeStorage.decryptString(data)
  });
  const codec = databaseCodec(path.join(dataDir, 'db.key'), secrets);
  const dbFile = path.join(dataDir, 'generator.db');
  applyPendingRestore(dataDir, dbFile, path.join(keyDir, 'generator-keys.json'), codec, secrets);
  db = await Db.open(dbFile, path.dirname(require.resolve('sql.js')), codec);
  applyPendingContentKeys(db, path.join(dataDir, 'restore-pending.contentkeys'), secrets);

  const ctx: Ctx = { db, userDataDir: userData, appVersion: app.getVersion(), user: null, dialogs: makeDialogs(), secrets };
  const shellImpl: Shell = {
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    async printHtml(html) {
      const w = await htmlWindow(html);
      await new Promise<void>((resolve) => w.webContents.print({ printBackground: true }, () => resolve()));
      w.destroy();
    },
    async pdfHtml(html, defaultName) {
      const target = await ctx.dialogs.saveFile({ title: 'Save as PDF', defaultPath: defaultName, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
      if (!target) return null;
      const w = await htmlWindow(html);
      try {
        fs.writeFileSync(target, await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4' }));
      } finally {
        w.destroy();
      }
      return target;
    },
    async openPath(target) {
      const err = await shell.openPath(target);
      if (err) throw new UserError(err);
    },
    showItemInFolder: (target) => shell.showItemInFolder(target),
    decodeQr: decodeQrFile,
    diskSpace,
    scheduleRestart() {
      setTimeout(() => {
        app.relaunch();
        app.quit();
      }, 300);
    },
    quit: () => setTimeout(() => app.quit(), 300)
  };
  if (!SELF_TEST_DIR) new AuthService(ctx).ensureDefaultAdmin();
  const api = createApi(ctx, { dataDir, shell: shellImpl, keyDir, restoreFile: path.join(dataDir, 'restore-pending') });
  try {
    api.autoBackup(false);
  } catch (e) {
    console.error('[backup]', e);
  }

  ipcMain.handle('lg:api', async (event, channel: string, args: unknown[]) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return { ok: false, error: 'Request rejected.' };
    try {
      const value = await dispatch(api, ctx, channel, args);
      return { ok: true, value: value === undefined ? null : value };
    } catch (e) {
      if (!(e instanceof UserError)) console.error('[api]', channel, e);
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  registerProtocol();
  hardenSession();
  if (!DEV_URL) Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1180,
    minHeight: 720,
    show: false,
    title: WINDOW_TITLE,
    backgroundColor: '#163a96',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: !!DEV_URL || !!SELF_TEST_DIR
    }
  });
  mainWindow.on('page-title-updated', (e) => e.preventDefault());
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow) return;
    if (!SELF_TEST_DIR) mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.on('closed', () => (mainWindow = null));
  app.on('before-quit', () => {
    if (db) db.flush();
  });
  await mainWindow.loadURL(DEV_URL || APP_SCHEME + '://' + APP_HOST + '/index.html');

  if (SELF_TEST_DIR) {
    const code = await runSelfTest(SELF_TEST_DIR, mainWindow, ctx, api);
    db.close();
    app.exit(code);
  }
}
