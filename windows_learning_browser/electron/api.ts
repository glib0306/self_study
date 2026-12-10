/**
 * The main-process API reachable from the renderer through the "le:api" IPC
 * channel. Only methods listed here can be called; everything except the
 * sign-in group requires a signed-in student. Arguments are validated by the
 * services.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BrowserSettings, StorageInfo, SystemInfo } from '../shared/browser';
import { CodeRunResult } from '../shared/domain';
import { Db } from './db/database';
import { runJava, runPython } from './services/codeRunner';
import { audit, Ctx } from './services/context';
import { DownloadService } from './services/downloads';
import { ExamService } from './services/exams';
import { LearningService } from './services/learning';
import { IntegrityService } from './services/integrity';
import { LibraryService } from './services/library';
import { LicenseService, QrImageDecoder } from './services/licenses';
import { ReportService } from './services/reports';
import { ScoreCodeService } from './services/scoreCodes';
import { ScoreEngine } from './services/scoreEngine';
import { decryptBackup, encryptBackup } from './services/secureStore';
import { SettingsService } from './services/settings';
import { StudentService } from './services/students';
import { SyncService } from './services/sync';
import { nowIso, requireId, UserError } from './util/common';

/** Electron-specific operations supplied by main.ts (absent in unit tests). */
export interface Shell {
  electronVersion: string;
  chromeVersion: string;
  printToPdf(defaultName: string): Promise<string | null>;
  print(): Promise<void>;
  openPath(target: string): Promise<void>;
  showItemInFolder(target: string): void;
  clearBrowserCache(): Promise<void>;
  scheduleRestore(file: string): void;
  diskSpace(dir: string): { free: number; total: number } | null;
}

export const BUILD_NUMBER = '1000';

function dirSize(dir: string, depth = 3): number {
  let total = 0;
  try {
    fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
      const full = path.join(dir, e.name);
      if (e.isFile()) total += fs.statSync(full).size;
      else if (e.isDirectory() && depth > 0) total += dirSize(full, depth - 1);
    });
  } catch (e) {
    /* unreadable folders count as empty */
  }
  return total;
}

export function createApi(ctx: Ctx, deps: { documentsDir: string; downloadsDir: string; decodeQr: QrImageDecoder; shell: Shell; restoreFile: string }) {
  const settings = new SettingsService(ctx, deps.documentsDir, deps.downloadsDir);
  const students = new StudentService(ctx, () => settings.get().faceThreshold);
  const library = new LibraryService(ctx, () => settings.get().coursesDir);
  const licenses = new LicenseService(ctx, library, settings, deps.decodeQr);
  library.setKeyProvider(licenses);
  const integrity = new IntegrityService(ctx, library);
  licenses.setIntegrity(integrity);
  library.setLockCheck(() =>
    integrity.cracked ? 'This device is locked because Learning Explorer was modified. Give the device ID ' + integrity.displayMachineId() + ' to your teacher to receive an unlock code.' : null
  );
  /** Looks for signs of a modified Learning Explorer (at sign-in and before results are exported). */
  const checkIntegrity = () => integrity.check(licenses.tamperedCourses());
  const score = new ScoreEngine(ctx, () => settings.get().scoreRules);
  const scoreCodes = new ScoreCodeService(ctx, library, score, integrity);
  const learning = new LearningService(ctx, library, score, settings);
  const exams = new ExamService(ctx, library, score);
  const reports = new ReportService(ctx, library, licenses, exams, score);
  reports.setIntegrity(integrity);
  const sync = new SyncService(ctx, library, licenses, settings);
  sync.seedExistingData();
  const downloads = new DownloadService(library, () => settings.get().watchFolders, () => settings.get().coursesDir);
  const shell = deps.shell;

  // Python and the JDK are found automatically (PATH, JAVA_HOME, usual install folders).
  const runnerConfig = () => ({ pythonPath: '', javaHome: '', timeoutSeconds: 10 });

  const handlers = {
    app: {
      info: () => ({ version: ctx.appVersion, build: BUILD_NUMBER, machineId: integrity.displayMachineId(), applicationName: settings.get().applicationName }),
      /** Settings needed before sign-in (theme, language). */
      appearance: () => {
        const s = settings.get();
        return { theme: s.theme, language: s.language, applicationName: s.applicationName, faceLoginEnabled: s.faceLoginEnabled };
      }
    },
    auth: {
      accounts: () => students.list(),
      current: () => ctx.student,
      register: (input: Record<string, unknown>) => {
        const a = students.register(input);
        score.ensureStarted(a.id);
        return a;
      },
      login: (username: unknown, password: unknown) => {
        const a = students.login(username, password);
        checkIntegrity();
        return a;
      },
      faceLogin: (username: unknown, descriptor: unknown) => {
        if (!settings.get().faceLoginEnabled) throw new UserError('Face sign-in is turned off in Settings.');
        const a = students.faceLogin(username, descriptor);
        checkIntegrity();
        return a;
      },
      logout: () => {
        students.logout();
        library.lockAll();
      },
      enrollFace: (samples: unknown, consent: unknown) => students.enrollFace(samples, consent),
      removeFace: () => students.removeFace(),
      changePassword: (current: unknown, next: unknown) => students.changePassword(current, next),
      updateProfile: (displayName: unknown) => students.updateProfile(displayName),
      deleteAccount: (password: unknown) => {
        students.deleteAccount(password);
        library.lockAll();
      }
    },
    home: {
      data: () => reports.home()
    },
    library: {
      list: () => reports.courses(),
      importDialog: async () => {
        const files = await ctx.dialogs.openFiles({ title: 'Import course package', filters: [{ name: 'Course package', extensions: ['pau'] }], multiple: true });
        const out = [];
        for (const f of files) out.push(await library.importFile(f));
        return out;
      },
      importCatalog: async () => {
        const files = await ctx.dialogs.openFiles({ title: 'Import course list', filters: [{ name: 'Course list', extensions: ['pcs'] }], multiple: false });
        return files.length ? library.importCatalog(files[0]) : null;
      },
      catalog: () => library.catalog(),
      installFromCatalog: async (packageIds: unknown) => {
        if (!Array.isArray(packageIds) || packageIds.length > 500) throw new UserError('Invalid course selection.');
        const out = await library.installFromCatalog(packageIds.map((id) => requireId(String(id), 'package')));
        // Files not beside the course list: let the student show the folder that holds them.
        if (out.some((r) => !r.ok && / was not found /.test(r.message))) {
          const picked = await ctx.dialogs.openFiles({ title: 'Choose the course packages (.pau) of the course list', filters: [{ name: 'Course package', extensions: ['pau'] }], multiple: true });
          if (picked.length) {
            const folders = picked.map((f) => path.dirname(f));
            const missing = out.filter((r) => !r.ok && / was not found /.test(r.message)).map((r) => r.packageId);
            const again = await library.installFromCatalog(missing, folders);
            return out.map((r) => again.filter((a) => a.packageId === r.packageId)[0] || r);
          }
        }
        return out;
      },
      trustPublisher: (courseId: string) => library.trustPackagePublisher(requireId(courseId, 'course')),
      importPublisherKey: async () => {
        const files = await ctx.dialogs.openFiles({ title: 'Import publisher public key', filters: [{ name: 'Public key', extensions: ['pem'] }], multiple: false });
        return files.length ? library.importPublisherPem(files[0]) : null;
      },
      publishers: () => library.publishers(),
      removePublisher: (fingerprint: string) => {
        if (typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint)) throw new UserError('Invalid fingerprint.');
        library.removePublisher(fingerprint);
      },
      verify: async (courseId: string) => {
        await library.verifyInstalled(requireId(courseId, 'course'));
        return true;
      },
      remove: (courseId: string) => library.remove(requireId(courseId, 'course')),
      saveAttachment: (assetId: string) => library.saveAsset(requireId(assetId, 'asset')),
      showFile: (courseId: string) => shell.showItemInFolder(library.packageFor(requireId(courseId, 'course')).filePath)
    },
    learn: {
      outline: (courseId: string) => learning.outline(courseId),
      section: (courseId: string, sectionId: string) => learning.section(courseId, sectionId),
      complete: (courseId: string, sectionId: string) => learning.complete(courseId, sectionId),
      saveScroll: (sectionId: string, value: number) => learning.saveScroll(sectionId, value),
      scroll: (sectionId: string) => learning.scroll(sectionId),
      notes: (courseId: string, sectionId?: string | null) => learning.notes(requireId(courseId, 'course'), sectionId ? requireId(sectionId, 'section') : null),
      addNote: (courseId: string, sectionId: string, text: unknown) => learning.addNote(courseId, sectionId, text),
      updateNote: (id: string, text: unknown) => learning.updateNote(id, text),
      deleteNote: (id: string) => learning.deleteNote(id),
      toggleBookmark: (courseId: string, sectionId: string) => learning.toggleBookmark(courseId, sectionId),
      bookmarks: (courseId: string) => learning.bookmarks(requireId(courseId, 'course')),
      practiceCheck: (courseId: string, questionId: string, response: unknown) => learning.practiceCheck(courseId, questionId, response)
    },
    exams: {
      list: (courseId?: string | null) => exams.list(courseId ? requireId(courseId, 'course') : null),
      start: (courseId: string, assessmentId: string) => exams.start(courseId, assessmentId),
      view: (attemptId: string) => exams.view(attemptId),
      save: (attemptId: string, responses: unknown, flagged: unknown, index: unknown) => exams.save(attemptId, responses, flagged, index),
      submit: (attemptId: string, responses: unknown) => exams.submit(attemptId, responses),
      result: (attemptId: string) => exams.result(attemptId),
      review: (attemptId: string) => exams.review(attemptId),
      history: () => exams.history()
    },
    results: {
      overview: () => reports.overview(),
      exportJson: () => reports.exportResults(),
      exportExcel: () => reports.exportExcel(),
      exportPdf: () => shell.printToPdf('learning-report-' + nowIso().slice(0, 10) + '.pdf'),
      print: () => shell.print()
    },
    licenses: {
      list: () => licenses.list(),
      status: (courseId: string) => licenses.status(requireId(courseId, 'course')),
      verify: (courseId: string) => licenses.verify(requireId(courseId, 'course')),
      inspect: (token: unknown) => licenses.inspect(token),
      activate: (token: unknown, number?: unknown) => licenses.activate(token, number),
      readQrImage: () => licenses.readQrImage(),
      remove: (licenseId: string) => licenses.remove(requireId(licenseId, 'license')),
      purchaseRequest: (courseId: string, rebindId?: string | null) => licenses.purchaseRequest(requireId(courseId, 'course'), rebindId ? requireId(rebindId, 'license') : null),
      savePurchaseRequest: (courseId: string, rebindId?: string | null) => licenses.savePurchaseRequest(requireId(courseId, 'course'), rebindId ? requireId(rebindId, 'license') : null),
      tokenQr: (licenseId: string) => licenses.tokenQr(requireId(licenseId, 'license')),
      machineId: () => ctx.machineId
    },
    /** Learning score status and score codes (studying is locked at 0 or less). */
    score: {
      status: () => scoreCodes.status(),
      redeem: (code: unknown) => scoreCodes.redeem(code),
      deviceQr: () => scoreCodes.deviceQr(),
      readQrImage: () => licenses.readQrImage()
    },
    sync: {
      status: () => sync.status(),
      exportFile: (all?: boolean) => sync.exportFile(all === true),
      importStatus: () => sync.importStatusDialog()
    },
    downloads: {
      scan: () => downloads.scan(),
      install: (file: string) => downloads.install(file),
      addFolder: async () => {
        const dir = await ctx.dialogs.openDirectory({ title: 'Add a folder to watch for course packages' });
        if (!dir) return null;
        settings.update({ watchFolders: settings.get().watchFolders.concat([dir]) });
        return dir;
      },
      removeFolder: (dir: string) => {
        settings.update({ watchFolders: settings.get().watchFolders.filter((f) => f !== dir) });
      },
      openFolder: (dir: string) => {
        if (settings.get().watchFolders.indexOf(dir) < 0) throw new UserError('Unknown folder.');
        return shell.openPath(dir);
      }
    },
    settings: {
      get: (): BrowserSettings => settings.get(),
      update: (patch: Record<string, unknown>) => {
        if (patch && patch.coursesDir !== undefined && patch.coursesDir !== settings.get().coursesDir) {
          const dir = String(patch.coursesDir);
          fs.mkdirSync(dir, { recursive: true });
        }
        return settings.update(patch);
      },
      chooseCoursesDir: async () => {
        const dir = await ctx.dialogs.openDirectory({ title: 'Course package folder', defaultPath: settings.get().coursesDir });
        if (!dir) return null;
        // Move installed packages so the library keeps working.
        library.packages().forEach((p) => {
          const target = path.join(dir, p.fileName);
          if (path.resolve(target) === path.resolve(p.filePath)) return;
          fs.copyFileSync(p.filePath, target);
          ctx.db.run('UPDATE packages SET file_path = :f WHERE id = :id', { f: target, id: p.id });
          try {
            fs.unlinkSync(p.filePath);
          } catch (e) {
            /* old copy stays */
          }
        });
        return settings.update({ coursesDir: dir });
      },
      storage: (): StorageInfo => {
        const s = settings.get();
        const disk = shell.diskSpace(s.coursesDir);
        return {
          coursesDir: s.coursesDir,
          dataDir: ctx.userDataDir,
          coursesBytes: dirSize(s.coursesDir, 0),
          dataBytes: fs.existsSync(ctx.db.file) ? fs.statSync(ctx.db.file).size : 0,
          cacheBytes: library.cacheBytes(),
          diskFree: disk ? disk.free : null,
          diskTotal: disk ? disk.total : null
        };
      },
      openFolder: (which: 'courses' | 'data') => shell.openPath(which === 'data' ? ctx.userDataDir : settings.get().coursesDir),
      clearCache: async () => {
        library.clearCache();
        await shell.clearBrowserCache();
        audit(ctx, 'clear_cache', 'system', null);
      },
      backup: async (password: unknown) => {
        if (typeof password !== 'string' || password.length < 6 || password.length > 128) throw new UserError('The backup password must be 6-128 characters.');
        const target = await ctx.dialogs.saveFile({ title: 'Back up learning data', defaultPath: 'learning-explorer-backup-' + nowIso().slice(0, 10) + '.lebak', filters: [{ name: 'Learning Explorer backup', extensions: ['lebak'] }] });
        if (!target) return null;
        fs.writeFileSync(target, encryptBackup(ctx.db.exportBytes(), password));
        audit(ctx, 'backup', 'system', null, path.basename(target));
        return target;
      },
      restore: async (password: unknown) => {
        if (typeof password !== 'string') throw new UserError('Enter the backup password.');
        const files = await ctx.dialogs.openFiles({ title: 'Restore learning data', filters: [{ name: 'Learning Explorer backup', extensions: ['lebak'] }], multiple: false });
        if (!files.length) return false;
        if (fs.statSync(files[0]).size > 1024 * 1024 * 1024) throw new UserError('The file is too large.');
        const plain = decryptBackup(fs.readFileSync(files[0]), password);
        if (plain.slice(0, 16).toString('latin1') !== 'SQLite format 3\u0000') throw new UserError('The backup does not contain a learning database.');
        // Check that the backup opens and has this application's schema before replacing anything.
        const probeFile = deps.restoreFile + '.probe';
        fs.writeFileSync(probeFile, plain);
        try {
          const probe = await Db.open(probeFile);
          const ok = probe.integrityCheck() === 'ok' && !!probe.scalar("SELECT 1 FROM sqlite_master WHERE name = 'score_events'");
          probe.close();
          if (!ok) throw new UserError('The backup database is damaged.');
        } finally {
          fs.unlinkSync(probeFile);
        }
        fs.writeFileSync(deps.restoreFile, plain);
        audit(ctx, 'restore', 'system', null, path.basename(files[0]));
        ctx.db.flush();
        shell.scheduleRestore(deps.restoreFile);
        return true;
      },
      audit: (limit?: number) =>
        ctx.db.all<{ at: string; username: string; action: string; entityType: string; detail: string }>('SELECT at, username, action, entity_type AS entityType, detail FROM audit_log ORDER BY id DESC LIMIT :n', { n: Math.min(500, Math.max(1, Number(limit) || 100)) })
    },
    system: {
      info: (): SystemInfo => ({
        appVersion: ctx.appVersion,
        build: BUILD_NUMBER,
        electron: shell.electronVersion,
        chrome: shell.chromeVersion,
        node: process.versions.node,
        os: os.type() + ' ' + os.release(),
        arch: process.arch,
        machineId: ctx.machineId,
        dataDir: ctx.userDataDir,
        coursesDir: settings.get().coursesDir,
        dbIntegrity: ctx.db.integrityCheck(),
        databaseEncrypted: ctx.db.encrypted,
        courses: library.packages().length,
        licenses: licenses.list().length
      })
    },
    code: {
      runPython: (source: string, stdin: string): Promise<CodeRunResult> => runPython(source, stdin || '', runnerConfig()),
      runJava: (source: string, stdin: string): Promise<CodeRunResult> => runJava(source, stdin || '', runnerConfig())
    }
  };

  return { handlers, settings, students, library, licenses, learning, exams, reports, score, scoreCodes, downloads, sync, integrity };
}

export type Api = ReturnType<typeof createApi>;
export type ApiHandlers = Api['handlers'];

const PUBLIC = ['app.info', 'app.appearance', 'auth.accounts', 'auth.current', 'auth.register', 'auth.login', 'auth.faceLogin', 'auth.logout'];

export async function dispatch(api: Api, ctx: Ctx, channel: string, args: unknown[]): Promise<unknown> {
  if (typeof channel !== 'string' || !/^[a-z]+\.[A-Za-z]+$/.test(channel)) throw new UserError('Unknown request.');
  const [group, method] = channel.split('.');
  const g = (api.handlers as unknown as Record<string, Record<string, (...a: unknown[]) => unknown>>)[group];
  if (!g || !Object.prototype.hasOwnProperty.call(g, method) || typeof g[method] !== 'function') throw new UserError('Unknown request: ' + channel);
  if (PUBLIC.indexOf(channel) < 0 && !ctx.student) throw new UserError('Please sign in first.');
  return g[method](...(Array.isArray(args) ? args : []));
}
