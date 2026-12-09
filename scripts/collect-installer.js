/**
 * Runs at the end of an Electron app's `npm run dist`: moves the finished
 * installer from <app>/release into the shared self-study/installers folder,
 * replacing older versions of the same app, then deletes <app>/release
 * (electron-builder's scratch output: unpacked app, blockmap, logs).
 *
 * Usage (from an app folder): node ../scripts/collect-installer.js
 */
const fs = require('fs');
const path = require('path');

const appDir = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
const product = (pkg.build && pkg.build.productName) || pkg.productName || pkg.name;
const releaseDir = path.join(appDir, (pkg.build && pkg.build.directories && pkg.build.directories.output) || 'release');
const installersDir = path.join(appDir, '..', 'installers');
const prefix = product + ' Setup ';
const fileName = prefix + pkg.version + '.exe';
const built = path.join(releaseDir, fileName);

if (!fs.existsSync(built)) {
  console.error('collect-installer: ' + built + ' was not found; did electron-builder finish?');
  process.exit(1);
}
fs.mkdirSync(installersDir, { recursive: true });
fs.readdirSync(installersDir)
  .filter((f) => f.indexOf(prefix) === 0 && /\.exe$/i.test(f))
  .forEach((f) => fs.unlinkSync(path.join(installersDir, f)));
fs.copyFileSync(built, path.join(installersDir, fileName));
fs.rmdirSync(releaseDir, { recursive: true });
console.log('collect-installer: installers/' + fileName);
