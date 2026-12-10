/**
 * Copies the face recognition library and its three models into public/ so the
 * app loads them from its own files (no network). Run before next build/dev.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
// Found in this app's node_modules or the shared app/node_modules.
const src = path.dirname(require.resolve('@vladmandic/face-api/package.json', { paths: [root] }));
const vendor = path.join(root, 'public', 'vendor');
const models = path.join(root, 'public', 'models');
fs.mkdirSync(vendor, { recursive: true });
fs.mkdirSync(models, { recursive: true });
fs.copyFileSync(path.join(src, 'dist', 'face-api.js'), path.join(vendor, 'face-api.js'));
['tiny_face_detector_model', 'face_landmark_68_model', 'face_recognition_model'].forEach((m) => {
  ['-weights_manifest.json', '.bin'].forEach((ext) => fs.copyFileSync(path.join(src, 'model', m + ext), path.join(models, m + ext)));
});
console.log('face-api and models copied to public/');
