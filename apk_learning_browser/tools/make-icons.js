/**
 * Converts Lucide icons (the icon set of the Windows Learning Browser) into
 * Android VectorDrawables (24dp, stroked, tinted by the views that use them).
 *
 * Usage (Node 12):  node tools/make-icons.js
 * Reads lucide-react (from the shared app/node_modules); writes
 * app/src/main/res/drawable/ic_<name>.xml.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const SRC = path.join(path.dirname(require.resolve('lucide-react/package.json', { paths: [path.resolve(__dirname, '..', '..', 'windows_learning_browser')] })), 'dist', 'esm', 'icons');
const OUT = path.resolve(__dirname, '..', 'app', 'src', 'main', 'res', 'drawable');

const ICONS = [
  'home', 'book-open', 'play-circle', 'clipboard-check', 'bar-chart-3', 'qr-code', 'download', 'settings', 'info', 'bell',
  'menu', 'log-out', 'user', 'check-circle-2', 'wifi-off', 'scan-face', 'key-round', 'camera', 'chevron-right', 'chevron-left',
  'arrow-left', 'bookmark', 'sticky-note', 'code-2', 'image', 'paperclip', 'clock', 'flag', 'trophy', 'award', 'star', 'trash-2',
  'refresh-cw', 'upload', 'file-text', 'shield-check', 'lock', 'share-2', 'copy', 'help-circle', 'play', 'x', 'check', 'search',
  'list-checks', 'folder-open', 'layout-dashboard', 'graduation-cap', 'timer', 'alert-triangle', 'x-circle', 'smartphone',
  'user-plus', 'log-in', 'monitor-play', 'volume-2', 'puzzle', 'shield', 'calendar-check', 'activity', 'save', 'send', 'maximize-2',
  'type', 'globe', 'palette', 'database', 'hard-drive', 'cpu', 'heart', 'package', 'scan-line', 'file-down', 'trending-up', 'circle',
  // Redesign (app bars, tabs, settings rows).
  'more-vertical', 'grip', 'layers', 'target', 'unlink', 'list', 'scan', 'folder', 'arrow-up-down', 'calendar', 'history',
  'chevron-down', 'pie-chart', 'file-spreadsheet', 'pause', 'rotate-ccw', 'gauge', 'badge-check', 'folder-input'
];

function num(v) {
  return Number(v || 0);
}

function rectPath(a) {
  const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
  const rx = Math.min(num(a.rx || a.ry), w / 2), ry = Math.min(num(a.ry || a.rx), h / 2);
  if (!rx) return 'M' + x + ' ' + y + 'h' + w + 'v' + h + 'h' + -w + 'z';
  return (
    'M' + (x + rx) + ' ' + y + 'h' + (w - 2 * rx) + 'a' + rx + ' ' + ry + ' 0 0 1 ' + rx + ' ' + ry + 'v' + (h - 2 * ry) +
    'a' + rx + ' ' + ry + ' 0 0 1 ' + -rx + ' ' + ry + 'h' + -(w - 2 * rx) + 'a' + rx + ' ' + ry + ' 0 0 1 ' + -rx + ' ' + -ry +
    'v' + -(h - 2 * ry) + 'a' + rx + ' ' + ry + ' 0 0 1 ' + rx + ' ' + -ry + 'z'
  );
}

function ellipsePath(cx, cy, rx, ry) {
  return 'M' + (cx - rx) + ' ' + cy + 'a' + rx + ' ' + ry + ' 0 1 0 ' + 2 * rx + ' 0a' + rx + ' ' + ry + ' 0 1 0 ' + -2 * rx + ' 0z';
}

function toPath(tag, a) {
  switch (tag) {
    case 'path':
      return a.d;
    case 'rect':
      return rectPath(a);
    case 'circle':
      return ellipsePath(num(a.cx), num(a.cy), num(a.r), num(a.r));
    case 'ellipse':
      return ellipsePath(num(a.cx), num(a.cy), num(a.rx), num(a.ry));
    case 'line':
      return 'M' + num(a.x1) + ' ' + num(a.y1) + 'L' + num(a.x2) + ' ' + num(a.y2);
    case 'polyline':
    case 'polygon': {
      const pts = String(a.points).trim().split(/[\s,]+/).map(Number);
      let d = 'M' + pts[0] + ' ' + pts[1];
      for (let i = 2; i < pts.length; i += 2) d += 'L' + pts[i] + ' ' + pts[i + 1];
      return tag === 'polygon' ? d + 'z' : d;
    }
    default:
      throw new Error('unsupported element ' + tag);
  }
}

/**
 * Rewrites every number of a path with a leading zero ("-.5" becomes "-0.5")
 * and explicit separators: some Android versions crash on ".5" or "1.5.5".
 */
function normalizePath(d) {
  return String(d)
    .replace(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g, (m) => ' ' + String(Number(m)) + ' ')
    .replace(/\s+/g, ' ')
    .replace(/ ?([A-Za-z]) ?/g, '$1')
    .trim();
}

function parseNodes(src) {
  const start = src.indexOf('[', src.indexOf('createLucideIcon('));
  const end = src.lastIndexOf(']);');
  const body = src.slice(start, end + 1).replace(/key:\s*"[^"]*"/g, '');
  // The node list is plain JS object/array literals: evaluate it in isolation.
  return Function('"use strict"; return (' + body + ');')();
}

fs.mkdirSync(OUT, { recursive: true });
ICONS.forEach((name) => {
  const file = path.join(SRC, name + '.mjs');
  if (!fs.existsSync(file)) throw new Error('icon not found: ' + name);
  const nodes = parseNodes(fs.readFileSync(file, 'utf8'));
  const paths = nodes
    .map(([tag, attrs]) => {
      const d = normalizePath(toPath(tag, attrs));
      const filled = attrs.fill && attrs.fill !== 'none';
      return (
        '    <path\n        android:pathData="' + d + '"\n' +
        (filled ? '        android:fillColor="#FF000000"\n' : '        android:fillColor="#00000000"\n') +
        '        android:strokeColor="#FF000000"\n        android:strokeWidth="2"\n        android:strokeLineCap="round"\n        android:strokeLineJoin="round" />'
      );
    })
    .join('\n');
  const xml =
    '<?xml version="1.0" encoding="utf-8"?>\n<!-- Lucide icon "' + name + '" (ISC license), generated by tools/make-icons.js -->\n' +
    '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n    android:width="24dp"\n    android:height="24dp"\n    android:viewportWidth="24"\n    android:viewportHeight="24"\n    android:tint="?attr/colorControlNormal">\n' +
    paths + '\n</vector>\n';
  fs.writeFileSync(path.join(OUT, 'ic_' + name.replace(/-/g, '_') + '.xml'), xml);
});
console.log(ICONS.length + ' icons written to ' + OUT);
