/**
 * User-interface languages: English (source strings) and Simplified Chinese,
 * looked up by the English text; untranslated text stays English.
 */
import { UiLanguage } from '../../shared/generator';
import { ZH_CN } from './zh-CN';

export function translate(language: UiLanguage, text: string, params?: Record<string, string | number>): string {
  let out = language === 'zh-CN' && ZH_CN[text] ? ZH_CN[text] : text;
  if (params) Object.keys(params).forEach((k) => (out = out.split('{' + k + '}').join(String(params[k]))));
  return out;
}

/** "Try again in {n} seconds." -> /^Try again in (.+?) seconds\.$/ with the placeholder names. */
let patterns: Array<{ re: RegExp; names: string[]; key: string }> | null = null;
function messagePatterns() {
  if (!patterns)
    patterns = Object.keys(ZH_CN)
      .filter((k) => /\{[a-z]+\}/.test(k))
      .map((k) => {
        const names: string[] = [];
        const src = k.split(/(\{[a-z]+\})/).map((part) => {
          const m = /^\{([a-z]+)\}$/.exec(part);
          if (m) {
            names.push(m[1]);
            return '(.+?)';
          }
          return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        });
        return { re: new RegExp('^' + src.join('') + '$'), names, key: k };
      });
  return patterns;
}

/**
 * Translates a message that may come from the main process (e.g. a sign-in
 * error): an exact entry, or an entry with {placeholders} whose values are
 * taken from the English text ("Try again in 42 seconds.").
 */
export function translateMessage(language: UiLanguage, text: string, params?: Record<string, string | number>): string {
  if (language !== 'zh-CN' || ZH_CN[text]) return translate(language, text, params);
  for (const p of messagePatterns()) {
    const m = p.re.exec(text);
    if (m) {
      const values: Record<string, string> = {};
      p.names.forEach((n, i) => (values[n] = m[i + 1]));
      return translate(language, p.key, values);
    }
  }
  return text;
}
