/**
 * Privacy-conscious device identifier (SRS 6.5, 8.2).
 *
 * The identifier is "HW-" + the first 12 hex digits of SHA-256 over a fixed
 * label and the Windows installation's MachineGuid. It is stable for the
 * Windows installation, reveals no hardware serial numbers, and cannot be
 * reversed into the MachineGuid. If the registry cannot be read (non-Windows
 * development machines) a random identifier is generated once and stored.
 */
import { execFileSync } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { MACHINE_ID_PATTERN } from '../../shared/license';

function readMachineGuid(): string | null {
  if (process.platform !== 'win32') return null;
  try {
    const root = process.env.SystemRoot || 'C:\\Windows';
    // 64-bit view first so a 32-bit process sees the same value.
    const out = execFileSync(path.join(root, 'System32', 'reg.exe'), ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    });
    const m = /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]{20,})/.exec(out);
    return m ? m[1].toLowerCase() : null;
  } catch (e) {
    return null;
  }
}

export function machineIdFrom(seed: string): string {
  return 'HW-' + createHash('sha256').update('slsp-machine|' + seed).digest('hex').slice(0, 12).toUpperCase();
}

/** Returns this device's identifier; `fallbackFile` stores the random fallback. */
export function getMachineId(fallbackFile: string, override?: string): string {
  if (override && MACHINE_ID_PATTERN.test(override)) return override.toUpperCase();
  const guid = readMachineGuid();
  if (guid) return machineIdFrom(guid);
  if (fs.existsSync(fallbackFile)) {
    const stored = fs.readFileSync(fallbackFile, 'utf8').trim();
    if (MACHINE_ID_PATTERN.test(stored)) return stored;
  }
  const id = machineIdFrom(randomBytes(32).toString('hex'));
  fs.mkdirSync(path.dirname(fallbackFile), { recursive: true });
  fs.writeFileSync(fallbackFile, id, 'utf8');
  return id;
}
