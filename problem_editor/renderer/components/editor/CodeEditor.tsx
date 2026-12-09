/** CodeMirror 6 source editor with syntax highlighting and style options (SRS 3.5). */
import React, { useEffect, useRef } from 'react';
import { EditorState, Compartment, Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, defaultHighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { closeBrackets } from '@codemirror/autocomplete';
import { python } from '@codemirror/lang-python';
import { javascript } from '@codemirror/lang-javascript';
import { java } from '@codemirror/lang-java';
import { cpp } from '@codemirror/lang-cpp';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { sql } from '@codemirror/lang-sql';
import { oneDark } from '@codemirror/theme-one-dark';
import { CodeLanguage, CodeStyle } from '../../../shared/domain';

function languageExtension(lang: CodeLanguage): Extension {
  switch (lang) {
    case 'python':
      return python();
    case 'javascript':
      return javascript();
    case 'java':
      return java();
    case 'cpp':
    case 'c':
      return cpp();
    case 'html':
      return html();
    case 'css':
      return css();
    case 'sql':
      return sql();
    default:
      return [];
  }
}

function styleExtension(style: CodeStyle): Extension {
  return [
    style.theme === 'dark' ? oneDark : syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    style.lineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : [],
    EditorView.theme({ '&': { fontSize: style.fontSize + 'px' }, '.cm-content': { fontFamily: 'Consolas, "Courier New", monospace' } })
  ];
}

export function CodeEditor(props: { value: string; language: CodeLanguage; style: CodeStyle; onChange: (v: string) => void; height?: number; readOnly?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lang = useRef(new Compartment());
  const style = useRef(new Compartment());
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;

  useEffect(() => {
    if (!host.current) return;
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          highlightActiveLine(),
          keymap.of([indentWithTab].concat(defaultKeymap, historyKeymap)),
          lang.current.of(languageExtension(props.language)),
          style.current.of(styleExtension(props.style)),
          EditorState.readOnly.of(!!props.readOnly),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChange.current(u.state.doc.toString());
          })
        ]
      })
    });
    view.current = v;
    return () => v.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (view.current) view.current.dispatch({ effects: lang.current.reconfigure(languageExtension(props.language)) });
  }, [props.language]);

  useEffect(() => {
    if (view.current) view.current.dispatch({ effects: style.current.reconfigure(styleExtension(props.style)) });
  }, [props.style.theme, props.style.fontSize, props.style.lineNumbers]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== props.value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: props.value } });
  }, [props.value]);

  return <div className="cm-host" ref={host} style={{ height: props.height || 360 }} />;
}
