/**
 * Interface language of the Problem Editor: English (the source texts) or
 * Simplified Chinese.
 *
 * The screens are written in English. In Chinese mode a MutationObserver
 * replaces each visible text (text nodes and the placeholder, title and
 * aria-label attributes) whose English wording is in ZH_CN, and keeps the
 * English original so that switching back restores it. Texts with {name}
 * placeholders in ZH_CN also match messages that carry values (file names,
 * counts). Course content is never touched: editors, formulas, code and
 * anything marked data-no-i18n are skipped.
 *
 * The choice is kept in the settings (uiLanguage) and mirrored in
 * localStorage, so the sign-in screen appears in the same language.
 */
import { ZH_CN } from './zh-CN';

export type UiLanguage = 'en' | 'zh-CN';

const STORAGE_KEY = 'pe.uiLanguage';
const ATTRIBUTES = ['placeholder', 'title', 'aria-label'];
/** Course content and code: never translated. */
const SKIP = '[contenteditable="true"], .ProseMirror, .katex, .katex-display, .eq-source, .cm-editor, textarea, input, script, style, code, pre, [data-no-i18n]';

let language: UiLanguage = 'en';
let observer: MutationObserver | null = null;
/** English original and the text shown for each translated text node. */
const texts = new WeakMap<Node, { en: string; shown: string }>();
/** English originals of translated attributes. */
const attrs = new WeakMap<Element, Record<string, { en: string; shown: string }>>();

let patterns: Array<{ re: RegExp; names: string[]; key: string }> | null = null;
function messagePatterns() {
  if (!patterns)
    patterns = Object.keys(ZH_CN)
      .filter((k) => /\{[a-zA-Z]+\}/.test(k))
      .map((k) => {
        const names: string[] = [];
        const src = k.split(/(\{[a-zA-Z]+\})/).map((part) => {
          const m = /^\{([a-zA-Z]+)\}$/.exec(part);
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

/** Chinese for an English text, or null when there is none. Keeps surrounding white space. */
export function lookup(text: string): string | null {
  const core = text.trim();
  if (!core || !/[A-Za-z]/.test(core)) return null;
  const exact = ZH_CN[core] || ZH_CN[core.replace(/\s+/g, ' ')];
  let out: string | null = exact || null;
  if (!out) {
    for (const p of messagePatterns()) {
      const m = p.re.exec(core);
      if (m) {
        let s = ZH_CN[p.key];
        p.names.forEach((n, i) => (s = s.split('{' + n + '}').join(m[i + 1])));
        out = s;
        break;
      }
    }
  }
  if (!out) return null;
  const lead = /^\s*/.exec(text)![0];
  const trail = /\s*$/.exec(text)![0];
  return lead + out + trail;
}

/** Translates a text for code that builds strings itself (e.g. window titles). */
export function tr(text: string, params?: Record<string, string | number>): string {
  let out = language === 'zh-CN' ? lookup(text) || text : text;
  if (params) Object.keys(params).forEach((k) => (out = out.split('{' + k + '}').join(String(params[k]))));
  return out;
}

function skipped(el: Element | null): boolean {
  return !el || !!el.closest(SKIP);
}

function translateText(node: Text) {
  if (skipped(node.parentElement)) return;
  const value = node.nodeValue || '';
  const known = texts.get(node);
  // Our own last write: nothing to do.
  if (known && value === known.shown) return;
  const zh = lookup(value);
  if (zh === null) {
    if (known) texts.delete(node);
    return;
  }
  texts.set(node, { en: value, shown: zh });
  node.nodeValue = zh;
}

function translateAttributes(el: Element) {
  if (skipped(el) && !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
  for (const name of ATTRIBUTES) {
    const value = el.getAttribute(name);
    if (!value) continue;
    const saved = attrs.get(el) || {};
    if (saved[name] && saved[name].shown === value) continue;
    const zh = lookup(value);
    if (zh === null) continue;
    saved[name] = { en: value, shown: zh };
    attrs.set(el, saved);
    el.setAttribute(name, zh);
  }
}

function translateTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) return translateText(root as Text);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  translateAttributes(el);
  if (skipped(el)) return;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => {
      if (n.nodeType !== Node.ELEMENT_NODE || !(n as Element).matches(SKIP)) return NodeFilter.FILTER_ACCEPT;
      // Fields keep what the user typed, but their placeholder and tooltip are interface text.
      if (n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement) translateAttributes(n);
      return NodeFilter.FILTER_REJECT;
    }
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) translateText(n as Text);
    else translateAttributes(n as Element);
  }
}

/** Puts every translated text and attribute back to its English original. */
function restoreAll() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = texts.get(n);
    if (t && n.nodeValue === t.shown) n.nodeValue = t.en;
    texts.delete(n);
    if (n.nodeType === Node.ELEMENT_NODE) {
      const el = n as Element;
      const a = attrs.get(el);
      if (a) Object.keys(a).forEach((name) => el.getAttribute(name) === a[name].shown && el.setAttribute(name, a[name].en));
      attrs.delete(el);
    }
  }
}

export function getUiLanguage(): UiLanguage {
  return language;
}

/** The language last chosen on this computer (used before sign-in). */
export function storedUiLanguage(): UiLanguage {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'zh-CN' ? 'zh-CN' : 'en';
  } catch (e) {
    return 'en';
  }
}

/** Switches the interface language of the whole window. */
export function setUiLanguage(next: UiLanguage) {
  if (typeof document === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch (e) {
    /* private storage unavailable: the setting still applies */
  }
  document.documentElement.lang = next === 'zh-CN' ? 'zh-CN' : 'en';
  if (next === language && (next === 'en' || observer)) return;
  language = next;
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (next === 'en') {
    restoreAll();
    return;
  }
  translateTree(document.body);
  observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') translateText(r.target as Text);
      else if (r.type === 'attributes') translateAttributes(r.target as Element);
      else r.addedNodes.forEach((n) => translateTree(n));
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
}
