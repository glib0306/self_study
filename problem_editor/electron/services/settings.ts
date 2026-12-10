import { AppSettings, DEFAULT_SETTINGS } from '../../shared/domain';
import { optionalText, requireBool, requireNumber, requireOneOf, requireObject, requireText, UserError } from '../util/common';
import { audit, Ctx } from './context';

type Validator = (value: unknown) => unknown;

const VALIDATORS: { [K in keyof AppSettings]: Validator } = {
  systemName: (v) => requireText(v, 'System name', 1, 100),
  organization: (v) => optionalText(v, 'Organization', 100),
  autoSaveEnabled: (v) => requireBool(v, 'auto save'),
  autoSaveMinutes: (v) => requireNumber(v, 'Auto save interval', 1, 60),
  restoreLastSession: (v) => requireBool(v, 'restore last session'),
  verifyAfterBuild: (v) => requireBool(v, 'verify after build'),
  compression: (v) => requireOneOf(v, ['none', 'normal', 'maximum'], 'compression'),
  defaultAuthMode: (v) => requireOneOf(v, ['qr_offline', 'license_server'], 'authorization mode'),
  licensePrefix: (v) => {
    const p = requireText(v, 'License prefix', 1, 6);
    if (!/^[A-Z0-9]+$/.test(p)) throw new UserError('License prefix may contain only A-Z and 0-9.');
    return p;
  },
  defaultValidityDays: (v) => requireNumber(v, 'Validity period', 0, 36500),
  qrErrorCorrection: (v) => requireOneOf(v, ['L', 'M', 'Q', 'H'], 'QR error correction'),
  showWelcome: (v) => requireBool(v, 'welcome screen'),
  theme: (v) => requireOneOf(v, ['light', 'dark'], 'theme'),
  uiScale: (v) => requireNumber(v, 'UI scale', 75, 150),
  contentLanguage: (v) => requireOneOf(v, ['en', 'zh'], 'content language'),
  uiLanguage: (v) => requireOneOf(v, ['en', 'zh-CN'], 'interface language'),
  storageQuotaGb: (v) => requireNumber(v, 'Storage quota', 1, 10000),
  pythonPath: (v) => optionalText(v, 'Python path', 260),
  javaHome: (v) => optionalText(v, 'Java home', 260),
  codeTimeoutSeconds: (v) => requireNumber(v, 'Code timeout', 1, 120)
};

export class SettingsService {
  constructor(private ctx: Ctx) {}

  get(): AppSettings {
    const rows = this.ctx.db.all<{ key: string; value: string }>('SELECT key, value FROM settings');
    const result: Record<string, unknown> = Object.assign({}, DEFAULT_SETTINGS) as unknown as Record<string, unknown>;
    rows.forEach((r) => {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, r.key)) {
        try {
          result[r.key] = JSON.parse(r.value);
        } catch (e) {
          /* keep default */
        }
      }
    });
    return result as unknown as AppSettings;
  }

  update(patch: unknown): AppSettings {
    const input = requireObject(patch, 'settings');
    const keys = Object.keys(input) as Array<keyof AppSettings>;
    this.ctx.db.tx(() => {
      keys.forEach((key) => {
        const validate = VALIDATORS[key];
        if (!validate) throw new UserError('Unknown setting: ' + String(key));
        const value = validate(input[key]);
        this.ctx.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { k: key, v: JSON.stringify(value) });
      });
    });
    audit(this.ctx, 'update', 'settings', null, keys.join(', '));
    return this.get();
  }
}
