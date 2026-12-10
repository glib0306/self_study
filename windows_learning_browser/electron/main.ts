/**
 * Electron main process of the Learning Explorer (Windows Learning Browser).
 *
 * Security model: the UI runs with context isolation, the Chromium sandbox and
 * no Node integration; it reaches the main process only through the "le:api"
 * channel (preload.ts, api.ts). Course content is decrypted here, in memory,
 * after license verification; assets reach the page through the pe-asset://
 * protocol without touching the disk. Navigation and new windows are blocked;
 * the only device permission granted is the camera (face sign-in, QR scanning),
 * and only to the app's own page.
 */
import { execFile } from 'child_process';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, protocol, safeStorage, session, shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import jsQR from 'jsqr';
import { ASSET_SCHEME } from '../shared/domain';
import { Api, createApi, dispatch, Shell } from './api';
import { Db } from './db/database';
import { Ctx, Dialogs } from './services/context';
import { getMachineId } from './services/machine';
import { databaseCodec, makeSecretBox } from './services/secureStore';
import { runSelfTest } from './selfTest';
import { decodeBmp, isBmp } from './util/bmp';
import { UserError } from './util/common';

const APP_SCHEME = 'app';
const APP_HOST = 'explorer';
const WINDOW_TITLE = 'Self-Learning Support Program \u2013 Learning Explorer (Windows)';
const DEV_URL = process.env.LE_DEV_URL || '';
const arg = (name: string) => {
  const a = process.argv.filter((x) => x.indexOf('--' + name + '=') === 0)[0];
  return a ? a.slice(name.length + 3) : '';
};
const SELF_TEST_DIR = arg('self-test') ? path.resolve(arg('self-test')) : '';

if (SELF_TEST_DIR) {
  fs.mkdirSync(SELF_TEST_DIR, { recursive: true });
  app.setPath('userData', path.join(SELF_TEST_DIR, 'profile'));
}

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: ASSET_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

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
    dialog.showErrorBox('Learning Explorer could not start', e instanceof Error ? e.message : String(e));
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
  // Refreshed in the background (PowerShell can take a moment to start).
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

function registerProtocols(api: Api): void {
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
  protocol.registerBufferProtocol(ASSET_SCHEME, (request, callback) => {
    const url = new URL(request.url);
    const id = url.pathname.replace(/^\/+/, '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return callback({ error: -10 });
    api.library
      .asset(id)
      .then((a) => {
        if (!a) return callback({ error: -6 });
        callback({ data: a.data, mimeType: a.mimeType, headers: { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
      })
      .catch(() => callback({ error: -2 }));
  });
}

function isOwnPage(url: string): boolean {
  return DEV_URL ? url.indexOf(DEV_URL) === 0 : url.indexOf(APP_SCHEME + '://' + APP_HOST) === 0;
}

function hardenSession(): void {
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission === 'clipboard-sanitized-write') return callback(true);
    // Camera only (no microphone), only for the app's own page.
    if (permission === 'media') {
      const types = (details as { mediaTypes?: string[] }).mediaTypes || [];
      return callback(isOwnPage(wc.getURL()) && types.length > 0 && types.every((t) => t === 'video'));
    }
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => {
    if (permission === 'clipboard-sanitized-write') return true;
    if (permission === 'media') return !!wc && isOwnPage(origin + '/');
    return false;
  });
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isOwnPage(url)) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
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

async function start(): Promise<void> {
  const userData = app.getPath('userData');
  const dataDir = path.join(userData, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const secrets = makeSecretBox({
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (data) => safeStorage.decryptString(data)
  });
  const codec = databaseCodec(path.join(dataDir, 'db.key'), secrets);
  const dbFile = path.join(dataDir, 'learning.db');
  const restoreFile = path.join(dataDir, 'restore-pending.db');
  if (fs.existsSync(restoreFile)) {
    const plain = fs.readFileSync(restoreFile);
    if (fs.existsSync(dbFile)) fs.copyFileSync(dbFile, dbFile + '.before-restore');
    fs.writeFileSync(dbFile, codec ? codec.encode(plain) : plain);
    fs.unlinkSync(restoreFile);
  }
  db = await Db.open(dbFile, path.dirname(require.resolve('sql.js')), codec);

  const documentsDir = SELF_TEST_DIR ? path.join(SELF_TEST_DIR, 'documents') : app.getPath('documents');
  const downloadsDir = SELF_TEST_DIR ? path.join(SELF_TEST_DIR, 'downloads') : app.getPath('downloads');
  const ctx: Ctx = {
    db,
    userDataDir: userData,
    appVersion: app.getVersion(),
    machineId: getMachineId(path.join(dataDir, 'machine-id'), SELF_TEST_DIR ? arg('machine-id') : ''),
    student: null,
    dialogs: makeDialogs(),
    secrets,
    emit: (event, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('le:event', event, payload);
    }
  };
  const shellImpl: Shell = {
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    async printToPdf(defaultName) {
      if (!mainWindow) return null;
      const r = await dialog.showSaveDialog(mainWindow, { title: 'Export PDF', defaultPath: defaultName, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
      if (r.canceled || !r.filePath) return null;
      const pdf = await mainWindow.webContents.printToPDF({ printBackground: true, landscape: true, pageSize: 'A4' });
      fs.writeFileSync(r.filePath, pdf);
      return r.filePath;
    },
    print() {
      return new Promise((resolve) => {
        if (!mainWindow) return resolve();
        mainWindow.webContents.print({ printBackground: true }, () => resolve());
      });
    },
    async openPath(target) {
      const err = await shell.openPath(target);
      if (err) throw new UserError(err);
    },
    showItemInFolder: (target) => shell.showItemInFolder(target),
    clearBrowserCache: () => session.defaultSession.clearCache(),
    scheduleRestore() {
      setTimeout(() => {
        app.relaunch();
        app.quit();
      }, 300);
    },
    diskSpace
  };
  const api = createApi(ctx, { documentsDir, downloadsDir, decodeQr: decodeQrFile, shell: shellImpl, restoreFile });
  fs.mkdirSync(api.settings.get().coursesDir, { recursive: true });

  ipcMain.handle('le:api', async (event, channel: string, args: unknown[]) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return { ok: false, error: 'Request rejected.' };
    try {
      const value = await dispatch(api, ctx, channel, args);
      return { ok: true, value: value === undefined ? null : value };
    } catch (e) {
      if (!(e instanceof UserError)) console.error('[api]', channel, e);
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  registerProtocols(api);
  hardenSession();
  if (!DEV_URL) Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1180,
    minHeight: 720,
    show: false,
    title: WINDOW_TITLE,
    backgroundColor: '#1e3a8a',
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
  await mainWindow.loadURL(DEV_URL || APP_SCHEME + '://' + APP_HOST + '/index.html');

  if (SELF_TEST_DIR) {
    const code = await runSelfTest(SELF_TEST_DIR, mainWindow, ctx, api, { facesDir: arg('faces') });
    db.close();
    app.exit(code);
  }
}

app.on('window-all-closed', () => {
  app.quit();
});

app.on('will-quit', () => {
  if (db) {
    try {
      db.close();
    } catch (e) {
      /* already closed */
    }
    db = null;
  }
});
