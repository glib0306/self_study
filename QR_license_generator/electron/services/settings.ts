/** Application settings (Settings page), stored as one JSON value. */
import * as path from 'path';
import { GeneratorSettings } from '../../shared/generator';
import { parseJson, UserError } from '../util/common';
import { audit, Ctx, requirePermission } from './context';
import { applyPrefix, validateFormat } from './licenses';

export function defaultSettings(dataDir: string): GeneratorSettings {
  return {
    organizationName: 'Self-Learning Support Program',
    administratorName: 'Admin',
    language: 'en',
    theme: 'light',
    dateFormat: 'YYYY-MM-DD',
    timeFormat: '24h',
    autoBackup: true,
    backupEveryDays: 7,
    backupDir: path.join(dataDir, 'Backup'),
    defaultPrefix: 'SLSP',
    defaultFormat: 'SLSP-XXXX-XXXX',
    defaultValidityDays: 365,
    defaultBindToDevice: true,
    defaultCurrency: 'USD',
    packageDir: path.join(dataDir, 'Packages'),
    copyPackages: true,
    storageQuotaGb: 100,
    maxDevicesPerStudent: 3,
    updateDir: ''
  };
}

const ONE_OF: Partial<Record<keyof GeneratorSettings, string[]>> = {
  language: ['en', 'zh-CN'],
  theme: ['light', 'dark'],
  dateFormat: ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY'],
  timeFormat: ['24h', '12h']
};

const NUMBERS: Partial<Record<keyof GeneratorSettings, [number, number]>> = {
  backupEveryDays: [1, 90],
  defaultValidityDays: [0, 3650],
  storageQuotaGb: [1, 100000],
  maxDevicesPerStudent: [1, 20]
};

export function validateSettings(input: Record<string, unknown>, base: GeneratorSettings): GeneratorSettings {
  const out = Object.assign({}, base) as unknown as Record<string, unknown>;
  (Object.keys(base) as Array<keyof GeneratorSettings>).forEach((k) => {
    if (input[k] === undefined) return;
    const v = input[k];
    const allowed = ONE_OF[k];
    const range = NUMBERS[k];
    if (allowed) {
      if (allowed.indexOf(String(v)) < 0) throw new UserError('Invalid value for ' + k + '.');
      out[k] = String(v);
    } else if (range) {
      const n = Number(v);
      if (!Number.isInteger(n) || n < range[0] || n > range[1]) throw new UserError(k + ' must be ' + range[0] + '-' + range[1] + '.');
      out[k] = n;
    } else if (typeof base[k] === 'boolean') {
      if (typeof v !== 'boolean') throw new UserError('Invalid value for ' + k + '.');
      out[k] = v;
    } else {
      const s = String(v).trim();
      if (s.length > 260) throw new UserError(k + ' is too long.');
      out[k] = s;
    }
  });
  const s = out as unknown as GeneratorSettings;
  if (!s.organizationName) throw new UserError('Enter the organization name.');
  if (!/^[A-Z0-9]{1,10}$/.test(s.defaultPrefix.toUpperCase())) throw new UserError('The license prefix may contain 1-10 letters and digits.');
  s.defaultPrefix = s.defaultPrefix.toUpperCase();
  s.defaultFormat = validateFormat(applyPrefix(validateFormat(s.defaultFormat), s.defaultPrefix));
  if (!/^[A-Z]{0,8}$/.test(s.defaultCurrency.toUpperCase())) throw new UserError('The currency must be a code such as USD.');
  s.defaultCurrency = s.defaultCurrency.toUpperCase();
  if (!path.isAbsolute(s.backupDir) || !path.isAbsolute(s.packageDir)) throw new UserError('Folders must be full paths.');
  if (s.updateDir && !path.isAbsolute(s.updateDir)) throw new UserError('Folders must be full paths.');
  return s;
}

export class SettingsService {
  private cache: GeneratorSettings | null = null;

  constructor(private ctx: Ctx, private dataDir: string) {}

  get(): GeneratorSettings {
    if (this.cache) return Object.assign({}, this.cache);
    const raw = this.ctx.db.scalar("SELECT value FROM settings WHERE key = 'settings'");
    const base = defaultSettings(this.dataDir);
    let s = base;
    try {
      s = validateSettings(parseJson<Record<string, unknown>>(raw ? String(raw) : '{}', {}), base);
    } catch (e) {
      s = base;
    }
    this.cache = s;
    return Object.assign({}, s);
  }

  update(patch: Record<string, unknown>): GeneratorSettings {
    requirePermission(this.ctx, 'settings');
    const next = validateSettings(patch || {}, this.get());
    this.ctx.db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('settings', :v)", { v: JSON.stringify(next) });
    this.cache = next;
    audit(this.ctx, 'update', 'settings', null, Object.keys(patch || {}).join(', '));
    return this.get();
  }

  reset(): GeneratorSettings {
    requirePermission(this.ctx, 'settings');
    this.ctx.db.run("DELETE FROM settings WHERE key = 'settings'");
    this.cache = null;
    audit(this.ctx, 'reset', 'settings', null);
    return this.get();
  }

  /** Values readable before sign-in (sign-in screen appearance). */
  appearance(): { language: string; theme: string; organizationName: string } {
    const s = this.get();
    return { language: s.language, theme: s.theme, organizationName: s.organizationName };
  }

  internal(key: string): string | null {
    const v = this.ctx.db.scalar('SELECT value FROM settings WHERE key = :k', { k: '_' + key });
    return v === undefined || v === null ? null : String(v);
  }

  setInternal(key: string, value: string): void {
    this.ctx.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { k: '_' + key, v: value });
  }
}
