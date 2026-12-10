/**
 * Windows BMP reader for QR images. Electron's nativeImage reads only PNG and
 * JPEG, but the QR License Number Generator saves license, score and unlock
 * codes as BMP (and students may save them with Paint), so BMP is decoded
 * here: 1, 4 and 8-bit palette images, 16, 24 and 32-bit images, bottom-up
 * or top-down, uncompressed or with bit fields. The same file is in
 * windows_learning_browser/electron/util/bmp.ts.
 */

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Largest side handed to the QR reader; bigger images are sampled down. */
const MAX_SIDE = 1600;

export function isBmp(bytes: Buffer): boolean {
  return bytes.length > 26 && bytes[0] === 0x42 && bytes[1] === 0x4d;
}

function maskShift(mask: number): { shift: number; max: number } {
  if (!mask) return { shift: 0, max: 0 };
  let shift = 0;
  while (((mask >>> shift) & 1) === 0) shift += 1;
  return { shift, max: mask >>> shift };
}

/** Decodes a BMP file into RGBA pixels, or returns null when the format is not supported. */
export function decodeBmp(b: Buffer): RgbaImage | null {
  if (!isBmp(b)) return null;
  const dataOffset = b.readUInt32LE(10);
  const headerSize = b.readUInt32LE(14);
  let width: number;
  let rawHeight: number;
  let bpp: number;
  let compression = 0;
  let colors = 0;
  if (headerSize === 12) {
    width = b.readUInt16LE(18);
    rawHeight = b.readInt16LE(20);
    bpp = b.readUInt16LE(24);
  } else if (headerSize >= 40) {
    width = b.readInt32LE(18);
    rawHeight = b.readInt32LE(22);
    bpp = b.readUInt16LE(28);
    compression = b.readUInt32LE(30);
    colors = b.readUInt32LE(46);
  } else return null;
  const topDown = rawHeight < 0;
  const height = Math.abs(rawHeight);
  if (width <= 0 || height <= 0 || width > 20000 || height > 20000) return null;
  // 0 = BI_RGB, 3 = BI_BITFIELDS, 6 = BI_ALPHABITFIELDS; run-length compressed files are not read.
  if (compression !== 0 && compression !== 3 && compression !== 6) return null;
  if ([1, 4, 8, 16, 24, 32].indexOf(bpp) < 0) return null;

  let palette: number[][] = [];
  if (bpp <= 8) {
    const entry = headerSize === 12 ? 3 : 4;
    const count = colors || 1 << bpp;
    const start = 14 + headerSize;
    for (let i = 0; i < count && start + i * entry + 2 < b.length; i += 1) {
      const o = start + i * entry;
      palette.push([b[o + 2], b[o + 1], b[o]]);
    }
    if (!palette.length) palette = [[0, 0, 0], [255, 255, 255]];
  }
  // Colour masks for 16 and 32-bit images.
  let masks = bpp === 16 ? [0x7c00, 0x03e0, 0x001f] : [0xff0000, 0x00ff00, 0x0000ff];
  if (compression === 3 || compression === 6) {
    const at = headerSize >= 52 ? 14 + 40 : 14 + headerSize;
    if (at + 12 <= b.length) masks = [b.readUInt32LE(at), b.readUInt32LE(at + 4), b.readUInt32LE(at + 8)];
  }
  const ms = masks.map(maskShift);

  const rowBytes = Math.ceil((width * bpp) / 32) * 4;
  if (dataOffset + rowBytes * height > b.length) return null;
  // Sample big images down (nearest pixel) so the QR reader stays fast.
  const step = Math.max(1, Math.ceil(Math.max(width, height) / MAX_SIDE));
  const outW = Math.floor(width / step);
  const outH = Math.floor(height / step);
  const data = new Uint8ClampedArray(outW * outH * 4);
  for (let oy = 0; oy < outH; oy += 1) {
    const y = oy * step;
    const row = dataOffset + (topDown ? y : height - 1 - y) * rowBytes;
    for (let ox = 0; ox < outW; ox += 1) {
      const x = ox * step;
      let r = 0;
      let g = 0;
      let bl = 0;
      if (bpp <= 8) {
        const bit = x * bpp;
        const byte = b[row + (bit >> 3)];
        const index = bpp === 8 ? byte : (byte >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
        const c = palette[index] || [0, 0, 0];
        r = c[0];
        g = c[1];
        bl = c[2];
      } else if (bpp === 24) {
        const o = row + x * 3;
        bl = b[o];
        g = b[o + 1];
        r = b[o + 2];
      } else {
        const v = bpp === 16 ? b.readUInt16LE(row + x * 2) : b.readUInt32LE(row + x * 4);
        const ch = ms.map((m, i) => (m.max ? Math.round((((v & masks[i]) >>> m.shift) * 255) / m.max) : 0));
        r = ch[0];
        g = ch[1];
        bl = ch[2];
      }
      const i = (oy * outW + ox) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = bl;
      data[i + 3] = 255;
    }
  }
  return { width: outW, height: outH, data };
}
