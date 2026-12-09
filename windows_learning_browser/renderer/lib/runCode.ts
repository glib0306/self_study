/**
 * Code execution from the UI (SRS 3.5).
 *  - JavaScript: a dedicated Web Worker created from a Blob. Workers have no
 *    DOM, no Node.js and (under the app's Content-Security-Policy) no network;
 *    a timeout terminates them.
 *  - HTML: rendered in an iframe with sandbox="allow-scripts" (unique origin).
 *  - Python / Java: separate processes started by the main process.
 */
import { CodeLanguage, CodeRunResult } from '../../shared/domain';
import { api } from './api';

const JS_TIMEOUT_MS = 5000;
const MAX_OUTPUT = 200000;

function runJavaScript(source: string): Promise<CodeRunResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const prelude =
      'var __out=[];function __fmt(a){try{return typeof a==="string"?a:JSON.stringify(a)}catch(e){return String(a)}}' +
      'var console={log:function(){postMessage({t:"out",v:Array.prototype.map.call(arguments,__fmt).join(" ")})},' +
      'info:function(){console.log.apply(null,arguments)},warn:function(){postMessage({t:"err",v:Array.prototype.map.call(arguments,__fmt).join(" ")})},' +
      'error:function(){console.warn.apply(null,arguments)}};self.fetch=undefined;self.XMLHttpRequest=undefined;self.importScripts=undefined;\n';
    const body = prelude + 'try{\n' + source + '\n}catch(e){postMessage({t:"err",v:String(e&&e.stack||e)})}\npostMessage({t:"done"});';
    const url = URL.createObjectURL(new Blob([body], { type: 'text/javascript' }));
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let finished = false;
    const worker = new Worker(url);
    const finish = (timedOut: boolean) => {
      if (finished) return;
      finished = true;
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve({ stdout, stderr, exitCode: timedOut || stderr ? 1 : 0, timedOut, truncated, durationMs: Date.now() - started });
    };
    const timer = setTimeout(() => {
      stderr += (stderr ? '\n' : '') + 'Stopped: time limit of ' + JS_TIMEOUT_MS / 1000 + ' s exceeded.';
      finish(true);
    }, JS_TIMEOUT_MS);
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as { t: string; v?: string };
      if (m.t === 'done') {
        clearTimeout(timer);
        finish(false);
        return;
      }
      const line = (m.v || '') + '\n';
      if (stdout.length + stderr.length + line.length > MAX_OUTPUT) {
        truncated = true;
        return;
      }
      if (m.t === 'out') stdout += line;
      else stderr += line;
    };
    worker.onerror = (e: ErrorEvent) => {
      e.preventDefault();
      stderr += e.message + (e.lineno ? ' (line ' + Math.max(1, e.lineno - 2) + ')' : '') + '\n';
      clearTimeout(timer);
      finish(false);
    };
  });
}

export interface RunOutcome extends CodeRunResult {
  /** For HTML: the document to show in a sandboxed iframe. */
  html?: string;
}

export async function runCode(language: CodeLanguage, source: string, stdin = ''): Promise<RunOutcome> {
  switch (language) {
    case 'javascript':
      return runJavaScript(source);
    case 'python':
      return api.code.runPython(source, stdin);
    case 'java':
      return api.code.runJava(source, stdin);
    case 'html':
      return { stdout: '', stderr: '', exitCode: 0, timedOut: false, truncated: false, durationMs: 0, html: source };
    default:
      throw new Error('Running ' + language + ' code is not supported. Supported: Python, JavaScript, Java, HTML.');
  }
}

export function canRun(language: string): boolean {
  return ['javascript', 'python', 'java', 'html'].indexOf(language) >= 0;
}
