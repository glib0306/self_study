/**
 * Application settings, stored as one JSON value per key in the settings table
 * and validated field by field on update.
 */
import * as path from 'path';
import { BrowserSettings, DEFAULT_SCORE_RULES } from '../../shared/browser';
import { parseJson, UserError } from '../util/common';
import { audit, Ctx } from './context';

export function defaultSettings(documentsDir: string, downloadsDir: string): BrowserSettings {
  return {
    applicationName: 'Learning Explorer',
    theme: 'light',
    language: 'en',
    rememberLastCourse: true,
    startWithHome: true,
    fontScale: 100,
    coursesDir: path.join(documentsDir, 'Learning Explorer', 'Courses'),
    watchFolders: downloadsDir ? [downloadsDir] : [],
    faceLoginEnabled: true,
    faceThreshold: 0.5,
    practiceRevealAnswers: true,
    scoreRules: Object.assign({}, DEFAULT_SCORE_RULES)
  };
}

const BOOL_KEYS: Array<keyof BrowserSettings> = ['rememberLastCourse', 'startWithHome', 'faceLoginEnabled', 'practiceRevealAnswers'];

export class SettingsService {
  private cache: BrowserSettings | null = null;

  constructor(private ctx: Ctx, private documentsDir: string, private downloadsDir: string) {}

  get(): BrowserSettings {
    if (this.cache) return this.cache;
    const base = defaultSettings(this.documentsDir, this.downloadsDir);
    const rows = this.ctx.db.all<{ key: string; value: string }>('SELECT key, value FROM settings');
    const stored: Record<string, unknown> = {};
    rows.forEach((r) => (stored[r.key] = parseJson(r.value, undefined)));
    const merged = Object.assign({}, base) as unknown as Record<string, unknown>;
    Object.keys(base).forEach((k) => {
      if (stored[k] !== undefined && typeof stored[k] === typeof (base as unknown as Record<string, unknown>)[k]) merged[k] = stored[k];
    });
    const s = merged as unknown as BrowserSettings;
    // The score rules are fixed; a value stored by an older version is ignored.
    s.scoreRules = Object.assign({}, DEFAULT_SCORE_RULES);
    this.cache = s;
    return s;
  }

  /** Internal values (not user settings), e.g. clock-rollback watermark. */
  getInternal(key: string): string | null {
    const v = this.ctx.db.scalar('SELECT value FROM settings WHERE key = :k', { k: '_' + key });
    return v == null ? null : String(v);
  }

  setInternal(key: string, value: string): void {
    this.ctx.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { k: '_' + key, v: value });
  }

  update(patch: Record<string, unknown>): BrowserSettings {
    const current = this.get();
    const next = Object.assign({}, current);
    const p = patch || {};
    Object.keys(p).forEach((key) => {
      const v = p[key];
      if (BOOL_KEYS.indexOf(key as keyof BrowserSettings) >= 0) {
        if (typeof v !== 'boolean') throw new UserError('Invalid value for ' + key + '.');
        (next as unknown as Record<string, unknown>)[key] = v;
        return;
      }
      switch (key) {
        case 'applicationName':
          if (typeof v !== 'string' || !v.trim() || v.length > 60) throw new UserError('Application name must be 1-60 characters.');
          next.applicationName = v.trim();
          break;
        case 'theme':
          if (v !== 'light' && v !== 'dark' && v !== 'auto') throw new UserError('Invalid theme.');
          next.theme = v;
          break;
        case 'language':
          if (v !== 'en' && v !== 'zh-CN') throw new UserError('Invalid language.');
          next.language = v;
          break;
        case 'fontScale':
          if (typeof v !== 'number' || v < 70 || v > 200) throw new UserError('Font size must be between 70% and 200%.');
          next.fontScale = Math.round(v);
          break;
        case 'coursesDir':
          if (typeof v !== 'string' || !path.isAbsolute(v)) throw new UserError('The course folder must be an absolute path.');
          next.coursesDir = path.normalize(v);
          break;
        case 'watchFolders':
          if (!Array.isArray(v) || v.length > 20 || v.some((f) => typeof f !== 'string' || !path.isAbsolute(f))) throw new UserError('Invalid folder list.');
          next.watchFolders = (v as string[]).map((f) => path.normalize(f)).filter((f, i, all) => all.indexOf(f) === i);
          break;
        case 'faceThreshold':
          if (typeof v !== 'number' || v < 0.3 || v > 0.6) throw new UserError('Face match threshold must be between 0.30 and 0.60.');
          next.faceThreshold = Math.round(v * 100) / 100;
          break;
        case 'scoreRules':
          throw new UserError('The learning score rules are fixed and cannot be changed.');
        default:
          throw new UserError('Unknown setting: ' + key);
      }
    });
    this.ctx.db.tx(() => {
      Object.keys(p).forEach((key) => {
        this.ctx.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { k: key, v: JSON.stringify((next as unknown as Record<string, unknown>)[key]) });
      });
    });
    audit(this.ctx, 'update', 'settings', null, Object.keys(p).join(', '));
    this.cache = next;
    return next;
  }
}
