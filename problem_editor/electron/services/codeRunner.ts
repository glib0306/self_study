/**
 * Code execution for the code editor (SRS 3.5).
 *
 * Isolation applied here: every run gets a fresh empty temporary directory as
 * its working directory, a minimal environment (no user variables), no window,
 * a wall-clock timeout that kills the whole process tree, and capped output.
 * Python runs in isolated mode (-I: ignores PYTHON* variables and user site
 * packages). JavaScript and HTML run in the renderer's sandboxed Web Worker /
 * sandboxed iframe, not here.
 *
 * Limitation: Windows 7 offers no OS-level sandbox for child processes, so the
 * code still runs with the signed-in Windows user's file permissions. Only
 * authors (signed-in editor users) can run code.
 */
import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CodeRunResult } from '../../shared/domain';
import { UserError } from '../util/common';

const MAX_OUTPUT = 256 * 1024;
const MAX_SOURCE = 1024 * 1024;

export interface RunnerConfig {
  pythonPath: string;
  javaHome: string;
  timeoutSeconds: number;
}

function minimalEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = ['SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'PATHEXT', 'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'];
  const env = {} as NodeJS.ProcessEnv;
  keep.forEach((k) => {
    if (process.env[k]) env[k] = process.env[k];
  });
  env.PATH = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : '';
  env.PYTHONIOENCODING = 'utf-8';
  env.PYTHONDONTWRITEBYTECODE = '1';
  return Object.assign(env, extra);
}

function killTree(pid: number): void {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (e) {
      /* already exited */
    }
  }
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pe-run-'));
}

function removeDir(dir: string): void {
  try {
    const anyFs = fs as unknown as { rmSync?: (p: string, o: object) => void };
    if (anyFs.rmSync) anyFs.rmSync(dir, { recursive: true, force: true });
    else fs.rmdirSync(dir, { recursive: true });
  } catch (e) {
    /* best effort */
  }
}

function runProcess(command: string, args: string[], cwd: string, stdin: string, timeoutMs: number, env: NodeJS.ProcessEnv): Promise<CodeRunResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    const child = spawn(command, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32' });
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) killTree(child.pid);
    }, timeoutMs);
    const append = (current: string, chunk: Buffer): string => {
      if (current.length >= MAX_OUTPUT) {
        truncated = true;
        if (child.pid) killTree(child.pid);
        return current;
      }
      const next = current + chunk.toString('utf8');
      if (next.length > MAX_OUTPUT) {
        truncated = true;
        return next.slice(0, MAX_OUTPUT);
      }
      return next;
    };
    child.stdout.on('data', (c: Buffer) => (stdout = append(stdout, c)));
    child.stderr.on('data', (c: Buffer) => (stderr = append(stderr, c)));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: stderr + e.message, exitCode: null, timedOut, truncated, durationMs: Date.now() - started });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code, timedOut, truncated, durationMs: Date.now() - started });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(stdin);
  });
}

/**
 * Returns the absolute path of a Python 3 interpreter. The path must be
 * absolute because programs run with a minimal environment (no user PATH).
 */
export function findPython(configured: string): string | null {
  const candidates = [configured, 'python', 'python3', 'py'].filter((c) => !!c);
  for (const c of candidates) {
    const args = (c === 'py' ? ['-3'] : []).concat(['-c', 'import sys; print(sys.executable if sys.version_info[0] == 3 else "")']);
    const r = spawnSync(c, args, { windowsHide: true, timeout: 8000, encoding: 'utf8' });
    const exe = r.status === 0 && typeof r.stdout === 'string' ? r.stdout.trim().split(/\r?\n/).pop() || '' : '';
    if (exe && path.isAbsolute(exe) && fs.existsSync(exe)) return exe;
  }
  return null;
}

/** Absolute path of a program found on the PATH of the editor process. */
function which(program: string): string | null {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [program], { windowsHide: true, timeout: 5000, encoding: 'utf8' });
  if (r.status !== 0 || typeof r.stdout !== 'string') return null;
  const first = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => !!l)[0];
  return first && path.isAbsolute(first) && fs.existsSync(first) ? first : null;
}

export function findJava(javaHome: string): { javac: string; java: string } | null {
  const homes = [javaHome, process.env.JAVA_HOME || ''].filter((h) => !!h);
  for (const home of homes) {
    const javac = path.join(home, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac');
    const java = path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    if (fs.existsSync(javac) && fs.existsSync(java)) return { javac, java };
  }
  const javac = which('javac');
  if (!javac) return null;
  const java = path.join(path.dirname(javac), process.platform === 'win32' ? 'java.exe' : 'java');
  return fs.existsSync(java) ? { javac, java } : null;
}

export async function runPython(source: string, stdin: string, config: RunnerConfig): Promise<CodeRunResult> {
  if (typeof source !== 'string' || source.length > MAX_SOURCE) throw new UserError('The source code is too large.');
  const python = findPython(config.pythonPath);
  if (!python) throw new UserError('Python was not found. Install Python 3 or set its path in Settings > General.');
  const dir = makeTempDir();
  try {
    fs.writeFileSync(path.join(dir, 'main.py'), source, 'utf8');
    const args = ['-I', '-B', 'main.py'];
    return await runProcess(python, args, dir, String(stdin || ''), config.timeoutSeconds * 1000, minimalEnv());
  } finally {
    removeDir(dir);
  }
}

export async function runJava(source: string, stdin: string, config: RunnerConfig): Promise<CodeRunResult> {
  if (typeof source !== 'string' || source.length > MAX_SOURCE) throw new UserError('The source code is too large.');
  const tools = findJava(config.javaHome);
  if (!tools) throw new UserError('A Java JDK was not found. Set the JDK folder in Settings > General.');
  const match = /public\s+(?:final\s+|abstract\s+)*class\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(source);
  const className = match ? match[1] : 'Main';
  const dir = makeTempDir();
  try {
    fs.writeFileSync(path.join(dir, className + '.java'), source, 'utf8');
    const env = minimalEnv();
    const compile = await runProcess(tools.javac, ['-encoding', 'UTF-8', '-nowarn', className + '.java'], dir, '', config.timeoutSeconds * 1000, env);
    if (compile.exitCode !== 0) return compile;
    const run = await runProcess(tools.java, ['-Xmx256m', '-Dfile.encoding=UTF-8', '-cp', '.', className], dir, String(stdin || ''), config.timeoutSeconds * 1000, env);
    run.durationMs += compile.durationMs;
    return run;
  } finally {
    removeDir(dir);
  }
}
