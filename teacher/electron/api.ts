/**
 * The Teacher app's main-process API. The renderer calls "group.method" over
 * the "tc:api" channel; only the PUBLIC channels work before sign-in.
 */
import { AuthService } from './services/auth';
import { Ctx } from './services/context';
import { ReportService } from './services/reports';
import { UserError } from './util/common';

/** Window operations, provided by main.ts (absent in tests). */
export interface Shell {
  printToPdf(): Promise<string | null>;
  print(): Promise<void>;
}

export function createApi(ctx: Ctx, shell: Shell) {
  const auth = new AuthService(ctx);
  const reports = new ReportService(ctx);
  return {
    app: {
      info: () => ({ version: ctx.appVersion, secureStorage: ctx.secrets.available() })
    },
    auth: {
      status: () => auth.status(),
      current: () => auth.current(),
      setup: (input: unknown) => auth.setup(input),
      login: (username: unknown, password: unknown) => auth.login(username, password),
      faceLogin: (descriptor: unknown) => auth.faceLogin(descriptor),
      logout: () => auth.logout(),
      changePassword: (current: unknown, next: unknown) => auth.changePassword(current, next),
      enrollFace: (samples: unknown, consent: unknown) => auth.enrollFace(samples, consent),
      removeFace: () => auth.removeFace(),
      teachers: () => auth.list(),
      addTeacher: (input: unknown) => auth.addTeacher(input),
      removeTeacher: (id: unknown) => auth.removeTeacher(id)
    },
    reports: {
      courses: () => reports.courses(),
      assessments: (courseId: unknown) => reports.assessments(courseId),
      count: () => reports.count(),
      generate: (filter: unknown) => reports.generate(filter),
      importResults: () => reports.importResults(),
      clearResults: () => reports.clearResults(),
      crackedDevices: () => reports.crackedDevices(),
      dismissCrackedDevice: (machineId: unknown) => reports.dismissCrackedDevice(machineId),
      exportExcel: (filter: unknown) => reports.exportExcel(filter),
      exportPdf: () => shell.printToPdf(),
      print: () => shell.print()
    }
  };
}

export type ApiHandlers = ReturnType<typeof createApi>;

const PUBLIC = ['app.info', 'auth.status', 'auth.current', 'auth.setup', 'auth.login', 'auth.faceLogin', 'auth.logout'];

export async function dispatch(api: ApiHandlers, ctx: Ctx, channel: string, args: unknown[]): Promise<unknown> {
  const [group, method] = channel.split('.');
  const g = (api as unknown as Record<string, Record<string, (...a: unknown[]) => unknown>>)[group];
  if (!g || !Object.prototype.hasOwnProperty.call(g, method) || typeof g[method] !== 'function') throw new UserError('Unknown request.');
  if (PUBLIC.indexOf(channel) < 0 && !ctx.teacher) throw new UserError('Please sign in first.');
  return g[method].apply(null, Array.isArray(args) ? args : []);
}
