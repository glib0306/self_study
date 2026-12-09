/**
 * ZIP attachment integrity validation (SRS 3.6). Checks that the archive opens,
 * that every entry's CRC-32 and size match, and rejects path traversal
 * ("zip slip"), encrypted entries and decompression bombs.
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as yauzl from 'yauzl';
import { ZipEntryInfo, ZipValidation } from '../../shared/domain';

const MAX_ENTRIES = 20000;
const MAX_TOTAL_UNCOMPRESSED = 4 * 1024 * 1024 * 1024;
const MAX_RATIO = 200;
const LISTED_ENTRIES = 500;

let CRC_TABLE: Int32Array | null = null;
function crcTable(): Int32Array {
  if (CRC_TABLE) return CRC_TABLE;
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  CRC_TABLE = t;
  return t;
}

export function crc32Update(crc: number, buf: Buffer): number {
  const t = crcTable();
  let c = crc ^ -1;
  for (let i = 0; i < buf.length; i += 1) c = t[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

export function isUnsafeEntryName(name: string): boolean {
  if (name.indexOf('\u0000') >= 0) return true;
  const normalized = name.replace(/\\/g, '/');
  if (normalized.charAt(0) === '/' || /^[A-Za-z]:/.test(normalized)) return true;
  return normalized.split('/').some((part) => part === '..');
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    fs.createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

export async function validateZip(file: string, displayName?: string): Promise<ZipValidation> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const entries: ZipEntryInfo[] = [];
  let entryCount = 0;
  let totalUncompressed = 0;
  const stat = fs.statSync(file);
  const sha256 = await sha256File(file);

  await new Promise<void>((resolve) => {
    yauzl.open(file, { lazyEntries: true, validateEntrySizes: true, strictFileNames: false }, (openErr, zip) => {
      if (openErr || !zip) {
        errors.push('The file is not a readable ZIP archive (' + (openErr ? openErr.message : 'unknown error') + ').');
        resolve();
        return;
      }
      const fail = (msg: string) => {
        errors.push(msg);
        zip.close();
        resolve();
      };
      zip.on('error', (e: Error) => fail('The archive is damaged: ' + e.message));
      zip.on('end', () => resolve());
      zip.on('entry', (entry: yauzl.Entry) => {
        entryCount += 1;
        if (entryCount > MAX_ENTRIES) return fail('The archive has more than ' + MAX_ENTRIES + ' entries.');
        const name = entry.fileName;
        const isDirectory = /\/$/.test(name);
        if (isUnsafeEntryName(name)) errors.push('Unsafe path in archive: ' + name);
        if ((entry.generalPurposeBitFlag & 0x1) !== 0) errors.push('Encrypted entries are not supported: ' + name);
        totalUncompressed += entry.uncompressedSize;
        if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED) return fail('The archive expands to more than 4 GB.');
        if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > MAX_RATIO && entry.uncompressedSize > 10 * 1024 * 1024)
          return fail('Suspicious compression ratio (possible ZIP bomb): ' + name);
        if (entries.length < LISTED_ENTRIES) entries.push({ name, size: entry.uncompressedSize, compressedSize: entry.compressedSize, isDirectory });
        if (isDirectory || (entry.generalPurposeBitFlag & 0x1) !== 0) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) return fail('Cannot read ' + name + ': ' + (streamErr ? streamErr.message : 'unknown error'));
          let crc = 0;
          stream.on('data', (chunk: Buffer) => (crc = crc32Update(crc, chunk)));
          stream.on('error', (e: Error) => fail('Damaged entry ' + name + ': ' + e.message));
          stream.on('end', () => {
            if (crc !== entry.crc32) errors.push('Checksum mismatch (damaged data): ' + name);
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });

  if (entryCount === 0 && errors.length === 0) warnings.push('The archive is empty.');
  if (entryCount > LISTED_ENTRIES) warnings.push('Only the first ' + LISTED_ENTRIES + ' entries are listed.');
  return {
    valid: errors.length === 0,
    errors: errors.slice(0, 50),
    warnings,
    fileName: displayName || path.basename(file),
    fileSize: stat.size,
    sha256,
    entryCount,
    totalUncompressedSize: totalUncompressed,
    entries,
    validatedAt: new Date().toISOString()
  };
}
