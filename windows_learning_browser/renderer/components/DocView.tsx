/**
 * Read-only renderer for section documents and question stems (the
 * ProseMirror/TipTap JSON written by the Problem Editor).
 *
 * Only the node types, marks and attributes the editor allows are rendered,
 * as React elements (no HTML strings from the package reach the page). Code is
 * highlighted with highlight.js and formulas typeset with KaTeX, whose output
 * is generated locally from plain text. Links open in the system browser.
 */
import React, { useMemo } from 'react';
import hljs from 'highlight.js/lib/common';
import katex from 'katex';
import { assetUrl, RichNode } from '../../shared/domain';

const SAFE_COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([\d\s.,%]+\)|[a-zA-Z]{3,20})$/;
/** Quote box colours and shapes the Problem Editor offers (styles/globals.css). */
const BOX_TONES = ['blue', 'green', 'amber', 'red', 'purple', 'gray'];
const BOX_SHAPES = ['bar', 'box', 'rounded', 'outline'];
const SAFE_FONT = /^[\w\s,'"-]{1,80}$/;
const SAFE_SIZE = /^\d{1,3}(\.\d+)?(px|pt|em|rem|%)$/;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function highlight(code: string, language: string): string {
  try {
    if (language && hljs.getLanguage(language)) return hljs.highlight(code, { language, ignoreIllegals: true }).value;
    return hljs.highlightAuto(code).value;
  } catch (e) {
    return code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}

export function CodeBlock(props: { code: string; language: string; lineNumbers?: boolean; theme?: 'light' | 'dark'; fontSize?: number; actions?: React.ReactNode; caption?: string }) {
  const html = useMemo(() => highlight(props.code, props.language === 'cpp' ? 'cpp' : props.language), [props.code, props.language]);
  const lines = props.code.split('\n').length;
  return (
    <div className={'code-node' + (props.theme === 'light' ? ' light' : '')}>
      <div className="code-node-head">
        <span className="code-lang">{props.language || 'code'}</span>
        {props.caption && <span className="muted">{props.caption}</span>}
        <span className="grow" />
        {props.actions}
      </div>
      <div className="code-body" style={{ fontSize: props.fontSize || 14 }}>
        {props.lineNumbers !== false && (
          <pre className="line-numbers" aria-hidden="true">
            {Array.from({ length: lines }, (_, i) => i + 1).join('\n')}
          </pre>
        )}
        <pre>
          <code dangerouslySetInnerHTML={{ __html: html }} />
        </pre>
      </div>
    </div>
  );
}

export function MathView(props: { latex: string; block: boolean }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(props.latex, { displayMode: props.block, throwOnError: false, trust: false, strict: 'ignore', maxSize: 50, maxExpand: 500 });
    } catch (e) {
      return '';
    }
  }, [props.latex, props.block]);
  if (!html) return <span className="math-error">{props.latex}</span>;
  return props.block ? <div className="math-block" dangerouslySetInnerHTML={{ __html: html }} /> : <span className="math-inline" dangerouslySetInnerHTML={{ __html: html }} />;
}

function textAlign(node: RichNode): React.CSSProperties | undefined {
  const a = str(node.attrs && node.attrs.textAlign);
  return ['left', 'center', 'right', 'justify'].indexOf(a) >= 0 ? { textAlign: a as React.CSSProperties['textAlign'] } : undefined;
}

function renderText(node: RichNode, key: string): React.ReactNode {
  let el: React.ReactNode = node.text || '';
  (node.marks || []).forEach((m, i) => {
    const a = m.attrs || {};
    const k = key + 'm' + i;
    switch (m.type) {
      case 'bold':
        el = <strong key={k}>{el}</strong>;
        break;
      case 'italic':
        el = <em key={k}>{el}</em>;
        break;
      case 'underline':
        el = <u key={k}>{el}</u>;
        break;
      case 'strike':
        el = <s key={k}>{el}</s>;
        break;
      case 'code':
        el = <code key={k}>{el}</code>;
        break;
      case 'subscript':
        el = <sub key={k}>{el}</sub>;
        break;
      case 'superscript':
        el = <sup key={k}>{el}</sup>;
        break;
      case 'highlight': {
        const c = str(a.color);
        el = (
          <mark key={k} style={c && SAFE_COLOR.test(c) ? { background: c } : undefined}>
            {el}
          </mark>
        );
        break;
      }
      case 'textStyle': {
        const style: React.CSSProperties = {};
        if (SAFE_COLOR.test(str(a.color))) style.color = str(a.color);
        if (SAFE_FONT.test(str(a.fontFamily))) style.fontFamily = str(a.fontFamily);
        if (SAFE_SIZE.test(str(a.fontSize))) style.fontSize = str(a.fontSize);
        el = (
          <span key={k} style={style}>
            {el}
          </span>
        );
        break;
      }
      case 'link': {
        const href = str(a.href);
        el = /^https?:\/\//i.test(href) ? (
          <a key={k} href={href} target="_blank" rel="noopener noreferrer">
            {el}
          </a>
        ) : (
          el
        );
        break;
      }
      default:
        break;
    }
  });
  return <React.Fragment key={key}>{el}</React.Fragment>;
}

function plainText(node: RichNode): string {
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  return (node.content || []).map(plainText).join('');
}

function renderNode(node: RichNode, key: string): React.ReactNode {
  const kids = () => (node.content || []).map((c, i) => renderNode(c, key + '.' + i));
  const a = node.attrs || {};
  switch (node.type) {
    case 'doc':
      return <React.Fragment key={key}>{kids()}</React.Fragment>;
    case 'paragraph':
      return (
        <p key={key} style={textAlign(node)}>
          {kids()}
        </p>
      );
    case 'text':
      return renderText(node, key);
    case 'heading': {
      const level = Math.min(4, Math.max(1, Number(a.level) || 2));
      const Tag = ('h' + level) as 'h1';
      return (
        <Tag key={key} style={textAlign(node)}>
          {kids()}
        </Tag>
      );
    }
    case 'bulletList':
      return <ul key={key}>{kids()}</ul>;
    case 'orderedList':
      return (
        <ol key={key} start={Number(a.start) > 0 ? Number(a.start) : undefined}>
          {kids()}
        </ol>
      );
    case 'listItem':
      return <li key={key}>{kids()}</li>;
    case 'blockquote':
      // Quote box colour and shape from the Problem Editor (unknown names are ignored).
      return (
        <blockquote key={key} data-tone={BOX_TONES.indexOf(str(a.tone)) >= 0 ? str(a.tone) : undefined} data-shape={BOX_SHAPES.indexOf(str(a.shape)) >= 0 ? str(a.shape) : undefined}>
          {kids()}
        </blockquote>
      );
    case 'hardBreak':
      return <br key={key} />;
    case 'horizontalRule':
      return <hr key={key} />;
    case 'codeBlock':
      return <CodeBlock key={key} code={plainText(node)} language={str(a.language)} />;
    case 'image': {
      const id = str(a.assetId);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
      const w = Number(a.width);
      return (
        <figure key={key} className="doc-figure">
          <img src={assetUrl(id)} alt={str(a.alt)} title={str(a.title) || undefined} style={w > 0 ? { width: Math.min(w, 2000) } : undefined} draggable={false} />
          {str(a.title) && <figcaption>{str(a.title)}</figcaption>}
        </figure>
      );
    }
    case 'table':
      return (
        <div key={key} className="doc-table-wrap">
          <table>
            <tbody>{kids()}</tbody>
          </table>
        </div>
      );
    case 'tableRow':
      return <tr key={key}>{kids()}</tr>;
    case 'tableCell':
    case 'tableHeader': {
      const Tag = node.type === 'tableHeader' ? 'th' : 'td';
      const bg = str(a.backgroundColor);
      return (
        <Tag key={key} colSpan={Number(a.colspan) > 1 ? Number(a.colspan) : undefined} rowSpan={Number(a.rowspan) > 1 ? Number(a.rowspan) : undefined} style={bg && SAFE_COLOR.test(bg) ? { background: bg } : undefined}>
          {kids()}
        </Tag>
      );
    }
    case 'mathInline':
      return <MathView key={key} latex={str(a.latex)} block={false} />;
    case 'mathBlock':
      return <MathView key={key} latex={str(a.latex)} block={true} />;
    default:
      return null;
  }
}

export function docHasContent(doc: RichNode | null | undefined): boolean {
  if (!doc) return false;
  const json = JSON.stringify(doc);
  return json.indexOf('"text"') >= 0 || json.indexOf('"image"') >= 0 || json.indexOf('"math') >= 0;
}

export function DocView(props: { doc: RichNode; fontScale?: number; className?: string }) {
  return (
    <div className={'doc-view ' + (props.className || '')} style={props.fontScale ? { fontSize: (15.5 * props.fontScale) / 100 } : undefined}>
      {renderNode(props.doc, 'n')}
    </div>
  );
}
