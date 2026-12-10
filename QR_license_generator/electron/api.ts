/**
 * The main-process API reachable from the renderer through the "lg:api" IPC
 * channel. Only methods listed here can be called; everything except the
 * sign-in group requires a signed-in administrator, and each group requires a
 * role permission (SRS 10: role-based access control). Arguments are
 * validated by the services.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GeneratorSettings, LicenseFilter, Permission, StorageInfo, SystemInfo } from '../shared/generator';
import { AuthService } from './services/auth';
import { audit, can, Ctx, requirePermission } from './services/context';
import { KeyService } from './services/keys';
import { LicenseService } from './services/licenses';
import { PackageService } from './services/packages';
import { ScoreCodeService } from './services/scoreCodes';
import { ReportService } from './services/reports';
import { SettingsService, validateSettings } from './services/settings';
import { decryptBackup, encryptBackup } from './services/secureStore';
import { StudentService } from './services/students';
import { SyncService } from './services/sync';
import { nowIso, parseJson, requireId, requireIds, safeFileName, UserError } from './util/common';

/** Electron-specific operations supplied by main.ts. */
export interface Shell {
  electronVersion: string;
  chromeVersion: string;
  /** Prints an HTML document (license cards, reports). */
  printHtml(html: string): Promise<void>;
  /** Saves an HTML document as PDF; returns the file or null when cancelled. */
  pdfHtml(html: string, defaultName: string): Promise<string | null>;
  openPath(target: string): Promise<void>;
  showItemInFolder(target: string): void;
  decodeQr(file: string): string | null;
  diskSpace(dir: string): { free: number; total: number } | null;
  scheduleRestart(): void;
  quit(): void;
}

export const BUILD_NUMBER = '1000';

interface PortableBackup {
  format: 'qrlg-backup';
  formatVersion: 1;
  createdAt: string;
  database: string;
  keys: string | null;
  /**
   * Course content keys by package id. In the database they are protected
   * with Windows DPAPI, which only this Windows account can open; on restore
   * they are protected again for the account that restores.
   */
  contentKeys?: Record<string, string>;
}

export function createApi(ctx: Ctx, deps: { dataDir: string; shell: Shell; keyDir: string; restoreFile: string }) {
  const settings = new SettingsService(ctx, deps.dataDir);
  const auth = new AuthService(ctx);
  const keys = new KeyService(ctx, () => settings.get().organizationName);
  const packages = new PackageService(ctx, keys, () => settings.get());
  const students = new StudentService(ctx, () => settings.get().maxDevicesPerStudent);
  const licenses = new LicenseService(ctx, keys, packages, students);
  const sync = new SyncService(ctx, keys, students);
  const scoreCodes = new ScoreCodeService(ctx, keys);
  const reports = new ReportService(ctx, licenses, keys, sync);
  const shell = deps.shell;

  const backupDir = () => settings.get().backupDir;
  const keyFile = path.join(deps.keyDir, 'generator-keys.json');

  /** Same-account backup: the encrypted database file (and key file) as they are; restorable on this Windows account. */
  function autoBackup(force = false): string | null {
    const s = settings.get();
    const last = settings.internal('lastBackupAt');
    if (!force && (!s.autoBackup || (last && Date.now() - new Date(last).getTime() < s.backupEveryDays * 86400000))) return null;
    ctx.db.flush();
    fs.mkdirSync(s.backupDir, { recursive: true });
    const stamp = nowIso().slice(0, 16).replace(/[-:T]/g, '');
    const target = path.join(s.backupDir, 'qrlg-' + stamp + '.lgdb');
    fs.copyFileSync(ctx.db.file, target);
    if (fs.existsSync(keyFile)) fs.copyFileSync(keyFile, target.replace(/\.lgdb$/, '.lgkeys'));
    settings.setInternal('lastBackupAt', nowIso());
    // Keep the 10 most recent automatic backups.
    const old = fs.readdirSync(s.backupDir).filter((f) => /^qrlg-\d+\.lgdb$/.test(f)).sort().reverse().slice(10);
    old.forEach((f) => {
      try {
        fs.unlinkSync(path.join(s.backupDir, f));
        fs.unlinkSync(path.join(s.backupDir, f.replace(/\.lgdb$/, '.lgkeys')));
      } catch (e) {
        /* already gone */
      }
    });
    return target;
  }

  /** Licenses for one print job / PDF (each card carries a QR image). */
  function cardIds(ids: unknown): string[] {
    if (Array.isArray(ids) && ids.length > 2000) throw new UserError('Print at most 2000 license cards at a time (' + ids.length + ' selected).');
    return requireIds(ids, 'licenses', 2000);
  }

  const handlers = {
    app: {
      info: () => ({ version: ctx.appVersion, build: BUILD_NUMBER }),
      appearance: () => settings.appearance()
    },
    auth: {
      status: () => auth.status(),
      setup: (u: unknown, d: unknown, p: unknown) => auth.setup(u, d, p),
      login: (u: unknown, p: unknown) => auth.login(u, p),
      logout: () => auth.logout(),
      changePassword: (c: unknown, n: unknown) => auth.changeOwnPassword(c, n),
      permissions: (): Permission[] => (['licenses', 'courses', 'students', 'reports', 'settings', 'users', 'keys'] as Permission[]).filter((p) => can(ctx, p))
    },
    users: {
      list: () => auth.list(),
      create: (u: unknown, d: unknown, r: unknown, p: unknown) => auth.create(u, d, r, p),
      update: (id: string, d: unknown, r: unknown, s: unknown) => auth.update(requireId(id), d, r, s),
      resetPassword: (id: string, p: unknown) => auth.resetPassword(requireId(id), p),
      remove: (id: string) => auth.remove(requireId(id))
    },
    dashboard: {
      data: () => reports.dashboard()
    },
    keys: {
      status: () => keys.status(),
      /** Per-organisation escrow: Problem Editors that import this key wrap content keys for it, not for the product key. */
      organizationKeys: () => keys.organizationKeys(),
      exportOrganizationKey: async () => {
        const file = keys.organizationPublicFile();
        const target = await ctx.dialogs.saveFile({
          title: 'Organisation key for the Problem Editor',
          defaultPath: safeFileName(file.name) + '.slsporg',
          filters: [{ name: 'Organisation key', extensions: ['slsporg'] }]
        });
        if (!target) return null;
        fs.writeFileSync(target, JSON.stringify(file, null, 2), 'utf8');
        audit(ctx, 'export', 'organization_key', null, 'public ' + file.fingerprint.slice(0, 16));
        return target;
      },
      exportOrganizationTransfer: async (password: unknown) => {
        const t = keys.exportOrganizationTransfer(String(password || ''));
        const target = await ctx.dialogs.saveFile({
          title: 'Organisation key for another generator',
          defaultPath: safeFileName(t.name) + '.slsporgkey',
          filters: [{ name: 'Organisation key transfer', extensions: ['slsporgkey'] }]
        });
        if (!target) return null;
        fs.writeFileSync(target, JSON.stringify(t, null, 2), 'utf8');
        return target;
      },
      importOrganizationTransfer: async (password: unknown) => {
        const files = await ctx.dialogs.openFiles({ title: 'Import organisation key', filters: [{ name: 'Organisation key transfer', extensions: ['slsporgkey'] }], multiple: false });
        if (!files.length) return null;
        if (fs.statSync(files[0]).size > 64 * 1024) throw new UserError('This is not an organisation key transfer file (.slsporgkey).');
        return keys.importOrganizationTransfer(fs.readFileSync(files[0], 'utf8'), String(password || ''));
      },
      removeOrganizationKey: (fingerprint: unknown) => keys.removeOrganizationKey(String(fingerprint || ''))
    },
    packages: {
      list: () => packages.list(),
      get: (id: string) => packages.get(requireId(id)),
      import: () => packages.importDialog(),
      importKey: (id: string) => packages.importKey(requireId(id)),
      update: (id: string, patch: Record<string, unknown>) => packages.update(requireId(id), patch || {}),
      remove: (id: string) => packages.remove(requireId(id)),
      verify: (id: string) => packages.verify(requireId(id)),
      exportCatalog: (packageIds?: unknown) =>
        packages.exportCatalog(settings.get().defaultCurrency, undefined, Array.isArray(packageIds) && packageIds.length ? requireIds(packageIds, 'packages', 5000) : null),
      storage: () => ({ used: packages.storageBytes(), quota: settings.get().storageQuotaGb * 1024 * 1024 * 1024 })
    },
    licenses: {
      generate: (o: unknown) => licenses.generate(o),
      list: (f: unknown) => licenses.list(f),
      stats: (packageId?: string | null) => licenses.stats(packageId || null),
      detail: (id: string) => licenses.detailWithQr(requireId(id)),
      bind: (id: string, device: unknown, studentId: unknown, rebind: unknown) =>
        licenses.bind(requireId(id), device, { studentId: studentId ? requireId(studentId) : null, rebind: rebind === true }),
      inspectRequest: (text: unknown, packageId?: string | null) => licenses.inspectRequest(text, packageId || null),
      fulfilRequest: (text: unknown, options: Record<string, unknown>) => licenses.fulfilRequest(text, Object.assign({}, options || {}, { settings: settings.get() })),
      readQrImage: async () => {
        const files = await ctx.dialogs.openFiles({ title: 'Open QR code image', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'gif'] }], multiple: false });
        if (!files.length) return null;
        const text = shell.decodeQr(files[0]);
        if (!text) throw new UserError('No QR code was found in the image.');
        return text;
      },
      readRequestFile: async () => {
        const files = await ctx.dialogs.openFiles({ title: 'Open license request file', filters: [{ name: 'Request file', extensions: ['txt'] }], multiple: false });
        if (!files.length) return null;
        if (fs.statSync(files[0]).size > 64 * 1024) throw new UserError('The file is not a license request.');
        return fs.readFileSync(files[0], 'utf8');
      },
      setStatus: (ids: unknown, action: unknown, reason: unknown) => licenses.setStatus(ids, action, reason),
      update: (id: string, patch: Record<string, unknown>) => licenses.update(requireId(id), patch || {}),
      remove: (ids: unknown) => licenses.remove(ids),
      verifyToken: (text: unknown) => licenses.verifyToken(text),
      allIds: (f: unknown) => licenses.allIds(f),
      exportCsv: (ids: unknown) => licenses.exportCsv(requireIds(ids, 'licenses', 20000), 'licenses-' + nowIso().slice(0, 10) + '.csv'),
      exportFilterCsv: (f: unknown) => licenses.exportCsv(licenses.allIds(f), 'licenses-' + nowIso().slice(0, 10) + '.csv'),
      print: async (ids: unknown) => {
        const sheet = await licenses.printSheet(cardIds(ids), settings.get().organizationName);
        if (sheet.count === 0) throw new UserError('None of the selected licenses has a QR code yet (bind them to a device first).');
        await shell.printHtml(sheet.html);
        // Not the HTML itself: it can be megabytes of QR images.
        return { count: sheet.count, skipped: sheet.skipped };
      },
      saveQrImage: (id: string) => licenses.saveQrImage(requireId(id)),
      issueForDevice: (input: unknown) => {
        const st = settings.get();
        return licenses.issueForDevice(input, { validityDays: st.defaultValidityDays, currency: st.defaultCurrency, prefix: st.defaultPrefix, format: st.defaultFormat });
      },
      pdf: async (ids: unknown) => {
        const sheet = await licenses.printSheet(cardIds(ids), settings.get().organizationName);
        if (sheet.count === 0) throw new UserError('None of the selected licenses has a QR code yet (bind them to a device first).');
        return shell.pdfHtml(sheet.html, 'license-cards-' + nowIso().slice(0, 10) + '.pdf');
      }
    },
    students: {
      list: (search?: string) => students.list(search),
      get: (id: string) => students.get(requireId(id)),
      nextNo: () => students.nextStudentNo(),
      create: (input: Record<string, unknown>) => students.create(input),
      update: (id: string, input: Record<string, unknown>) => students.update(requireId(id), input),
      setStatus: (ids: unknown, status: unknown) => students.setStatus(requireIds(ids, 'students'), status === 'inactive' ? 'inactive' : 'active'),
      remove: (ids: unknown) => students.remove(requireIds(ids, 'students')),
      importCsv: () => students.importCsv(),
      exportCsv: () => students.exportCsv(),
      counts: () => students.counts(),
      devices: (search?: string) => students.devices(search),
      updateDevice: (id: string, input: Record<string, unknown>) => students.updateDevice(requireId(id), input || {}),
      removeDevice: (id: string) => students.removeDevice(requireId(id)),
      resetDeviceKeys: (id: string) => students.resetDeviceKeys(requireId(id))
    },
    /** Learning score codes for students whose score fell to 0 or less. */
    scoreCodes: {
      create: (input: unknown) => scoreCodes.create(input),
      createUnlock: (input: unknown) => scoreCodes.createUnlock(input),
      list: () => scoreCodes.list(),
      qr: (id: string) => scoreCodes.qr(requireId(id)),
      saveQrImage: (id: string) => scoreCodes.saveQrImage(requireId(id))
    },
    /** Offline synchronisation by file exchange (shared/syncfile.ts). */
    sync: {
      importFiles: () => sync.importFiles(),
      exportStatus: () => sync.exportStatus(),
      students: (search?: string) => sync.syncedStudents(search)
    },
    reports: {
      overview: () => reports.overview(),
      generate: (o: unknown) => reports.generate(o),
      exportCsv: (o: unknown) => reports.exportCsv(o),
      print: (o: unknown) => shell.printHtml(reports.html(o, settings.get().organizationName)),
      pdf: (o: unknown) => shell.pdfHtml(reports.html(o, settings.get().organizationName), 'report-' + nowIso().slice(0, 10) + '.pdf'),
      activities: (n?: number) => reports.activities(Number(n) || 50)
    },
    settings: {
      get: (): GeneratorSettings => settings.get(),
      update: (patch: Record<string, unknown>) => settings.update(patch),
      reset: () => settings.reset(),
      chooseFolder: async (which: 'backupDir' | 'packageDir' | 'updateDir') => {
        requirePermission(ctx, 'settings');
        const s = settings.get();
        const dir = await ctx.dialogs.openDirectory({ title: 'Choose folder', defaultPath: s[which] || deps.dataDir });
        return dir;
      },
      exportSettings: async () => {
        requirePermission(ctx, 'settings');
        const target = await ctx.dialogs.saveFile({ title: 'Export settings', defaultPath: 'qr-license-generator-settings.json', filters: [{ name: 'Settings', extensions: ['json'] }] });
        if (!target) return null;
        fs.writeFileSync(target, JSON.stringify({ format: 'qrlg-settings', formatVersion: 1, settings: settings.get() }, null, 2), 'utf8');
        return target;
      },
      importSettings: async () => {
        requirePermission(ctx, 'settings');
        const files = await ctx.dialogs.openFiles({ title: 'Import settings', filters: [{ name: 'Settings', extensions: ['json'] }], multiple: false });
        if (!files.length) return null;
        const data = parseJson<{ format?: string; settings?: Record<string, unknown> } | null>(fs.readFileSync(files[0], 'utf8'), null);
        if (!data || data.format !== 'qrlg-settings' || !data.settings) throw new UserError('The file does not contain QR License Generator settings.');
        validateSettings(data.settings, settings.get());
        return settings.update(data.settings);
      },
      storage: (): StorageInfo => {
        const s = settings.get();
        const disk = shell.diskSpace(s.packageDir);
        return {
          dataDir: deps.dataDir,
          packageDir: s.packageDir,
          backupDir: s.backupDir,
          databaseBytes: fs.existsSync(ctx.db.file) ? fs.statSync(ctx.db.file).size : 0,
          packageBytes: packages.storageBytes(),
          quotaBytes: s.storageQuotaGb * 1024 * 1024 * 1024,
          diskFree: disk ? disk.free : null,
          lastBackupAt: settings.internal('lastBackupAt')
        };
      },
      openFolder: (which: 'data' | 'packages' | 'backup') => {
        const s = settings.get();
        const dir = which === 'data' ? deps.dataDir : which === 'packages' ? s.packageDir : s.backupDir;
        fs.mkdirSync(dir, { recursive: true });
        return shell.openPath(dir);
      },
      integrityCheck: () => ctx.db.integrityCheck(),
      backupNow: () => {
        requirePermission(ctx, 'settings');
        const f = autoBackup(true);
        audit(ctx, 'backup', 'system', null, f || '');
        return f;
      },
      /** Portable backup: database and generator keys, encrypted with a password. */
      backupPortable: async (password: unknown) => {
        requirePermission(ctx, 'keys');
        if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw new UserError('The backup password must be 8-128 characters.');
        const target = await ctx.dialogs.saveFile({
          title: 'Portable backup',
          defaultPath: path.join(backupDir(), 'qr-license-generator-' + nowIso().slice(0, 10) + '.lgbak'),
          filters: [{ name: 'Portable backup', extensions: ['lgbak'] }]
        });
        if (!target) return null;
        const data: PortableBackup = {
          format: 'qrlg-backup',
          formatVersion: 1,
          createdAt: nowIso(),
          database: ctx.db.exportBytes().toString('base64'),
          keys: fs.existsSync(keyFile) ? portableKeys() : null,
          contentKeys: portableContentKeys()
        };
        fs.writeFileSync(target, encryptBackup(Buffer.from(JSON.stringify(data), 'utf8'), password));
        audit(ctx, 'backup', 'system', null, 'portable ' + path.basename(target));
        return target;
      },
      restore: async (password: unknown) => {
        requirePermission(ctx, 'keys');
        const files = await ctx.dialogs.openFiles({ title: 'Restore backup', filters: [{ name: 'Backup', extensions: ['lgbak', 'lgdb'] }], multiple: false });
        if (!files.length) return false;
        const file = files[0];
        if (fs.statSync(file).size > 2 * 1024 * 1024 * 1024) throw new UserError('The file is too large.');
        if (/\.lgdb$/i.test(file)) {
          // Same-account backup: still encrypted with this computer's database key.
          fs.writeFileSync(deps.restoreFile, fs.readFileSync(file));
          const k = file.replace(/\.lgdb$/i, '.lgkeys');
          if (fs.existsSync(k)) fs.writeFileSync(deps.restoreFile + '.keys', fs.readFileSync(k));
        } else {
          if (typeof password !== 'string') throw new UserError('Enter the backup password.');
          const data = parseJson<PortableBackup | null>(decryptBackup(fs.readFileSync(file), password).toString('utf8'), null);
          if (!data || data.format !== 'qrlg-backup') throw new UserError('The file is not a QR License Generator backup.');
          const plain = Buffer.from(data.database, 'base64');
          if (plain.slice(0, 15).toString('latin1') !== 'SQLite format 3') throw new UserError('The backup does not contain a database.');
          fs.writeFileSync(deps.restoreFile + '.plain', plain);
          if (data.keys) fs.writeFileSync(deps.restoreFile + '.portablekeys', data.keys, 'utf8');
          if (data.contentKeys) fs.writeFileSync(deps.restoreFile + '.contentkeys', JSON.stringify(data.contentKeys), 'utf8');
        }
        audit(ctx, 'restore', 'system', null, path.basename(file));
        ctx.db.flush();
        shell.scheduleRestart();
        return true;
      },
      audit: (limit?: number) => {
        requirePermission(ctx, 'settings');
        return ctx.db.all<{ at: string; username: string; action: string; entityType: string; detail: string }>(
          'SELECT at, username, action, entity_type AS entityType, detail FROM audit_log ORDER BY id DESC LIMIT :n',
          { n: Math.min(1000, Math.max(1, Number(limit) || 200)) }
        );
      },
      /** Local update: newer installers in the update folder (USB stick or share). */
      checkUpdate: () => {
        const dir = settings.get().updateDir;
        if (!dir || !fs.existsSync(dir)) return { folder: dir, current: ctx.appVersion, found: null as null | { file: string; version: string } };
        const cmp = (a: string, b: string) => {
          const x = a.split('.').map(Number);
          const y = b.split('.').map(Number);
          for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
          return 0;
        };
        let best: { file: string; version: string } | null = null;
        fs.readdirSync(dir).forEach((f) => {
          const m = /^QR License Number Generator Setup (\d+\.\d+\.\d+)\.exe$/i.exec(f);
          if (m && cmp(m[1], ctx.appVersion) > 0 && (!best || cmp(m[1], best.version) > 0)) best = { file: path.join(dir, f), version: m[1] };
        });
        return { folder: dir, current: ctx.appVersion, found: best };
      },
      installUpdate: async (file: string) => {
        requirePermission(ctx, 'settings');
        const dir = settings.get().updateDir;
        if (!dir || path.dirname(path.resolve(String(file))) !== path.resolve(dir) || !/\.exe$/i.test(String(file))) throw new UserError('Unknown installer.');
        autoBackup(true);
        audit(ctx, 'update', 'system', null, path.basename(String(file)));
        await shell.openPath(String(file));
        shell.quit();
      }
    },
    system: {
      info: (): SystemInfo => ({
        appVersion: ctx.appVersion,
        build: BUILD_NUMBER,
        electron: shell.electronVersion,
        chrome: shell.chromeVersion,
        node: process.versions.node,
        os: os.type() + ' ' + os.release() + ' (' + process.arch + ')',
        dataDir: deps.dataDir,
        databaseEncrypted: ctx.db.encrypted,
        dbIntegrity: ctx.db.integrityCheck()
      })
    }
  };

  /** Private keys re-encoded for a portable backup (inside the password-encrypted file only). */
  function portableKeys(): string {
    const k = parseJson<Record<string, string>>(fs.readFileSync(keyFile, 'utf8'), {});
    return JSON.stringify({
      createdAt: k.createdAt,
      issuerPublicKey: k.issuerPublicKey,
      escrowPublicKey: k.escrowPublicKey,
      issuerPrivateKeyPem: ctx.secrets.unprotect(k.issuerPrivateKey).toString('utf8'),
      escrowPrivateKeyPem: ctx.secrets.unprotect(k.escrowPrivateKey).toString('utf8')
    });
  }

  /** Content keys of all packages, unprotected (inside the password-encrypted portable backup only). */
  function portableContentKeys(): Record<string, string> {
    const out: Record<string, string> = {};
    ctx.db.all<{ id: string; k: string }>('SELECT id, protected_cek AS k FROM packages WHERE protected_cek IS NOT NULL').forEach((r) => {
      try {
        out[r.id] = ctx.secrets.unprotect(r.k).toString('base64');
      } catch (e) {
        /* unreadable here too: the package needs its .paukey again */
      }
    });
    return out;
  }

  return { handlers, settings, auth, keys, packages, students, licenses, reports, sync, autoBackup };
}

export type Api = ReturnType<typeof createApi>;

const PUBLIC = ['app.info', 'app.appearance', 'auth.status', 'auth.setup', 'auth.login', 'auth.logout'];

const PERMISSIONS: Record<string, Permission | null> = {
  auth: null,
  dashboard: null,
  system: null,
  users: 'users',
  keys: 'keys',
  'keys.status': null,
  packages: 'courses',
  'packages.list': null,
  'packages.get': null,
  'packages.storage': null,
  licenses: 'licenses',
  scoreCodes: 'licenses',
  students: 'students',
  // Forgetting a device's keys lets another installation claim its device ID: administrators only.
  'students.resetDeviceKeys': 'settings',
  reports: 'reports',
  // Importing device reports and exporting the signed status file act on licenses.
  sync: 'licenses',
  'sync.students': 'students',
  settings: 'settings',
  'settings.get': null,
  'settings.storage': null,
  'settings.checkUpdate': null,
  'settings.integrityCheck': null
};

export async function dispatch(api: Api, ctx: Ctx, channel: string, args: unknown[]): Promise<unknown> {
  if (typeof channel !== 'string' || !/^[a-z][A-Za-z]*\.[A-Za-z]+$/.test(channel)) throw new UserError('Unknown request.');
  const [group, method] = channel.split('.');
  const g = (api.handlers as unknown as Record<string, Record<string, (...a: unknown[]) => unknown>>)[group];
  if (!g || !Object.prototype.hasOwnProperty.call(g, method) || typeof g[method] !== 'function') throw new UserError('Unknown request: ' + channel);
  if (PUBLIC.indexOf(channel) < 0) {
    if (!ctx.user) throw new UserError('Please sign in first.');
    const required = Object.prototype.hasOwnProperty.call(PERMISSIONS, channel) ? PERMISSIONS[channel] : PERMISSIONS[group];
    if (required && !can(ctx, required)) throw new UserError('Your role does not allow this action.');
  }
  return g[method](...(Array.isArray(args) ? args : []));
}

export type LicenseFilterArg = LicenseFilter;
export type ApiHandlers = Api['handlers'];
