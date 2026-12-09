/**
 * User-interface languages: English (source strings) and Simplified Chinese.
 * Strings are looked up by their English text; untranslated text falls back to
 * English. Course content is shown in the language it was written in.
 */
import { UiLanguage } from '../../shared/browser';
import { ZH_CN } from './zh-CN';

export function translate(language: UiLanguage, text: string, params?: Record<string, string | number>): string {
  let out = language === 'zh-CN' && ZH_CN[text] ? ZH_CN[text] : text;
  if (params) Object.keys(params).forEach((k) => (out = out.split('{' + k + '}').join(String(params[k]))));
  return out;
}
