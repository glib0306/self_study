/**
 * TipTap extensions for the section document editor: KaTeX formulas, styled
 * runnable code blocks, library images and font size.
 */
import React, { useState } from 'react';
import { Extension, mergeAttributes, Node } from '@tiptap/core';
import Blockquote from '@tiptap/extension-blockquote';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Image from '@tiptap/extension-image';
import { NodeViewContent, NodeViewProps, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react';
import katex from 'katex';
import { common, createLowlight } from 'lowlight';
import { Play } from 'lucide-react';
import { assetUrl, CODE_LANGUAGE_LABELS, CodeLanguage } from '../../../shared/domain';
import { canRun, runCode, RunOutcome } from '../../lib/runCode';
import { errorMessage } from '../../lib/format';

export const lowlight = createLowlight(common);

export const MATH_EDIT_EVENT = 'pe-edit-math';

export interface MathEditDetail {
  pos: number;
  latex: string;
  block: boolean;
}

export function renderLatex(latex: string, el: HTMLElement, displayMode: boolean): void {
  try {
    katex.render(latex || '\\square', el, { throwOnError: true, displayMode });
  } catch (e) {
    el.innerHTML = '';
    const span = document.createElement('span');
    span.className = 'math-error';
    span.textContent = latex || 'empty formula';
    el.appendChild(span);
  }
}

function mathNode(name: 'mathInline' | 'mathBlock', block: boolean) {
  return Node.create({
    name,
    group: block ? 'block' : 'inline',
    inline: !block,
    atom: true,
    selectable: true,
    addAttributes() {
      return { latex: { default: '' } };
    },
    parseHTML() {
      return [{ tag: (block ? 'div' : 'span') + '[data-math]', getAttrs: (el) => ({ latex: (el as HTMLElement).getAttribute('data-latex') || '' }) }];
    },
    renderHTML({ HTMLAttributes }) {
      return [block ? 'div' : 'span', { 'data-math': '', 'data-latex': HTMLAttributes.latex }];
    },
    addNodeView() {
      return ({ node, getPos, editor }) => {
        const dom = document.createElement(block ? 'div' : 'span');
        dom.className = block ? 'math-block' : 'math-inline';
        dom.title = 'Double-click to edit formula';
        renderLatex(node.attrs.latex, dom, block);
        dom.addEventListener('dblclick', () => {
          if (!editor.isEditable || typeof getPos !== 'function') return;
          const detail: MathEditDetail = { pos: getPos(), latex: node.attrs.latex, block };
          editor.view.dom.dispatchEvent(new CustomEvent(MATH_EDIT_EVENT, { detail, bubbles: true }));
        });
        return {
          dom,
          update: (updated) => {
            if (updated.type.name !== name) return false;
            renderLatex(updated.attrs.latex, dom, block);
            return true;
          }
        };
      };
    }
  });
}

export const MathInline = mathNode('mathInline', false);
export const MathBlock = mathNode('mathBlock', true);

/** Image stored in the media library, referenced by assetId (never by file path). */
export const AssetImage = Image.extend({
  addAttributes() {
    return {
      src: { default: null, renderHTML: () => ({}) },
      alt: { default: null },
      title: { default: null },
      width: { default: null, renderHTML: (a: { width?: number | null }) => (a.width ? { style: 'width:' + a.width + 'px' } : {}) },
      assetId: {
        default: null,
        parseHTML: (el: HTMLElement) => el.getAttribute('data-asset-id'),
        renderHTML: (a: { assetId?: string | null }) => (a.assetId ? { 'data-asset-id': a.assetId, src: assetUrl(a.assetId) } : {})
      }
    };
  },
  renderHTML({ HTMLAttributes }) {
    return ['img', mergeAttributes(HTMLAttributes, { draggable: 'true' })];
  }
});

export const FontSize = Extension.create({
  name: 'fontSize',
  addGlobalAttributes() {
    return [
      {
        types: ['textStyle'],
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (el: HTMLElement) => el.style.fontSize || null,
            renderHTML: (a: { fontSize?: string | null }) => (a.fontSize ? { style: 'font-size:' + a.fontSize } : {})
          }
        }
      }
    ];
  }
});

const LANGS: CodeLanguage[] = ['java', 'python', 'javascript', 'cpp', 'c', 'html', 'css', 'sql', 'text'];

function CodeBlockView(props: NodeViewProps) {
  const language = (props.node.attrs.language as CodeLanguage) || 'text';
  const [output, setOutput] = useState<RunOutcome | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setRunning(true);
    setError('');
    try {
      setOutput(await runCode(language, props.node.textContent));
    } catch (e) {
      setError(errorMessage(e));
      setOutput(null);
    } finally {
      setRunning(false);
    }
  };
  return (
    <NodeViewWrapper className="code-node">
      <div className="code-node-head" contentEditable={false}>
        <select
          value={language}
          disabled={!props.editor.isEditable}
          onChange={(e) => props.updateAttributes({ language: e.target.value })}
        >
          {LANGS.map((l) => (
            <option key={l} value={l}>
              {CODE_LANGUAGE_LABELS[l]}
            </option>
          ))}
        </select>
        <span style={{ flex: 1 }} />
        {canRun(language) && (
          <button className="run-btn" onClick={run} disabled={running}>
            <Play size={13} /> {running ? 'Running...' : 'Run'}
          </button>
        )}
      </div>
      <pre>
        <NodeViewContent as="code" />
      </pre>
      {(output || error) && (
        <div className="code-output" contentEditable={false}>
          {error && <div className="err">{error}</div>}
          {output && output.html !== undefined ? (
            <iframe title="HTML preview" sandbox="allow-scripts" srcDoc={output.html} style={{ width: '100%', height: 200, border: 'none', background: '#fff', borderRadius: 6 }} />
          ) : output ? (
            <>
              {output.stdout}
              {output.stderr && <div className="err">{output.stderr}</div>}
              <div style={{ opacity: 0.6, marginTop: 4 }}>
                {output.timedOut ? 'Timed out' : 'Exit code ' + output.exitCode} · {output.durationMs} ms
                {output.truncated ? ' · output truncated' : ''}
              </div>
            </>
          ) : null}
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const RunnableCodeBlock = CodeBlockLowlight.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView);
  }
}).configure({ lowlight, defaultLanguage: 'text' });

/* ---------------- quote boxes: colour and shape ---------------- */

/**
 * Colours and shapes of quote boxes. The Learning Explorers draw the same
 * names (windows_learning_browser DocView.tsx, Android core/DocHtml.java);
 * unknown values fall back to blue / bar.
 */
export const BOX_TONES: Array<{ id: string; label: string; color: string }> = [
  { id: 'blue', label: 'Blue (note)', color: '#3b82f6' },
  { id: 'green', label: 'Green (tip)', color: '#16a34a' },
  { id: 'amber', label: 'Amber (warning)', color: '#d97706' },
  { id: 'red', label: 'Red (important)', color: '#dc2626' },
  { id: 'purple', label: 'Purple (example)', color: '#9333ea' },
  { id: 'gray', label: 'Gray (aside)', color: '#64748b' }
];
export const BOX_SHAPES: Array<{ id: string; label: string }> = [
  { id: 'bar', label: 'Side bar' },
  { id: 'box', label: 'Framed box' },
  { id: 'rounded', label: 'Rounded card' },
  { id: 'outline', label: 'Dashed outline' }
];
const TONE_IDS = BOX_TONES.map((t) => t.id);
const SHAPE_IDS = BOX_SHAPES.map((s) => s.id);

/** Quote block with a colour (tone) and a shape, kept in the document JSON as attributes. */
export const QuoteBox = Blockquote.extend({
  addAttributes() {
    return {
      tone: {
        default: null,
        parseHTML: (el: HTMLElement) => (TONE_IDS.indexOf(el.getAttribute('data-tone') || '') >= 0 ? el.getAttribute('data-tone') : null),
        renderHTML: (attrs: Record<string, unknown>) => (attrs.tone ? { 'data-tone': attrs.tone } : {})
      },
      shape: {
        default: null,
        parseHTML: (el: HTMLElement) => (SHAPE_IDS.indexOf(el.getAttribute('data-shape') || '') >= 0 ? el.getAttribute('data-shape') : null),
        renderHTML: (attrs: Record<string, unknown>) => (attrs.shape ? { 'data-shape': attrs.shape } : {})
      }
    };
  }
});
