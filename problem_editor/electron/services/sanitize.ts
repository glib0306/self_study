/**
 * Input validation for content coming from the renderer before it is stored or
 * packaged. Rich documents are reduced to an allow-list of node and mark types
 * so a package can never carry script-capable content to the Learning Browsers.
 */
import {
  AssetKind,
  ChoiceOption,
  CODE_LANGUAGES,
  CodeLanguage,
  MaterialBody,
  MaterialKind,
  QuestionSpec,
  QuestionType,
  RichDoc,
  RichNode,
  ZipValidation
} from '../../shared/domain';
import { LIMITS } from '../../shared/validation';
import { UserError } from '../util/common';

const NODE_TYPES = new Set([
  'doc', 'paragraph', 'text', 'heading', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'hardBreak',
  'horizontalRule', 'codeBlock', 'image', 'table', 'tableRow', 'tableCell', 'tableHeader', 'mathInline', 'mathBlock'
]);
const MARK_TYPES = new Set(['bold', 'italic', 'underline', 'strike', 'code', 'link', 'textStyle', 'highlight', 'subscript', 'superscript']);
const ATTRS: Record<string, string[]> = {
  paragraph: ['textAlign'],
  heading: ['level', 'textAlign'],
  orderedList: ['start'],
  blockquote: ['tone', 'shape'],
  codeBlock: ['language'],
  image: ['assetId', 'alt', 'title', 'width'],
  tableCell: ['colspan', 'rowspan', 'colwidth', 'backgroundColor'],
  tableHeader: ['colspan', 'rowspan', 'colwidth', 'backgroundColor'],
  mathInline: ['latex'],
  mathBlock: ['latex'],
  link: ['href', 'target'],
  textStyle: ['color', 'fontFamily', 'fontSize'],
  highlight: ['color']
};
const BOX_TONES = ['blue', 'green', 'amber', 'red', 'purple', 'gray'];
const BOX_SHAPES = ['bar', 'box', 'rounded', 'outline'];
const SAFE_CSS_VALUE = /^[#(),.%\w\s'"-]{0,80}$/;
const ASSET_ID = /^[A-Za-z0-9_-]{1,64}$/;

function cleanAttrs(type: string, attrs: unknown): Record<string, unknown> | undefined {
  const allowed = ATTRS[type];
  if (!allowed || attrs == null || typeof attrs !== 'object') return undefined;
  const out: Record<string, unknown> = {};
  const source = attrs as Record<string, unknown>;
  allowed.forEach((key) => {
    const v = source[key];
    if (v == null) return;
    if (key === 'href') {
      if (typeof v === 'string' && /^(https?:|mailto:)/i.test(v) && v.length < 2000) out[key] = v;
    } else if (key === 'assetId') {
      if (typeof v === 'string' && ASSET_ID.test(v)) out[key] = v;
    } else if (key === 'latex') {
      if (typeof v === 'string' && v.length <= 5000) out[key] = v;
    } else if (key === 'colwidth') {
      if (Array.isArray(v)) out[key] = v.filter((n) => typeof n === 'number').slice(0, 50);
    } else if (typeof v === 'number' && isFinite(v)) {
      out[key] = v;
    } else if (typeof v === 'string' && v.length <= 200 && (key === 'alt' || key === 'title' || key === 'language' || SAFE_CSS_VALUE.test(v))) {
      out[key] = v;
    }
  });
  // Quote box colour and shape: only the names the Learning Explorers know.
  if (type === 'blockquote') {
    if (BOX_TONES.indexOf(String(out.tone)) < 0) delete out.tone;
    if (BOX_SHAPES.indexOf(String(out.shape)) < 0) delete out.shape;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function cleanNode(raw: unknown, depth: number): RichNode | null {
  if (depth > 60 || raw == null || typeof raw !== 'object') return null;
  const node = raw as Record<string, unknown>;
  const type = node.type;
  if (typeof type !== 'string' || !NODE_TYPES.has(type)) return null;
  const out: RichNode = { type };
  const attrs = cleanAttrs(type, node.attrs);
  if (attrs) out.attrs = attrs;
  if (type === 'text') {
    if (typeof node.text !== 'string' || node.text.length === 0) return null;
    out.text = node.text;
    if (Array.isArray(node.marks)) {
      const marks = node.marks
        .filter((m) => m && typeof m === 'object' && MARK_TYPES.has(String((m as Record<string, unknown>).type)))
        .map((m) => {
          const mark = m as Record<string, unknown>;
          const markAttrs = cleanAttrs(String(mark.type), mark.attrs);
          return markAttrs ? { type: String(mark.type), attrs: markAttrs } : { type: String(mark.type) };
        })
        .filter((m) => m.type !== 'link' || (m.attrs && m.attrs.href));
      if (marks.length > 0) out.marks = marks;
    }
  }
  if (Array.isArray(node.content)) {
    const children = node.content.map((c) => cleanNode(c, depth + 1)).filter((c): c is RichNode => c !== null);
    if (children.length > 0) out.content = children;
  }
  return out;
}

export function sanitizeDoc(raw: unknown): RichDoc {
  const json = JSON.stringify(raw === undefined ? null : raw);
  if (json && Buffer.byteLength(json, 'utf8') > LIMITS.docMaxBytes) throw new UserError('The document is too large.');
  const cleaned = cleanNode(raw, 0);
  if (!cleaned || cleaned.type !== 'doc') return { type: 'doc', content: [{ type: 'paragraph' }] };
  if (!cleaned.content) cleaned.content = [{ type: 'paragraph' }];
  return cleaned as RichDoc;
}

/* ---------------- primitives ---------------- */

function obj(v: unknown, field: string): Record<string, unknown> {
  if (v == null || typeof v !== 'object' || Array.isArray(v)) throw new UserError('Invalid ' + field + '.');
  return v as Record<string, unknown>;
}
function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}
function bool(v: unknown): boolean {
  return v === true;
}
function num(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}
function id(v: unknown): string | null {
  return typeof v === 'string' && ASSET_ID.test(v) ? v : null;
}
function idList(v: unknown, max: number): string[] {
  return Array.isArray(v) ? v.map(id).filter((x): x is string => x !== null).slice(0, max) : [];
}
function strList(v: unknown, maxItems: number, maxLen: number): string[] {
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => (x as string).slice(0, maxLen)).slice(0, maxItems) : [];
}
function options(v: unknown): ChoiceOption[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, LIMITS.maxOptions).map((o) => {
    const opt = obj(o, 'option');
    const optionId = id(opt.id);
    if (!optionId) throw new UserError('Invalid option.');
    return { id: optionId, text: str(opt.text, LIMITS.optionTextMax), imageAssetId: id(opt.imageAssetId) };
  });
}

export function sanitizeTags(v: unknown): string[] {
  return strList(v, 30, 40)
    .map((t) => t.trim())
    .filter((t, i, all) => t !== '' && all.indexOf(t) === i);
}

export function sanitizeSpec(type: QuestionType, raw: unknown): QuestionSpec {
  const s = obj(raw, 'question configuration');
  if (s.type !== type) throw new UserError('Question configuration does not match its type.');
  switch (type) {
    case 'single_choice':
      return { type, options: options(s.options), correctOptionId: id(s.correctOptionId), shuffle: bool(s.shuffle) };
    case 'multiple_choice':
      return { type, options: options(s.options), correctOptionIds: idList(s.correctOptionIds, LIMITS.maxOptions), shuffle: bool(s.shuffle) };
    case 'fill_blank':
      return {
        type,
        template: str(s.template, 5000),
        blanks: (Array.isArray(s.blanks) ? s.blanks : []).slice(0, LIMITS.maxBlanks).map((b) => {
          const blank = obj(b, 'blank');
          const blankId = id(blank.id);
          if (!blankId) throw new UserError('Invalid blank.');
          return { id: blankId, acceptedAnswers: strList(blank.acceptedAnswers, 20, 500), caseSensitive: bool(blank.caseSensitive) };
        })
      };
    case 'matching':
      return {
        type,
        pairs: (Array.isArray(s.pairs) ? s.pairs : []).slice(0, LIMITS.maxPairs).map((p) => {
          const pair = obj(p, 'pair');
          const pairId = id(pair.id);
          if (!pairId) throw new UserError('Invalid pair.');
          return { id: pairId, left: str(pair.left, LIMITS.optionTextMax), right: str(pair.right, LIMITS.optionTextMax) };
        }),
        distractors: strList(s.distractors, 20, LIMITS.optionTextMax)
      };
    case 'figure_selection':
      return {
        type,
        imageAssetId: id(s.imageAssetId),
        regions: (Array.isArray(s.regions) ? s.regions : []).slice(0, LIMITS.maxRegions).map((r) => {
          const region = obj(r, 'region');
          const regionId = id(region.id);
          if (!regionId) throw new UserError('Invalid region.');
          return {
            id: regionId,
            label: str(region.label, 100),
            x: num(region.x, 0, 1, 0),
            y: num(region.y, 0, 1, 0),
            width: num(region.width, 0, 1, 0),
            height: num(region.height, 0, 1, 0),
            correct: bool(region.correct)
          };
        })
      };
    case 'audio_listening':
      return {
        type,
        audioAssetId: id(s.audioAssetId),
        maxPlays: Math.floor(num(s.maxPlays, 0, 100, 0)),
        answerMode: s.answerMode === 'multiple_choice' || s.answerMode === 'text' ? s.answerMode : 'single_choice',
        options: options(s.options),
        correctOptionIds: idList(s.correctOptionIds, LIMITS.maxOptions),
        acceptedAnswers: strList(s.acceptedAnswers, 20, 500),
        caseSensitive: bool(s.caseSensitive)
      };
    case 'jigsaw':
      return {
        type,
        imageAssetId: id(s.imageAssetId),
        rows: Math.floor(num(s.rows, LIMITS.jigsawMin, LIMITS.jigsawMax, 3)),
        cols: Math.floor(num(s.cols, LIMITS.jigsawMin, LIMITS.jigsawMax, 3)),
        timeLimitSeconds: Math.floor(num(s.timeLimitSeconds, 0, 36000, 0))
      };
  }
}

function sanitizeValidation(v: unknown): ZipValidation | null {
  if (v == null || typeof v !== 'object') return null;
  // Validation results are produced by the main process; keep them as-is but bounded.
  const json = JSON.stringify(v);
  return json.length < 200000 ? (JSON.parse(json) as ZipValidation) : null;
}

export function sanitizeMaterialBody(kind: MaterialKind, raw: unknown): MaterialBody {
  const b = obj(raw, 'material');
  if (b.kind !== kind) throw new UserError('Material content does not match its type.');
  switch (kind) {
    case 'code': {
      const source = str(b.source, LIMITS.codeMaxBytes);
      const style = b.style && typeof b.style === 'object' ? (b.style as Record<string, unknown>) : {};
      const language: CodeLanguage = CODE_LANGUAGES.indexOf(b.language as CodeLanguage) >= 0 ? (b.language as CodeLanguage) : 'text';
      return {
        kind,
        language,
        source,
        style: { theme: style.theme === 'dark' ? 'dark' : 'light', lineNumbers: style.lineNumbers !== false, fontSize: num(style.fontSize, 10, 28, 14) },
        runnable: bool(b.runnable),
        caption: str(b.caption, 1000)
      };
    }
    case 'media':
      return { kind, assetId: id(b.assetId), caption: str(b.caption, 1000), loop: bool(b.loop), autoplay: bool(b.autoplay) };
    case 'attachment':
      return { kind, assetId: id(b.assetId), description: str(b.description, 2000), validation: sanitizeValidation(b.validation) };
  }
}

/** Collects every asset id referenced from a JSON value (docs, specs, bodies). */
export function collectAssetIds(value: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => collectAssetIds(v, into));
  else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    Object.keys(o).forEach((k) => {
      const v = o[k];
      if ((k === 'assetId' || k === 'imageAssetId' || k === 'audioAssetId' || k === 'coverAssetId') && typeof v === 'string') into.add(v);
      else collectAssetIds(v, into);
    });
  }
  return into;
}

export const MATERIAL_KIND_FOR_ASSET: Record<AssetKind, MaterialKind> = {
  image: 'media',
  audio: 'media',
  video: 'media',
  animation: 'media',
  code: 'code',
  zip: 'attachment',
  document: 'attachment',
  other: 'attachment'
};
