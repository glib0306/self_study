/**
 * Content-based file type detection. The file extension alone is never trusted:
 * the leading bytes must match the claimed type (SRS 10: input validation).
 */
import * as path from 'path';
import { AssetKind } from '../../shared/domain';

export interface DetectedType {
  kind: AssetKind;
  mimeType: string;
}

const CODE_EXT: Record<string, string> = {
  '.py': 'text/x-python',
  '.js': 'text/javascript',
  '.ts': 'text/typescript',
  '.java': 'text/x-java',
  '.c': 'text/x-c',
  '.h': 'text/x-c',
  '.cpp': 'text/x-c++',
  '.hpp': 'text/x-c++',
  '.cs': 'text/x-csharp',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.sql': 'text/x-sql',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.kt': 'text/x-kotlin',
  '.go': 'text/x-go',
  '.rb': 'text/x-ruby',
  '.php': 'text/x-php',
  '.sh': 'text/x-sh'
};

function startsWith(buf: Buffer, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) if (buf[offset + i] !== bytes[i]) return false;
  return true;
}

function ascii(buf: Buffer, start: number, end: number): string {
  return buf.slice(start, end).toString('latin1');
}

function looksLikeText(buf: Buffer): boolean {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i += 1) {
    const b = buf[i];
    if (b === 0) return false;
  }
  return true;
}

function isAnimatedPng(buf: Buffer): boolean {
  return buf.indexOf('acTL', 0, 'latin1') > 0 && buf.indexOf('acTL', 0, 'latin1') < Math.min(buf.length, 512 * 1024);
}

function isAnimatedWebp(buf: Buffer): boolean {
  return ascii(buf, 12, 16) === 'VP8X' && (buf[20] & 0x02) !== 0;
}

function isAnimatedGif(buf: Buffer): boolean {
  // More than one image descriptor following a graphic control extension.
  let count = 0;
  for (let i = 0; i < buf.length - 9 && count < 2; i += 1) {
    if (buf[i] === 0x00 && buf[i + 1] === 0x21 && buf[i + 2] === 0xf9 && buf[i + 3] === 0x04 && buf[i + 8] === 0x00 && (buf[i + 9] === 0x2c || buf[i + 9] === 0x21)) count += 1;
  }
  return count > 1;
}

/** Detects type from the first bytes (head should hold at least 64 KiB when available). */
export function detectType(fileName: string, head: Buffer): DetectedType {
  const ext = path.extname(fileName).toLowerCase();
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47])) return { kind: isAnimatedPng(head) ? 'animation' : 'image', mimeType: 'image/png' };
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { kind: 'image', mimeType: 'image/jpeg' };
  if (ascii(head, 0, 4) === 'GIF8') return { kind: isAnimatedGif(head) ? 'animation' : 'image', mimeType: 'image/gif' };
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return { kind: isAnimatedWebp(head) ? 'animation' : 'image', mimeType: 'image/webp' };
  if (startsWith(head, [0x42, 0x4d]) && ext === '.bmp') return { kind: 'image', mimeType: 'image/bmp' };
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WAVE') return { kind: 'audio', mimeType: 'audio/wav' };
  if (ascii(head, 0, 3) === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && ext === '.mp3')) return { kind: 'audio', mimeType: 'audio/mpeg' };
  if (ascii(head, 0, 4) === 'OggS') return { kind: 'audio', mimeType: 'audio/ogg' };
  if (ascii(head, 0, 4) === 'fLaC') return { kind: 'audio', mimeType: 'audio/flac' };
  if (ascii(head, 4, 8) === 'ftyp') {
    const brand = ascii(head, 8, 12);
    if (brand === 'M4A ' || ext === '.m4a') return { kind: 'audio', mimeType: 'audio/mp4' };
    return { kind: 'video', mimeType: 'video/mp4' };
  }
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: 'video', mimeType: 'video/webm' };
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06])) {
    if (ext === '.docx') return { kind: 'document', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    if (ext === '.xlsx') return { kind: 'document', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    if (ext === '.pptx') return { kind: 'document', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    return { kind: 'zip', mimeType: 'application/zip' };
  }
  if (ascii(head, 0, 5) === '%PDF-') return { kind: 'document', mimeType: 'application/pdf' };
  if (looksLikeText(head)) {
    const text = head.slice(0, 2048).toString('utf8').trim().toLowerCase();
    if (ext === '.svg' && (text.indexOf('<svg') >= 0)) return { kind: 'image', mimeType: 'image/svg+xml' };
    if (CODE_EXT[ext]) return { kind: 'code', mimeType: CODE_EXT[ext] };
    return { kind: 'document', mimeType: 'text/plain' };
  }
  return { kind: 'other', mimeType: 'application/octet-stream' };
}

/** Reads pixel dimensions of PNG, JPEG, GIF and WebP images. */
export function imageSize(head: Buffer, mimeType: string): { width: number; height: number } | null {
  try {
    if (mimeType === 'image/png' && head.length >= 24) return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
    if (mimeType === 'image/gif' && head.length >= 10) return { width: head.readUInt16LE(6), height: head.readUInt16LE(8) };
    if (mimeType === 'image/webp' && head.length >= 30) {
      const chunk = ascii(head, 12, 16);
      if (chunk === 'VP8X') return { width: 1 + head.readUIntLE(24, 3), height: 1 + head.readUIntLE(27, 3) };
      if (chunk === 'VP8 ') return { width: head.readUInt16LE(26) & 0x3fff, height: head.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') {
        const bits = head.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
    }
    if (mimeType === 'image/jpeg') {
      let i = 2;
      while (i + 9 < head.length) {
        if (head[i] !== 0xff) return null;
        const marker = head[i + 1];
        const len = head.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
          return { width: head.readUInt16BE(i + 7), height: head.readUInt16BE(i + 5) };
        i += 2 + len;
      }
    }
  } catch (e) {
    return null;
  }
  return null;
}

export const SIZE_LIMITS: Record<AssetKind, number> = {
  image: 50 * 1024 * 1024,
  animation: 200 * 1024 * 1024,
  audio: 200 * 1024 * 1024,
  video: 2 * 1024 * 1024 * 1024,
  code: 5 * 1024 * 1024,
  zip: 2 * 1024 * 1024 * 1024,
  document: 500 * 1024 * 1024,
  other: 500 * 1024 * 1024
};
