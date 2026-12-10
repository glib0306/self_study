/**
 * Electron main process of the Problem Editor.
 *
 * Security model: the UI runs with context isolation, the Chromium sandbox and
 * no Node integration; it reaches the main process only through the "pe:api"
 * channel (see preload.ts and api.ts). Navigation, new windows and device
 * permission requests are blocked.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, protocol, safeStorage, session, shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import jsQR from 'jsqr';
import { ASSET_SCHEME } from '../shared/domain';
import { createApi, dispatch, Shell } from './api';
import { Db } from './db/database';
import { PrefsStore } from './prefs';
import { AuthService } from './services/auth';
import { applyStaged } from './services/backup';
import { Ctx, Dialogs } from './services/context';
import { KeyStore } from './services/keyStore';
import { databaseCodec } from './services/dbCodec';
import { runSelfTest } from './selfTest';
import { UserError } from './util/common';

const APP_SCHEME = 'app';
const APP_HOST = 'editor';
const DEV_URL = process.env.PE_DEV_URL || '';
const selfTestArg = process.argv.filter((a) => a.indexOf('--self-test=') === 0)[0];
const SELF_TEST_DIR = selfTestArg ? path.resolve(selfTestArg.slice('--self-test='.length)) : '';

if (SELF_TEST_DIR) {
  fs.mkdirSync(SELF_TEST_DIR, { recursive: true });
  app.setPath('userData', path.join(SELF_TEST_DIR, 'profile'));
}

const prefs = new PrefsStore(
  path.join(app.getPath('userData'), 'prefs.json'),
  SELF_TEST_DIR ? path.join(SELF_TEST_DIR, 'documents') : app.getPath('documents')
);
if (!prefs.get().hardwareAcceleration) app.disableHardwareAcceleration();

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
    dialog.showErrorBox('Problem Editor could not start', e instanceof Error ? e.stack || e.message : String(e));
    app.exit(1);
  });
}

function rendererDir(): string {
  return path.join(__dirname, '..', '..', 'out');
}

function registerProtocols(mediaDir: () => string): void {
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
  protocol.registerFileProtocol(ASSET_SCHEME, (request, callback) => {
    try {
      const url = new URL(request.url);
      const id = url.pathname.replace(/^\/+/, '');
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !db) return callback({ error: -10 });
      const row = db.get<{ mimeType: string }>('SELECT mime_type AS mimeType FROM assets WHERE id = :id', { id });
      if (!row) return callback({ error: -6 });
      callback({ path: path.join(mediaDir(), id), mimeType: row.mimeType, headers: { 'X-Content-Type-Options': 'nosniff' } });
    } catch (e) {
      callback({ error: -2 });
    }
  });
}

function hardenSession(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (event, url) => {
      const allowed = DEV_URL ? url.indexOf(DEV_URL) === 0 : url.indexOf(APP_SCHEME + '://' + APP_HOST) === 0;
      if (!allowed) event.preventDefault();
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
      const r = await dialog.showOpenDialog(mainWindow as BrowserWindow, {
        title: o.title,
        filters: o.filters,
        properties: o.multiple ? ['openFile', 'multiSelections'] : ['openFile']
      });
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

/** Decodes a QR code from an image file (PNG/JPEG/BMP/GIF) with jsQR, as in the Learning Explorer. */
function decodeQrFile(file: string): string | null {
  if (fs.statSync(file).size > 20 * 1024 * 1024) throw new UserError('The image is too large.');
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

async function start(): Promise<void> {
  const userData = app.getPath('userData');
  const staging = path.join(userData, 'restore-staging');
  const p = prefs.get();
  const dbFile = path.join(p.paths.projects, 'problem_editor.db');
  if (fs.existsSync(path.join(userData, 'restore-pending')) && fs.existsSync(staging)) {
    applyStaged(staging, dbFile, p.paths.media, path.join(userData, 'keys'));
    fs.unlinkSync(path.join(userData, 'restore-pending'));
  }
  Object.keys(p.paths).forEach((k) => fs.mkdirSync((p.paths as unknown as Record<string, string>)[k], { recursive: true }));

  const wasmDir = path.join(path.dirname(require.resolve('sql.js')));
  const protector = {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain: string) => safeStorage.encryptString(plain),
    decrypt: (data: Buffer) => safeStorage.decryptString(data)
  };
  db = await Db.open(dbFile, wasmDir, databaseCodec(path.join(userData, 'keys'), protector));

  const ctx: Ctx = {
    db,
    paths: p.paths,
    userDataDir: userData,
    appVersion: app.getVersion(),
    session: { user: null },
    dialogs: makeDialogs(),
    emit: (event, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('pe:event', event, payload);
    }
  };
  const keys = new KeyStore(path.join(userData, 'keys'), protector);
  const shellImpl: Shell = {
    electronVersion: process.versions.electron,
    decodeQrImage: decodeQrFile,
    async openPath(target) {
      const err = await shell.openPath(target);
      if (err) throw new UserError(err);
    },
    showItemInFolder: (target) => shell.showItemInFolder(target),
    relaunch() {
      app.relaunch();
      app.quit();
    },
    applyZoom(percent) {
      if (mainWindow) mainWindow.webContents.setZoomFactor(Math.max(0.5, Math.min(2, percent / 100)));
    },
    getPrefs: () => prefs.get(),
    updatePrefs: (patch) => prefs.update(patch),
    scheduleRestore(dir) {
      fs.writeFileSync(path.join(userData, 'restore-pending'), dir, 'utf8');
      setTimeout(() => {
        app.relaunch();
        app.quit();
      }, 300);
    }
  };
  if (!SELF_TEST_DIR) new AuthService(ctx).ensureDefaultAdmin();
  const api = createApi(ctx, keys, shellImpl);

  ipcMain.handle('pe:api', async (event, channel: string, args: unknown[]) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return { ok: false, error: 'Request rejected.' };
    try {
      const value = await dispatch(api, ctx, channel, args);
      return { ok: true, value: value === undefined ? null : value };
    } catch (e) {
      if (!(e instanceof UserError)) console.error('[api]', channel, e);
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  registerProtocols(() => ctx.paths.media);
  hardenSession();
  if (!DEV_URL) Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1180,
    minHeight: 720,
    show: false,
    title: 'Self-Learning Support Program - Problem Editor',
    backgroundColor: '#0f2557',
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
    shellImpl.applyZoom(api.settings.get().uiScale);
    if (!SELF_TEST_DIR) mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.on('closed', () => (mainWindow = null));
  await mainWindow.loadURL(DEV_URL || APP_SCHEME + '://' + APP_HOST + '/index.html');

  if (SELF_TEST_DIR) {
    const code = await runSelfTest(SELF_TEST_DIR, mainWindow, ctx, api, keys);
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
