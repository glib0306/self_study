/**
 * Word-processing editor (SRS 3.3, 3.4): text formatting, fonts, alignment,
 * lists, tables, images, formulas and styled runnable code.
 */
import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Editor, EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import TextAlign from '@tiptap/extension-text-align';
import TextStyle from '@tiptap/extension-text-style';
import FontFamily from '@tiptap/extension-font-family';
import Color from '@tiptap/extension-color';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Code2,
  Columns,
  Eraser,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Merge,
  Minus,
  Square as SquareIcon,
  PanelTop,
  Quote,
  Split,
  Redo2,
  Rows,
  Sigma,
  Strikethrough,
  Subscript as SubIcon,
  Superscript as SupIcon,
  Table as TableIcon,
  Trash2,
  Underline as UnderlineIcon,
  Undo2
} from 'lucide-react';
import { RichDoc } from '../../../shared/domain';
import { useApp } from '../../lib/app';
import { AssetPicker } from '../AssetPicker';
import { AssetImage, BOX_SHAPES, BOX_TONES, FontSize, MATH_EDIT_EVENT, MathBlock, MathEditDetail, MathInline, QuoteBox, RunnableCodeBlock } from './extensions';
import { FormulaDialog } from './FormulaDialog';

export const FONTS = ['Segoe UI', 'Arial', 'Times New Roman', 'Georgia', 'Verdana', 'Tahoma', 'Courier New', 'Consolas', 'Microsoft YaHei', 'SimSun'];
export const SIZES = ['10px', '12px', '14px', '16px', '18px', '20px', '24px', '28px', '32px', '40px'];

export interface RichEditorHandle {
  editor: Editor | null;
  insertFormula: (latex: string, block: boolean) => void;
  insertTable: (rows: number, cols: number, header: boolean) => void;
  insertCode: (language: string, source: string) => void;
  insertImage: (assetId: string, alt: string) => void;
}

interface Props {
  value: RichDoc;
  onChange: (doc: RichDoc) => void;
  placeholder?: string;
  compact?: boolean;
  editable?: boolean;
  /** Key that forces re-initialising content (e.g. section id). */
  docKey: string;
  minHeight?: number;
}

export const RichEditor = React.forwardRef<RichEditorHandle, Props>(function RichEditor(props, ref) {
  const app = useApp();
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;
  const [picker, setPicker] = useState(false);
  const [boxMenu, setBoxMenu] = useState(false);
  const [math, setMath] = useState<MathEditDetail | { pos: -1; latex: string; block: boolean } | null>(null);
  const [, force] = useState(0);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ codeBlock: false, blockquote: false }),
      QuoteBox,
      Underline,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      TextStyle,
      FontFamily,
      FontSize,
      Color,
      Highlight.configure({ multicolor: true }),
      Subscript,
      Superscript,
      Link.configure({ openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'] }),
      Placeholder.configure({ placeholder: props.placeholder || 'Start writing...' }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      AssetImage,
      MathInline,
      MathBlock,
      RunnableCodeBlock
    ],
    content: props.value,
    editable: props.editable !== false,
    onUpdate: ({ editor: e }) => onChange.current(e.getJSON() as RichDoc),
    onSelectionUpdate: () => force((n) => n + 1)
  });

  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.commands.setContent(props.value, false);
    // Only when switching documents; typing must not reset the content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.docKey, editor]);

  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const handler = (e: Event) => setMath((e as CustomEvent<MathEditDetail>).detail);
    dom.addEventListener(MATH_EDIT_EVENT, handler);
    return () => dom.removeEventListener(MATH_EDIT_EVENT, handler);
  }, [editor]);

  useEffect(() => {
    if (!boxMenu) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.tb-box-wrap')) setBoxMenu(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [boxMenu]);

  const insertFormula = (latex: string, block: boolean) => {
    if (!editor) return;
    editor.chain().focus().insertContent({ type: block ? 'mathBlock' : 'mathInline', attrs: { latex } }).run();
  };

  useImperativeHandle(ref, () => ({
    editor,
    insertFormula,
    insertTable: (rows, cols, header) => editor && editor.chain().focus().insertTable({ rows, cols, withHeaderRow: header }).run(),
    insertCode: (language, source) =>
      editor && editor.chain().focus().insertContent({ type: 'codeBlock', attrs: { language }, content: source ? [{ type: 'text', text: source }] : [] }).run(),
    insertImage: (assetId, alt) => editor && editor.chain().focus().insertContent({ type: 'image', attrs: { assetId, alt } }).run()
  }));

  if (!editor) return null;
  const btn = (active: boolean, title: string, onClick: () => void, icon: React.ReactNode, disabled = false) => (
    <button className={'tb-btn' + (active ? ' active' : '')} title={title} onMouseDown={(e) => e.preventDefault()} onClick={onClick} disabled={disabled}>
      {icon}
    </button>
  );
  const blockType = editor.isActive('heading', { level: 1 })
    ? 'h1'
    : editor.isActive('heading', { level: 2 })
    ? 'h2'
    : editor.isActive('heading', { level: 3 })
    ? 'h3'
    : editor.isActive('blockquote')
    ? 'quote'
    : 'p';
  const textStyle = editor.getAttributes('textStyle') as { fontFamily?: string; fontSize?: string; color?: string };
  const inTable = editor.isActive('table');
  const inBox = editor.isActive('blockquote');
  const box = editor.getAttributes('blockquote') as { tone?: string | null; shape?: string | null };
  /** Styles the box around the cursor; outside a box, first puts the current paragraph, list or formula into one. */
  const styleBox = (attrs: { tone?: string; shape?: string }) => {
    const chain = editor.chain().focus();
    if (!inBox) chain.wrapIn('blockquote');
    chain.updateAttributes('blockquote', attrs).run();
  };
  const editable = props.editable !== false;

  const setLink = async () => {
    const current = editor.getAttributes('link').href as string | undefined;
    const href = await app.prompt({ title: 'Link', label: 'Web address (https://...)', initial: current || 'https://' });
    if (href === null) return;
    if (!/^(https?:|mailto:)/i.test(href)) {
      app.notify('Only http, https and mailto links are allowed.', 'error');
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
  };

  return (
    <div className="editor-frame" style={{ minHeight: props.minHeight }}>
      {editable && (
        <div className="editor-toolbar">
          {btn(false, 'Undo (Ctrl+Z)', () => editor.chain().focus().undo().run(), <Undo2 size={17} />, !editor.can().undo())}
          {btn(false, 'Redo (Ctrl+Y)', () => editor.chain().focus().redo().run(), <Redo2 size={17} />, !editor.can().redo())}
          <span className="sep" />
          <select
            className="tb-select"
            value={blockType}
            title="Paragraph style"
            onChange={(e) => {
              const v = e.target.value;
              const chain = editor.chain().focus();
              if (v === 'p') chain.setParagraph().run();
              else if (v === 'quote') chain.toggleBlockquote().run();
              else chain.toggleHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 }).run();
            }}
          >
            <option value="p">Paragraph</option>
            <option value="h1">Heading 1</option>
            <option value="h2">Heading 2</option>
            <option value="h3">Heading 3</option>
            <option value="quote">Quote</option>
          </select>
          {!props.compact && (
            <>
              <select
                className="tb-select"
                title="Font"
                value={textStyle.fontFamily || ''}
                onChange={(e) => (e.target.value ? editor.chain().focus().setFontFamily(e.target.value).run() : editor.chain().focus().unsetFontFamily().run())}
              >
                <option value="">Segoe UI</option>
                {FONTS.slice(1).map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
              <select
                className="tb-select"
                title="Font size"
                value={textStyle.fontSize || ''}
                onChange={(e) => editor.chain().focus().setMark('textStyle', { fontSize: e.target.value || null }).removeEmptyTextStyle().run()}
              >
                <option value="">Size</option>
                {SIZES.map((s) => (
                  <option key={s} value={s}>
                    {parseInt(s, 10)}
                  </option>
                ))}
              </select>
            </>
          )}
          <span className="sep" />
          {btn(editor.isActive('bold'), 'Bold (Ctrl+B)', () => editor.chain().focus().toggleBold().run(), <Bold size={17} />)}
          {btn(editor.isActive('italic'), 'Italic (Ctrl+I)', () => editor.chain().focus().toggleItalic().run(), <Italic size={17} />)}
          {btn(editor.isActive('underline'), 'Underline (Ctrl+U)', () => editor.chain().focus().toggleUnderline().run(), <UnderlineIcon size={17} />)}
          {btn(editor.isActive('strike'), 'Strikethrough', () => editor.chain().focus().toggleStrike().run(), <Strikethrough size={17} />)}
          {!props.compact && btn(editor.isActive('subscript'), 'Subscript', () => editor.chain().focus().toggleSubscript().run(), <SubIcon size={17} />)}
          {!props.compact && btn(editor.isActive('superscript'), 'Superscript', () => editor.chain().focus().toggleSuperscript().run(), <SupIcon size={17} />)}
          <label className="tb-btn" title="Text color" style={{ position: 'relative' }}>
            <span style={{ fontWeight: 800, borderBottom: '3px solid ' + (textStyle.color || '#0f172a'), lineHeight: 1 }}>A</span>
            <input
              type="color"
              style={{ position: 'absolute', opacity: 0, inset: 0, cursor: 'pointer' }}
              value={textStyle.color || '#0f172a'}
              onChange={(e) => editor.chain().focus().setColor(e.target.value).run()}
            />
          </label>
          {btn(editor.isActive('highlight'), 'Highlight', () => editor.chain().focus().toggleHighlight({ color: '#fde68a' }).run(), <Highlighter size={17} />)}
          <span className="sep" />
          {btn(editor.isActive({ textAlign: 'left' }), 'Align left', () => editor.chain().focus().setTextAlign('left').run(), <AlignLeft size={17} />)}
          {btn(editor.isActive({ textAlign: 'center' }), 'Center', () => editor.chain().focus().setTextAlign('center').run(), <AlignCenter size={17} />)}
          {btn(editor.isActive({ textAlign: 'right' }), 'Align right', () => editor.chain().focus().setTextAlign('right').run(), <AlignRight size={17} />)}
          {btn(editor.isActive({ textAlign: 'justify' }), 'Justify', () => editor.chain().focus().setTextAlign('justify').run(), <AlignJustify size={17} />)}
          <span className="sep" />
          {btn(editor.isActive('bulletList'), 'Bulleted list', () => editor.chain().focus().toggleBulletList().run(), <List size={17} />)}
          {btn(editor.isActive('orderedList'), 'Numbered list', () => editor.chain().focus().toggleOrderedList().run(), <ListOrdered size={17} />)}
          {btn(inBox, 'Quote box', () => editor.chain().focus().toggleBlockquote().run(), <Quote size={17} />)}
          <span className="tb-box-wrap">
            {btn(boxMenu || inBox, 'Box: colour and shape', () => setBoxMenu((v) => !v), <SquareIcon size={17} />)}
            {boxMenu && (
              <div className="tb-box-menu" onMouseDown={(e) => e.preventDefault()}>
                <div className="tb-box-title">{inBox ? 'Box colour' : 'Put this paragraph in a box'}</div>
                <div className="tb-box-row">
                  {BOX_TONES.map((t) => (
                    <button
                      key={t.id}
                      className={'tb-swatch' + (inBox && (box.tone || 'blue') === t.id ? ' active' : '')}
                      title={t.label}
                      data-tone={t.id}
                      style={{ background: t.color }}
                      onClick={() => styleBox({ tone: t.id })}
                    />
                  ))}
                </div>
                <div className="tb-box-title">Shape</div>
                <div className="tb-box-shapes">
                  {BOX_SHAPES.map((sh) => (
                    <button
                      key={sh.id}
                      className={'tb-shape' + (inBox && (box.shape || 'bar') === sh.id ? ' active' : '')}
                      data-shape={sh.id}
                      title={sh.label}
                      onClick={() => styleBox({ shape: sh.id })}
                    >
                      <span className="tb-shape-preview" data-shape={sh.id} data-tone={(inBox && box.tone) || 'blue'} />
                      {sh.label}
                    </button>
                  ))}
                </div>
                {inBox && (
                  <button
                    className="btn sm tb-box-remove"
                    onClick={() => {
                      editor.chain().focus().lift('blockquote').run();
                      setBoxMenu(false);
                    }}
                  >
                    Remove box
                  </button>
                )}
              </div>
            )}
          </span>
          <span className="sep" />
          {btn(editor.isActive('link'), 'Link', setLink, <LinkIcon size={17} />)}
          {btn(false, 'Insert image', () => setPicker(true), <ImageIcon size={17} />)}
          {btn(false, 'Insert formula', () => setMath({ pos: -1, latex: '', block: !props.compact }), <Sigma size={17} />)}
          {btn(editor.isActive('codeBlock'), 'Code block', () => editor.chain().focus().toggleCodeBlock({ language: 'java' }).run(), <Code2 size={17} />)}
          {btn(false, 'Insert table', () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), <TableIcon size={17} />)}
          {inTable && (
            <>
              {btn(false, 'Add row', () => editor.chain().focus().addRowAfter().run(), <Rows size={17} />)}
              {btn(false, 'Add column', () => editor.chain().focus().addColumnAfter().run(), <Columns size={17} />)}
              {btn(false, 'Delete row', () => editor.chain().focus().deleteRow().run(), <span className="small">−R</span>)}
              {btn(false, 'Delete column', () => editor.chain().focus().deleteColumn().run(), <span className="small">−C</span>)}
              {btn(false, 'Merge cells (first drag across the cells to select them)', () => editor.chain().focus().mergeCells().run(), <Merge size={17} />, !editor.can().mergeCells())}
              {btn(false, 'Split merged cell', () => editor.chain().focus().splitCell().run(), <Split size={17} />, !editor.can().splitCell())}
              {btn(false, 'Header row on/off', () => editor.chain().focus().toggleHeaderRow().run(), <PanelTop size={17} />)}
              {btn(false, 'Delete table', () => editor.chain().focus().deleteTable().run(), <Trash2 size={17} />)}
            </>
          )}
          {!props.compact && btn(false, 'Horizontal line', () => editor.chain().focus().setHorizontalRule().run(), <Minus size={17} />)}
          {btn(false, 'Clear formatting', () => editor.chain().focus().unsetAllMarks().clearNodes().run(), <Eraser size={17} />)}
        </div>
      )}
      <div className="editor-scroll">
        <EditorContent editor={editor} style={props.minHeight ? undefined : undefined} />
      </div>
      {picker && (
        <AssetPicker
          kinds={['image', 'animation']}
          title="Insert picture or animation"
          onPick={(a) => editor.chain().focus().insertContent({ type: 'image', attrs: { assetId: a.id, alt: a.fileName } }).run()}
          onClose={() => setPicker(false)}
        />
      )}
      {math && (
        <FormulaDialog
          initial={math.latex}
          block={math.block}
          onClose={() => setMath(null)}
          onSave={(latex, block) => {
            if (math.pos >= 0) {
              const node = editor.state.doc.nodeAt(math.pos);
              if (node) editor.chain().focus().setNodeSelection(math.pos).updateAttributes(node.type.name, { latex }).run();
            } else insertFormula(latex, block);
            setMath(null);
          }}
        />
      )}
    </div>
  );
});
