/**
 * electron-builder afterPack hook: sets Electron fuses in the packaged app's
 * .exe before the installer is made, so the shipped app cannot be turned into
 * a plain Node.js runtime or opened with a debugger to read keys or decrypted
 * course content from memory.
 *
 * Fuse wire format (Electron 22, wire version 1): the sentinel string below,
 * then a version byte, a length byte, then one byte per fuse:
 * '0' = off, '1' = on, 'r' = removed. Fuse order is fixed by Electron.
 */
const fs = require('fs');
const path = require('path');

const SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'latin1');
const WIRE_VERSION = 1;

// Index -> wanted state. Unlisted fuses keep Electron's default.
const WANTED = [
  { index: 0, name: 'RunAsNode', on: false }, // ELECTRON_RUN_AS_NODE ignored
  { index: 1, name: 'EnableCookieEncryption', on: true },
  { index: 2, name: 'EnableNodeOptionsEnvironmentVariable', on: false }, // NODE_OPTIONS ignored
  { index: 3, name: 'EnableNodeCliInspectArguments', on: false }, // --inspect / --inspect-brk ignored
  { index: 5, name: 'OnlyLoadAppFromAsar', on: true } // only resources/app.asar, no resources/app folder override
  // 4 EnableEmbeddedAsarIntegrityValidation: macOS only in Electron 22.
];

function flipFuses(exe) {
  const bin = fs.readFileSync(exe);
  const at = bin.indexOf(SENTINEL);
  if (at < 0 || bin.indexOf(SENTINEL, at + 1) >= 0) throw new Error('flip-fuses: expected exactly one fuse sentinel in ' + exe);
  const version = bin[at + SENTINEL.length];
  const length = bin[at + SENTINEL.length + 1];
  if (version !== WIRE_VERSION) throw new Error('flip-fuses: unsupported fuse wire version ' + version);
  const start = at + SENTINEL.length + 2;
  WANTED.forEach((f) => {
    if (f.index >= length) throw new Error('flip-fuses: this Electron has no fuse ' + f.name);
    const current = String.fromCharCode(bin[start + f.index]);
    if (current === 'r') throw new Error('flip-fuses: fuse ' + f.name + ' was removed in this Electron');
    bin[start + f.index] = (f.on ? '1' : '0').charCodeAt(0);
  });
  fs.writeFileSync(exe, bin);
  return bin.slice(start, start + length).toString('latin1');
}

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const exe = path.join(context.appOutDir, context.packager.appInfo.productFilename + '.exe');
  console.log('  • fuses set  ' + flipFuses(exe) + '  file=' + path.basename(exe));
};

module.exports.flipFuses = flipFuses;
