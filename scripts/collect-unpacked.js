/**
 * Runs at the end of an Electron app's `npm run pack` (a test build without an
 * installer): moves electron-builder's <app>/release/win-unpacked folder to
 * self-study/installers/<product> (win-unpacked), replacing an older one, then
 * deletes <app>/release. Start the app with the .exe inside that folder.
 *
 * Usage (from an app folder): node ../scripts/collect-unpacked.js
 */
const fs = require('fs');
const path = require('path');

const appDir = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
const product = (pkg.build && pkg.build.productName) || pkg.productName || pkg.name;
const releaseDir = path.join(appDir, (pkg.build && pkg.build.directories && pkg.build.directories.output) || 'release');
const unpacked = path.join(releaseDir, 'win-unpacked');
const target = path.join(appDir, '..', 'installers', product + ' (win-unpacked)');

if (!fs.existsSync(path.join(unpacked, product + '.exe'))) {
  console.error('collect-unpacked: ' + path.join(unpacked, product + '.exe') + ' was not found; did electron-builder finish?');
  process.exit(1);
}
fs.mkdirSync(path.dirname(target), { recursive: true });
try {
  if (fs.existsSync(target)) fs.rmdirSync(target, { recursive: true });
} catch (e) {
  console.error('collect-unpacked: cannot replace ' + target + ' (' + e.code + '). Close "' + product + '" if it is running from that folder, then run the command again.');
  process.exit(1);
}
fs.renameSync(unpacked, target);
fs.rmdirSync(releaseDir, { recursive: true });
console.log('collect-unpacked: installers/' + path.basename(target) + '/' + product + '.exe');
