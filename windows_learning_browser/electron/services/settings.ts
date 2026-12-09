/**
 * Application settings, stored as one JSON value per key in the settings table
 * and validated field by field on update.
 */
import * as path from 'path';
import { BrowserSettings, DEFAULT_SCORE_RULES, ScoreRules } from '../../shared/browser';
import { parseJson, UserError } from '../util/common';
import { audit, Ctx } from './context';

export function defaultSettings(documentsDir: string, downloadsDir: string): BrowserSettings {
  return {
    applicationName: 'Learning Explorer',
    theme: 'light',
    language: 'en',
    rememberLastCourse: true,
    startWithHome: true,
    autoContinue: true,
    showProgress: true,
    enableNotes: true,
    autoSaveReading: true,
    fontScale: 100,
    coursesDir: path.join(documentsDir, 'Learning Explorer', 'Courses'),
    watchFolders: downloadsDir ? [downloadsDir] : [],
    faceLoginEnabled: true,
    faceThreshold: 0.5,
    practiceRevealAnswers: true,
    scoreRules: Object.assign({}, DEFAULT_SCORE_RULES),
    pythonPath: '',
    javaHome: '',
    codeTimeoutSeconds: 10
  };
}

const BOOL_KEYS: Array<keyof BrowserSettings> = [
  'rememberLastCourse',
  'startWithHome',
  'autoContinue',
  'showProgress',
  'enableNotes',
  'autoSaveReading',
  'faceLoginEnabled',
  'practiceRevealAnswers'
];

const RULE_LIMITS: Record<keyof ScoreRules, [number, number] | 'bool'> = {
  minScore: [0, 100000],
  maxScore: [1, 100000],
  sectionCompleted: [-1000, 1000],
  practiceCorrect: [-1000, 1000],
  practiceWrong: [-1000, 1000],
  examPassed: [-1000, 1000],
  examFailed: [-1000, 1000],
  examPerfect: [-1000, 1000],
  examPercentFactor: [0, 100],
  firstAttemptOnly: 'bool'
};

export function validateRules(value: unknown, base: ScoreRules): ScoreRules {
  if (!value || typeof value !== 'object') throw new UserError('Invalid score rules.');
  const v = value as Record<string, unknown>;
  const out = Object.assign({}, base) as unknown as Record<string, number | boolean>;
  (Object.keys(RULE_LIMITS) as Array<keyof ScoreRules>).forEach((k) => {
    if (v[k] === undefined) return;
    const lim = RULE_LIMITS[k];
    if (lim === 'bool') {
      if (typeof v[k] !== 'boolean') throw new UserError('Invalid score rule ' + k + '.');
      out[k] = v[k] as boolean;
    } else {
      const n = v[k];
      if (typeof n !== 'number' || !isFinite(n) || n < lim[0] || n > lim[1]) throw new UserError('Score rule "' + k + '" must be between ' + lim[0] + ' and ' + lim[1] + '.');
      out[k] = k === 'examPercentFactor' ? Math.round(n * 100) / 100 : Math.round(n);
    }
  });
  const rules = out as unknown as ScoreRules;
  if (rules.minScore >= rules.maxScore) throw new UserError('The minimum score must be lower than the maximum score.');
  if (rules.minScore > 500 || rules.maxScore < 500) throw new UserError('The score range must include the initial score of 500 points.');
  return rules;
}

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
    s.scoreRules = Object.assign({}, DEFAULT_SCORE_RULES, s.scoreRules);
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
          next.scoreRules = validateRules(v, current.scoreRules);
          break;
        case 'pythonPath':
        case 'javaHome':
          if (typeof v !== 'string' || v.length > 500) throw new UserError('Invalid path.');
          next[key] = v.trim();
          break;
        case 'codeTimeoutSeconds':
          if (typeof v !== 'number' || v < 1 || v > 60) throw new UserError('Code time limit must be 1-60 seconds.');
          next.codeTimeoutSeconds = Math.round(v);
          break;
        default:
          throw new UserError('Unknown setting: ' + key);
      }
    });
    this.ctx.db.tx(() => {
      Object.keys(p).forEach((key) => {
        this.ctx.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { k: key, v: JSON.stringify((next as unknown as Record<string, unknown>)[key]) });
      });
    });
    if (p.scoreRules !== undefined) audit(this.ctx, 'update', 'score_rules', null, JSON.stringify(next.scoreRules));
    else audit(this.ctx, 'update', 'settings', null, Object.keys(p).join(', '));
    this.cache = next;
    return next;
  }
}
