/**
 * The complete API the renderer may call, grouped by area. The renderer gets
 * its types from `ApiHandlers` (type-only import), so channel names and
 * signatures are defined in exactly one place.
 *
 * Every call passes through `dispatch`, which enforces sign-in and role
 * permissions (SRS 10: role-based access control) before invoking a handler.
 */
import * as fs from 'fs';
import * as path from 'path';
import { AppSettings, Permission, Preferences, StoragePaths } from '../shared/domain';
import { optionalId, requireText, UserError } from './util/common';
import { AssessmentService } from './services/assessments';
import { AuthService, hasPermission } from './services/auth';
import { BackupService } from './services/backup';
import { runJava, runPython, findJava, findPython } from './services/codeRunner';
import { audit, Ctx } from './services/context';
import { CourseService } from './services/courses';
import { KeyStore } from './services/keyStore';
import { LicenseService } from './services/licenses';
import { MaterialService } from './services/materials';
import { MediaService } from './services/media';
import { PackageService } from './services/packages';
import { QuestionService } from './services/questions';
import { ReportService } from './services/reports';
import { MATERIAL_KIND_FOR_ASSET } from './services/sanitize';
import { SettingsService } from './services/settings';

/** Window/OS operations implemented by main.ts. */
export interface Shell {
  printToPdf(): Promise<string | null>;
  print(): Promise<void>;
  openPath(p: string): Promise<void>;
  showItemInFolder(p: string): void;
  relaunch(): void;
  applyZoom(percent: number): void;
  getPrefs(): Preferences;
  updatePrefs(patch: Partial<Preferences>): Preferences;
  scheduleRestore(stagingDir: string): void;
  electronVersion: string;
}

export function createApi(ctx: Ctx, keys: KeyStore, shell: Shell) {
  const auth = new AuthService(ctx);
  const settingsService = new SettingsService(ctx);
  const settings = (): AppSettings => settingsService.get();
  const courses = new CourseService(ctx);
  const materials = new MaterialService(ctx, courses);
  const questions = new QuestionService(ctx, courses);
  const assessments = new AssessmentService(ctx, courses);
  const media = new MediaService(ctx, () => settings().storageQuotaGb * 1024 * 1024 * 1024);
  const packages = new PackageService(ctx, courses, materials, questions, assessments, media, keys, settings);
  const licenses = new LicenseService(ctx, keys, () => settings().qrErrorCorrection);
  const reports = new ReportService(ctx, licenses);
  const backup = new BackupService(ctx);
  questions.seedCategories();

  const runner = () => {
    const s = settings();
    return { pythonPath: s.pythonPath, javaHome: s.javaHome, timeoutSeconds: s.codeTimeoutSeconds };
  };

  return {
    auth: {
      status: () => auth.status(),
      setup: (username: string, displayName: string, password: string) => auth.setup(username, displayName, password),
      login: (username: string, password: string) => auth.login(username, password),
      logout: () => auth.logout(),
      changePassword: (oldPassword: string, newPassword: string) => auth.changeOwnPassword(oldPassword, newPassword)
    },
    users: {
      list: () => auth.list(),
      create: (username: string, displayName: string, role: string, password: string) => auth.create(username, displayName, role, password),
      update: (id: string, displayName: string, role: string, status: string) => auth.update(id, displayName, role, status),
      resetPassword: (id: string, password: string) => auth.resetPassword(id, password),
      remove: (id: string) => auth.remove(id)
    },
    dashboard: {
      stats: () => courses.dashboard(),
      recentPackages: () => packages.list().slice(0, 6)
    },
    courses: {
      list: () => courses.list(),
      get: (id: string) => courses.get(id),
      create: (input: { title: string; code?: string; description?: string; author?: string }) => courses.create(input),
      update: (id: string, patch: Record<string, unknown>) => courses.update(id, patch),
      remove: (id: string) => courses.remove(id),
      stats: (id: string) => courses.stats(id),
      tree: () => courses.tree(),
      exportProject: (id: string) => packages.exportProject(id),
      importCourse: () => packages.importDialog()
    },
    chapters: {
      list: (courseId: string) => courses.listChapters(courseId),
      create: (courseId: string, title: string) => courses.createChapter(courseId, title),
      rename: (id: string, title: string) => courses.renameChapter(id, title),
      remove: (id: string) => courses.removeChapter(id),
      move: (id: string, targetCourseId: string, index: number) => courses.moveChapter(id, targetCourseId, index)
    },
    sections: {
      get: (id: string) => courses.getSection(id),
      listForCourse: (courseId: string) => courses.listSections(courseId),
      create: (chapterId: string, title: string) => courses.createSection(chapterId, title),
      update: (id: string, patch: Record<string, unknown>) => courses.updateSection(id, patch),
      remove: (id: string) => courses.removeSection(id),
      move: (id: string, targetChapterId: string, index: number) => courses.moveSection(id, targetChapterId, index),
      saveRevision: (id: string) => courses.saveRevision(id),
      revisions: (id: string) => courses.listRevisions(id),
      restoreRevision: (revisionId: string) => courses.restoreRevision(revisionId)
    },
    materials: {
      list: (sectionId: string) => materials.listBySection(sectionId),
      get: (id: string) => materials.get(id),
      create: (sectionId: string, kind: string, title: string) => materials.create(sectionId, kind, title),
      update: (id: string, patch: Record<string, unknown>) => materials.update(id, patch),
      remove: (id: string) => materials.remove(id),
      move: (id: string, targetSectionId: string, index: number) => materials.move(id, targetSectionId, index)
    },
    questions: {
      list: (filter: Record<string, unknown>) => questions.list(filter),
      get: (id: string) => questions.get(id),
      create: (sectionId: string, type: string, title?: string) => questions.create(sectionId, type, title),
      update: (id: string, patch: Record<string, unknown>) => questions.update(id, patch),
      duplicate: (id: string) => questions.duplicate(id),
      remove: (id: string) => questions.remove(id),
      move: (id: string, targetSectionId: string, index: number) => questions.move(id, targetSectionId, index),
      exportFile: (ids: string[]) => questions.exportToFile(ids),
      importFile: (sectionId: string) => questions.importFromFile(sectionId)
    },
    categories: {
      list: () => questions.listCategories(),
      create: (name: string, description: string) => questions.createCategory(name, description),
      update: (id: string, name: string, description: string) => questions.updateCategory(id, name, description),
      remove: (id: string) => questions.removeCategory(id)
    },
    assessments: {
      list: (courseId?: string) => assessments.list(courseId),
      get: (id: string) => assessments.get(id),
      create: (courseId: string, title: string) => assessments.create(courseId, title),
      update: (id: string, patch: Record<string, unknown>) => assessments.update(id, patch),
      duplicate: (id: string) => assessments.duplicate(id),
      remove: (id: string) => assessments.remove(id)
    },
    media: {
      list: (filter: Record<string, unknown>) => media.list(filter),
      get: (id: string) => media.get(id),
      stats: () => media.stats(),
      folders: () => media.listFolders(),
      createFolder: (name: string) => media.createFolder(name),
      renameFolder: (id: string, name: string) => media.renameFolder(id, name),
      removeFolder: (id: string) => media.removeFolder(id),
      upload: (folderId: string | null, kind: string | null, multiple: boolean) => media.upload(folderId, kind, multiple),
      rename: (id: string, name: string) => media.rename(id, name),
      move: (id: string, folderId: string | null) => media.move(id, folderId),
      copy: (id: string) => media.copy(id),
      replace: (id: string) => media.replace(id),
      references: (id: string) => media.references(id),
      remove: (id: string, force: boolean) => media.remove(id, force),
      saveAs: (id: string) => media.saveAs(id),
      readText: (id: string) => media.readText(id),
      validateZip: (id: string) => media.validateZip(id),
      linkToSection: (assetId: string, sectionId: string) => {
        const asset = media.get(assetId);
        const kind = MATERIAL_KIND_FOR_ASSET[asset.kind];
        const title = asset.fileName.slice(0, 200);
        if (kind === 'code') {
          const ext = path.extname(asset.fileName).toLowerCase().slice(1);
          const lang: Record<string, string> = { py: 'python', js: 'javascript', java: 'java', cpp: 'cpp', hpp: 'cpp', c: 'c', h: 'c', html: 'html', htm: 'html', css: 'css', sql: 'sql' };
          const language = lang[ext] || 'text';
          return materials.create(sectionId, 'code', title, {
            kind: 'code',
            language,
            source: media.readText(asset.id),
            style: { theme: 'dark', lineNumbers: true, fontSize: 14 },
            runnable: ['python', 'javascript', 'java', 'html'].indexOf(language) >= 0,
            caption: ''
          });
        }
        if (kind === 'media') return materials.create(sectionId, 'media', title, { kind: 'media', assetId: asset.id, caption: '', loop: true, autoplay: false });
        return materials.create(sectionId, 'attachment', title, { kind: 'attachment', assetId: asset.id, description: '', validation: null });
      }
    },
    code: {
      runPython: (source: string, stdin: string) => runPython(source, stdin, runner()),
      runJava: (source: string, stdin: string) => runJava(source, stdin, runner()),
      environment: () => ({ python: findPython(settings().pythonPath), java: !!findJava(settings().javaHome) })
    },
    packages: {
      estimate: (options: Record<string, unknown>) => packages.estimate(options),
      build: (options: Record<string, unknown>) => packages.build(options),
      list: (courseId?: string) => packages.list(courseId),
      get: (id: string) => packages.get(id),
      verify: (id: string) => packages.verifyRecord(id),
      verifyFile: () => packages.verifyDialog(),
      setStatus: (id: string, status: string) => packages.setStatus(id, status),
      remove: (id: string, deleteFile: boolean) => packages.remove(id, deleteFile),
      distribute: (id: string) => packages.distribute(id),
      saveCopy: (id: string) => packages.saveCopy(id),
      openFolder: (id: string) => shell.showItemInFolder(packages.get(id).filePath),
      publisherKey: () => ({ fingerprint: keys.publisherFingerprint(), available: keys.available() }),
      exportPublisherKey: async () => {
        const pem = keys.publicKeyPem();
        const target = await ctx.dialogs.saveFile({ title: 'Export publisher public key', defaultPath: 'publisher-public-key.pem', filters: [{ name: 'PEM', extensions: ['pem'] }] });
        if (!target) return null;
        fs.writeFileSync(target, pem, 'utf8');
        return target;
      },
      licenseServerKey: () => packages.licenseServerFingerprint(),
      importLicenseServerKey: () => packages.importLicenseServerKey(),
      linkGenerator: (options: Record<string, unknown>) => packages.linkGenerator(options)
    },
    licenses: {
      generate: (options: Record<string, unknown>) => licenses.generate(options),
      list: (filter: Record<string, unknown>) => licenses.list(filter),
      get: (id: string) => licenses.get(id),
      stats: (courseId?: string) => licenses.stats(courseId),
      qr: (id: string) => licenses.qr(id),
      saveQr: (id: string) => licenses.saveQrImage(id),
      bind: (id: string, request: string) => licenses.bind(id, request),
      activate: (id: string) => licenses.activate(id),
      extend: (id: string, validUntil: string | null) => licenses.extend(id, validUntil),
      updateSale: (id: string, sale: Record<string, unknown>) => licenses.updateSale(id, sale),
      revoke: (id: string) => licenses.revoke(id),
      remove: (id: string) => licenses.remove(id),
      validate: (qrText: string, licenseNumber: string | null, machineId: string) => licenses.validate(qrText, licenseNumber, machineId),
      importRequests: () => licenses.importRequests(),
      exportList: (filter: Record<string, unknown>) => licenses.exportList(filter),
      sales: () => licenses.sales()
    },
    reports: {
      generate: (filter: Record<string, unknown>) => reports.generate(filter),
      importResults: () => reports.importResults(),
      clearResults: () => reports.clearResults(),
      exportExcel: (filter: Record<string, unknown>) => reports.exportExcel(filter),
      exportPdf: () => shell.printToPdf(),
      print: () => shell.print()
    },
    settings: {
      get: () => settings(),
      update: (patch: Partial<AppSettings>) => {
        const next = settingsService.update(patch);
        shell.applyZoom(next.uiScale);
        return next;
      },
      prefs: () => shell.getPrefs(),
      setHardwareAcceleration: (enabled: boolean) => shell.updatePrefs({ hardwareAcceleration: enabled === true }),
      setLastSession: (page: string, courseId: string | null, sectionId: string | null) =>
        shell.updatePrefs({ lastSession: { page: requireText(page, 'page', 1, 40), courseId: optionalId(courseId), sectionId: optionalId(sectionId) } }),
      choosePath: async (key: keyof StoragePaths) => {
        const current = shell.getPrefs().paths;
        if (['projects', 'media', 'packages', 'backup'].indexOf(key) < 0) throw new UserError('Unknown path.');
        const dir = await ctx.dialogs.openDirectory({ title: 'Choose folder', defaultPath: current[key] });
        if (!dir) return null;
        if (key === 'projects' || key === 'media') {
          // Copy existing data so nothing is lost, then restart to use the new location.
          fs.mkdirSync(dir, { recursive: true });
          if (key === 'projects') {
            ctx.db.saveNow();
            const target = path.join(dir, path.basename(ctx.db.file));
            if (!fs.existsSync(target)) fs.copyFileSync(ctx.db.file, target);
          } else if (fs.existsSync(current.media)) {
            fs.readdirSync(current.media).forEach((f) => {
              const t = path.join(dir, f);
              if (!fs.existsSync(t)) fs.copyFileSync(path.join(current.media, f), t);
            });
          }
        }
        const paths = Object.assign({}, current, { [key]: dir });
        audit(ctx, 'update', 'storage_path', null, key + ' -> ' + dir);
        shell.updatePrefs({ paths });
        if (key === 'projects' || key === 'media') shell.relaunch();
        else Object.assign(ctx.paths, paths);
        return dir;
      },
      openPath: (key: keyof StoragePaths) => {
        const p = shell.getPrefs().paths[key];
        if (!p) throw new UserError('Unknown path.');
        fs.mkdirSync(p, { recursive: true });
        return shell.openPath(p);
      }
    },
    maintenance: {
      auditLog: (limit: number) =>
        ctx.db.all<{ id: number; at: string; username: string; action: string; entityType: string; entityId: string | null; detail: string }>(
          'SELECT id, at, username, action, entity_type AS entityType, entity_id AS entityId, detail FROM audit_log ORDER BY id DESC LIMIT ' + Math.min(2000, Math.max(1, Math.floor(limit || 200)))
        ),
      integrityCheck: () => ctx.db.integrityCheck(),
      removeUnusedMedia: () => media.removeUnused(),
      verifyMedia: async () => {
        const bad: string[] = [];
        for (const a of media.list({})) if (!(await media.verifyIntegrity(a))) bad.push(a.fileName);
        return bad;
      },
      backups: () => backup.list(),
      backupNow: () => backup.backupNow(),
      restore: async (file?: string) => {
        const staging = await backup.stageRestore(file);
        if (!staging) return false;
        shell.scheduleRestore(staging);
        return true;
      },
      openDataFolder: () => shell.openPath(ctx.userDataDir)
    },
    app: {
      info: () => ({
        version: ctx.appVersion,
        electron: shell.electronVersion,
        node: process.versions.node,
        chrome: process.versions.chrome,
        platform: process.platform + ' ' + process.arch,
        dataDirectory: ctx.userDataDir,
        databaseFile: ctx.db.file
      }),
      save: () => ctx.db.saveNow(),
      openExternalPath: (p: string) => shell.showItemInFolder(requireText(p, 'path', 1, 1000))
    }
  };
}

export type ApiHandlers = ReturnType<typeof createApi>;

/** Groups callable without signing in. */
const PUBLIC: Record<string, true> = { 'auth.status': true, 'auth.setup': true, 'auth.login': true, 'app.info': true };

/** Permission required per group (or per method, which wins). null = any signed-in user. */
const PERMISSIONS: Record<string, Permission | null> = {
  auth: null,
  users: 'users',
  dashboard: null,
  courses: 'content',
  chapters: 'content',
  sections: 'content',
  materials: 'content',
  questions: 'questions',
  categories: 'questions',
  'categories.list': null,
  assessments: 'assessments',
  media: 'media',
  code: 'content',
  packages: 'packages',
  'packages.linkGenerator': 'licenses',
  'packages.importLicenseServerKey': 'licenses',
  licenses: 'licenses',
  reports: 'reports',
  'reports.clearResults': 'settings',
  settings: 'settings',
  'settings.get': null,
  'settings.prefs': null,
  'settings.setLastSession': null,
  'settings.openPath': null,
  maintenance: 'backup',
  app: null
};

export async function dispatch(api: ApiHandlers, ctx: Ctx, channel: string, args: unknown[]): Promise<unknown> {
  if (typeof channel !== 'string' || !/^[a-zA-Z]+\.[a-zA-Z]+$/.test(channel)) throw new UserError('Invalid request.');
  const [group, method] = channel.split('.');
  const table = (api as unknown as Record<string, Record<string, (...a: unknown[]) => unknown>>)[group];
  if (!table || !Object.prototype.hasOwnProperty.call(table, method)) throw new UserError('Unknown request: ' + channel);
  if (!PUBLIC[channel]) {
    const user = ctx.session.user;
    if (!user) throw new UserError('Please sign in.');
    const required = Object.prototype.hasOwnProperty.call(PERMISSIONS, channel) ? PERMISSIONS[channel] : PERMISSIONS[group];
    if (required === undefined) throw new UserError('Access denied.');
    if (required && !hasPermission(user, required)) {
      audit(ctx, 'access_denied', 'api', null, channel);
      throw new UserError('Your role does not allow this action.');
    }
  }
  if (!Array.isArray(args) || args.length > 8) throw new UserError('Invalid request.');
  return table[method].apply(null, args);
}

