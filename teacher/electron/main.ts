/**
 * Electron main process of the Teacher app.
 *
 * Security model: the UI runs with context isolation, the Chromium sandbox and
 * no Node integration; it reaches the main process only through the "tc:api"
 * channel (preload.ts, api.ts). Navigation and new windows are blocked; the
 * only device permission granted is the camera (face sign-in) for the app's
 * own page.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, safeStorage, session, shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { createApi, dispatch, Shell } from './api';
import { Db } from './db/database';
import { Ctx, Dialogs, SecretBox } from './services/context';
import { runSelfTest } from './selfTest';
import { UserError } from './util/common';

const APP_SCHEME = 'app';
const APP_HOST = 'teacher';
const DEV_URL = process.env.PE_DEV_URL || '';
const selfTestArg = process.argv.filter((a) => a.indexOf('--self-test=') === 0)[0];
const SELF_TEST_DIR = selfTestArg ? path.resolve(selfTestArg.slice('--self-test='.length)) : '';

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
    dialog.showErrorBox('Teacher could not start', e instanceof Error ? e.stack || e.message : String(e));
    app.exit(1);
  });
}

function rendererDir(): string {
  return path.join(__dirname, '..', '..', 'out');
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
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    // Camera only (no microphone), only for the app's own page.
    if (permission === 'media') {
      const types = (details as { mediaTypes?: string[] }).mediaTypes || [];
      return callback(isOwnPage(wc.getURL()) && types.length > 0 && types.every((t) => t === 'video'));
    }
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => permission === 'media' && !!wc && isOwnPage(origin + '/'));
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isOwnPage(url)) event.preventDefault();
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
      const r = await dialog.showSaveDialog(mainWindow as BrowserWindow, { title: o.title, defaultPath: path.join(app.getPath('documents'), o.defaultPath), filters: o.filters });
      return r.canceled || !r.filePath ? null : r.filePath;
    }
  };
}

function makeSecrets(): SecretBox {
  const check = () => {
    if (!safeStorage.isEncryptionAvailable()) throw new UserError('Secure storage is not available.');
  };
  return {
    available: () => safeStorage.isEncryptionAvailable(),
    protect(plain) {
      check();
      return safeStorage.encryptString(plain.toString('base64')).toString('base64');
    },
    unprotect(stored) {
      check();
      return Buffer.from(safeStorage.decryptString(Buffer.from(stored, 'base64')), 'base64');
    }
  };
}

async function start(): Promise<void> {
  const dataDir = path.join(app.getPath('userData'), 'data');
  db = await Db.open(path.join(dataDir, 'teacher.db'), path.dirname(require.resolve('sql.js')));
  const ctx: Ctx = { db, dialogs: makeDialogs(), secrets: makeSecrets(), appVersion: app.getVersion(), teacher: null };

  const shellImpl: Shell = {
    async printToPdf() {
      if (!mainWindow) return null;
      const target = await ctx.dialogs.saveFile({ title: 'Export PDF', defaultPath: 'report-' + new Date().toISOString().slice(0, 10) + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
      if (!target) return null;
      fs.writeFileSync(target, await mainWindow.webContents.printToPDF({ printBackground: true, landscape: true, pageSize: 'A4' }));
      return target;
    },
    print() {
      return new Promise((resolve) => {
        if (!mainWindow) return resolve();
        mainWindow.webContents.print({ printBackground: true }, () => resolve());
      });
    }
  };
  const api = createApi(ctx, shellImpl);

  ipcMain.handle('tc:api', async (event, channel: string, args: unknown[]) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return { ok: false, error: 'Request rejected.' };
    try {
      const value = await dispatch(api, ctx, String(channel), args);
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
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: 'Self-Learning Support Program - Teacher',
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
    if (!SELF_TEST_DIR) mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.on('closed', () => (mainWindow = null));
  await mainWindow.loadURL(DEV_URL || APP_SCHEME + '://' + APP_HOST + '/index.html');

  if (SELF_TEST_DIR) {
    const code = await runSelfTest(SELF_TEST_DIR, mainWindow, ctx);
    db.close();
    app.exit(code);
  }
}

app.on('window-all-closed', () => app.quit());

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
