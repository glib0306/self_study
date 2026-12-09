/**
 * Development launcher: compiles the main process, starts the Next.js dev
 * server and opens Electron against it. Ctrl+C stops everything.
 */
const { spawn, spawnSync } = require('child_process');
const http = require('http');
const path = require('path');

const root = path.join(__dirname, '..');
const port = Number(process.env.LE_DEV_PORT || 3124);
// Tools come from the nearest node_modules/.bin: this app's own, or the shared app/node_modules.
const bin = (name) => {
  const file = process.platform === 'win32' ? name + '.cmd' : name;
  for (let dir = root; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', '.bin', file);
    if (require('fs').existsSync(candidate)) return candidate;
    if (path.dirname(dir) === dir) return file;
  }
};

const tsc = spawnSync(bin('tsc'), ['-p', 'tsconfig.electron.json'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
if (tsc.status !== 0) process.exit(tsc.status || 1);

const next = spawn(bin('next'), ['dev', '-p', String(port)], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
let electron = null;

function stop(code) {
  if (electron) electron.kill();
  next.kill();
  process.exit(code);
}
process.on('SIGINT', () => stop(0));
next.on('exit', (code) => stop(code || 0));

function waitForServer(attempt) {
  http
    .get({ host: '127.0.0.1', port, path: '/' }, (res) => {
      res.resume();
      electron = spawn(bin('electron'), ['.'], {
        cwd: root,
        stdio: 'inherit',
        shell: process.platform === 'win32',
        env: Object.assign({}, process.env, { LE_DEV_URL: 'http://127.0.0.1:' + port + '/' })
      });
      electron.on('exit', (code) => stop(code || 0));
    })
    .on('error', () => {
      if (attempt > 120) {
        console.error('The Next.js dev server did not start.');
        stop(1);
      } else setTimeout(() => waitForServer(attempt + 1), 1000);
    });
}
waitForServer(0);
