/**
 * Equation editor (SRS 3.4): a ribbon of structures and symbols in the style of
 * a word processor's equation tools, a gallery of common equations, and a live
 * KaTeX preview. Everything is stored as LaTeX, so formulas stay editable and
 * render the same in both Learning Explorers.
 *
 * Templates mark their input slots with `$`: inserting a template puts any
 * selected text into the first slot and the caret into the next empty one;
 * Tab jumps to the next empty `{}` slot.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import { Clipboard, Eraser, Minus, Plus, Redo2, Undo2 } from 'lucide-react';

interface Item {
  /** LaTeX inserted; `$` marks the input slots. */
  tpl: string;
  /** Tooltip name. */
  name: string;
  /** LaTeX shown on the button (defaults to the template with empty boxes). */
  show?: string;
}

interface Group {
  id: string;
  label: string;
  items: Item[];
  /** Buttons wide enough for structures with several slots. */
  wide?: boolean;
}

const sym = (latex: string, name: string): Item => ({ tpl: /[a-zA-Z]$/.test(latex) ? latex + ' ' : latex, name, show: latex });

export const EQUATION_GROUPS: Group[] = [
  {
    id: 'structures',
    label: 'Structures',
    wide: true,
    items: [
      { tpl: '\\frac{$}{$}', name: 'Fraction' },
      { tpl: '{$}/{$}', name: 'Linear fraction' },
      { tpl: '{$}^{$}', name: 'Superscript (power)' },
      { tpl: '{$}_{$}', name: 'Subscript' },
      { tpl: '{$}_{$}^{$}', name: 'Subscript and superscript' },
      { tpl: '\\sqrt{$}', name: 'Square root' },
      { tpl: '\\sqrt[$]{$}', name: 'n-th root' },
      { tpl: '\\sum_{$}^{$} $', name: 'Sum' },
      { tpl: '\\prod_{$}^{$} $', name: 'Product' },
      { tpl: '\\int_{$}^{$} $ \\, d$', name: 'Definite integral' },
      { tpl: '\\int $ \\, d$', name: 'Integral' },
      { tpl: '\\iint_{$} $ \\, dA', name: 'Double integral' },
      { tpl: '\\oint_{$} $', name: 'Contour integral' },
      { tpl: '\\lim_{$ \\to $} $', name: 'Limit' },
      { tpl: '\\frac{d$}{d$}', name: 'Derivative' },
      { tpl: '\\frac{\\partial $}{\\partial $}', name: 'Partial derivative' },
      { tpl: '\\binom{$}{$}', name: 'Binomial coefficient' },
      { tpl: '\\overline{$}', name: 'Overline' },
      { tpl: '\\underbrace{$}_{$}', name: 'Underbrace with label' },
      { tpl: '\\overbrace{$}^{$}', name: 'Overbrace with label' },
      { tpl: '\\text{$}', name: 'Normal text', show: '\\text{abc}' },
      { tpl: '\\begin{cases} $ & \\text{if } $ \\\\ $ & \\text{otherwise} \\end{cases}', name: 'Cases (piecewise)' },
      { tpl: '\\begin{aligned} $ &= $ \\\\ &= $ \\end{aligned}', name: 'Aligned steps' }
    ]
  },
  {
    id: 'brackets',
    label: 'Brackets',
    wide: true,
    items: [
      { tpl: '\\left( $ \\right)', name: 'Parentheses' },
      { tpl: '\\left[ $ \\right]', name: 'Square brackets' },
      { tpl: '\\left\\{ $ \\right\\}', name: 'Braces' },
      { tpl: '\\left| $ \\right|', name: 'Absolute value' },
      { tpl: '\\left\\| $ \\right\\|', name: 'Norm' },
      { tpl: '\\left\\langle $ \\right\\rangle', name: 'Angle brackets' },
      { tpl: '\\left\\lfloor $ \\right\\rfloor', name: 'Floor' },
      { tpl: '\\left\\lceil $ \\right\\rceil', name: 'Ceiling' },
      { tpl: '\\left[ $ , $ \\right)', name: 'Half-open interval' }
    ]
  },
  {
    id: 'matrices',
    label: 'Matrices',
    wide: true,
    items: [
      { tpl: '\\begin{pmatrix} $ & $ \\\\ $ & $ \\end{pmatrix}', name: '2×2 matrix' },
      { tpl: '\\begin{pmatrix} $ & $ & $ \\\\ $ & $ & $ \\\\ $ & $ & $ \\end{pmatrix}', name: '3×3 matrix' },
      { tpl: '\\begin{bmatrix} $ & $ \\\\ $ & $ \\end{bmatrix}', name: '2×2 matrix, square brackets' },
      { tpl: '\\begin{vmatrix} $ & $ \\\\ $ & $ \\end{vmatrix}', name: 'Determinant 2×2' },
      { tpl: '\\begin{pmatrix} $ \\\\ $ \\\\ $ \\end{pmatrix}', name: 'Column vector' },
      { tpl: '\\begin{pmatrix} $ & $ & $ \\end{pmatrix}', name: 'Row vector' },
      { tpl: '\\begin{pmatrix} 1 & 0 & 0 \\\\ 0 & 1 & 0 \\\\ 0 & 0 & 1 \\end{pmatrix}', name: 'Identity matrix 3×3' },
      { tpl: '\\begin{pmatrix} a_{11} & \\cdots & a_{1n} \\\\ \\vdots & \\ddots & \\vdots \\\\ a_{m1} & \\cdots & a_{mn} \\end{pmatrix}', name: 'm×n matrix' }
    ]
  },
  {
    id: 'greek',
    label: 'Greek',
    items: [
      ['\\alpha', 'alpha'], ['\\beta', 'beta'], ['\\gamma', 'gamma'], ['\\delta', 'delta'], ['\\epsilon', 'epsilon'], ['\\varepsilon', 'epsilon (variant)'],
      ['\\zeta', 'zeta'], ['\\eta', 'eta'], ['\\theta', 'theta'], ['\\vartheta', 'theta (variant)'], ['\\iota', 'iota'], ['\\kappa', 'kappa'],
      ['\\lambda', 'lambda'], ['\\mu', 'mu'], ['\\nu', 'nu'], ['\\xi', 'xi'], ['\\pi', 'pi'], ['\\rho', 'rho'], ['\\sigma', 'sigma'], ['\\tau', 'tau'],
      ['\\upsilon', 'upsilon'], ['\\phi', 'phi'], ['\\varphi', 'phi (variant)'], ['\\chi', 'chi'], ['\\psi', 'psi'], ['\\omega', 'omega'],
      ['\\Gamma', 'Gamma'], ['\\Delta', 'Delta'], ['\\Theta', 'Theta'], ['\\Lambda', 'Lambda'], ['\\Xi', 'Xi'], ['\\Pi', 'Pi'], ['\\Sigma', 'Sigma'],
      ['\\Phi', 'Phi'], ['\\Psi', 'Psi'], ['\\Omega', 'Omega']
    ].map(([l, n]) => sym(l, n))
  },
  {
    id: 'operators',
    label: 'Operators',
    items: [
      ['+', 'Plus'], ['-', 'Minus'], ['\\times', 'Times'], ['\\div', 'Divide'], ['\\pm', 'Plus-minus'], ['\\mp', 'Minus-plus'], ['\\cdot', 'Dot'],
      ['\\ast', 'Asterisk'], ['\\circ', 'Composition'], ['\\bullet', 'Bullet'], ['\\oplus', 'Direct sum'], ['\\otimes', 'Tensor product'],
      ['\\nabla', 'Nabla'], ['\\partial', 'Partial'], ['\\infty', 'Infinity'], ['^{\\circ}', 'Degree'], ["'", 'Prime'], ['!', 'Factorial'],
      ['\\%', 'Percent'], ['\\ldots', 'Dots (low)'], ['\\cdots', 'Dots (centered)'], ['\\vdots', 'Vertical dots'], ['\\ddots', 'Diagonal dots'],
      ['\\angle', 'Angle'], ['\\triangle', 'Triangle'], ['\\hbar', 'h-bar'], ['\\ell', 'Script l']
    ].map(([l, n]) => sym(l, n))
  },
  {
    id: 'relations',
    label: 'Relations',
    items: [
      ['=', 'Equals'], ['\\neq', 'Not equal'], ['<', 'Less than'], ['>', 'Greater than'], ['\\leq', 'Less or equal'], ['\\geq', 'Greater or equal'],
      ['\\ll', 'Much less'], ['\\gg', 'Much greater'], ['\\approx', 'Approximately'], ['\\equiv', 'Identical'], ['\\cong', 'Congruent'],
      ['\\sim', 'Similar'], ['\\simeq', 'Asymptotically equal'], ['\\propto', 'Proportional'], ['\\triangleq', 'Defined as'],
      ['\\parallel', 'Parallel'], ['\\perp', 'Perpendicular'], ['\\mid', 'Divides']
    ].map(([l, n]) => sym(l, n))
  },
  {
    id: 'arrows',
    label: 'Arrows',
    items: [
      ['\\to', 'To'], ['\\leftarrow', 'Left arrow'], ['\\leftrightarrow', 'Left-right arrow'], ['\\uparrow', 'Up arrow'], ['\\downarrow', 'Down arrow'],
      ['\\Rightarrow', 'Implies'], ['\\Leftarrow', 'Implied by'], ['\\Leftrightarrow', 'If and only if'], ['\\mapsto', 'Maps to'],
      ['\\longrightarrow', 'Long arrow'], ['\\rightleftharpoons', 'Equilibrium'], ['\\nearrow', 'North-east'], ['\\searrow', 'South-east']
    ].map(([l, n]) => sym(l, n))
  },
  {
    id: 'sets',
    label: 'Sets & Logic',
    items: [
      ['\\in', 'Element of'], ['\\notin', 'Not element of'], ['\\subset', 'Subset'], ['\\subseteq', 'Subset or equal'], ['\\supset', 'Superset'],
      ['\\supseteq', 'Superset or equal'], ['\\cup', 'Union'], ['\\cap', 'Intersection'], ['\\setminus', 'Set minus'], ['\\emptyset', 'Empty set'],
      ['\\forall', 'For all'], ['\\exists', 'Exists'], ['\\nexists', 'Does not exist'], ['\\neg', 'Not'], ['\\land', 'And'], ['\\lor', 'Or'],
      ['\\therefore', 'Therefore'], ['\\because', 'Because'], ['\\mathbb{N}', 'Natural numbers'], ['\\mathbb{Z}', 'Integers'],
      ['\\mathbb{Q}', 'Rational numbers'], ['\\mathbb{R}', 'Real numbers'], ['\\mathbb{C}', 'Complex numbers']
    ].map(([l, n]) => sym(l, n))
  },
  {
    id: 'accents',
    label: 'Accents',
    items: [
      { tpl: '\\vec{$}', name: 'Vector', show: '\\vec{a}' },
      { tpl: '\\overrightarrow{$}', name: 'Vector (long)', show: '\\overrightarrow{AB}' },
      { tpl: '\\hat{$}', name: 'Hat', show: '\\hat{a}' },
      { tpl: '\\widehat{$}', name: 'Wide hat', show: '\\widehat{ab}' },
      { tpl: '\\bar{$}', name: 'Bar (mean)', show: '\\bar{x}' },
      { tpl: '\\dot{$}', name: 'Dot (time derivative)', show: '\\dot{x}' },
      { tpl: '\\ddot{$}', name: 'Double dot', show: '\\ddot{x}' },
      { tpl: '\\tilde{$}', name: 'Tilde', show: '\\tilde{a}' },
      { tpl: '\\mathbf{$}', name: 'Bold', show: '\\mathbf{v}' },
      { tpl: '\\boxed{$}', name: 'Boxed result', show: '\\boxed{x=1}' },
      { tpl: '\\color{#2563eb}{$}', name: 'Blue colour', show: '\\color{#2563eb}{x}' },
      { tpl: '\\color{#dc2626}{$}', name: 'Red colour', show: '\\color{#dc2626}{x}' }
    ]
  },
  {
    id: 'functions',
    label: 'Functions',
    items: [
      ...['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'log', 'ln', 'exp', 'max', 'min', 'det', 'gcd'].map(
        (f) => ({ tpl: '\\' + f + ' ', name: f, show: '\\' + f })
      ),
      { tpl: '\\log_{$} $', name: 'Logarithm with base' },
      { tpl: '\\sin^{2} $', name: 'sin squared' },
      { tpl: '\\operatorname{$}', name: 'Custom function name', show: '\\operatorname{f}' },
      { tpl: '\\pmod{$}', name: 'Modulo', show: 'a \\pmod{n}' }
    ]
  }
];

export const EQUATION_GALLERY: Array<{ name: string; latex: string }> = [
  { name: 'Quadratic formula', latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}' },
  { name: 'Pythagorean theorem', latex: 'a^2 + b^2 = c^2' },
  { name: 'Area of a circle', latex: 'A = \\pi r^2' },
  { name: 'Distance between points', latex: 'd = \\sqrt{(x_2 - x_1)^2 + (y_2 - y_1)^2}' },
  { name: 'Binomial theorem', latex: '(a + b)^n = \\sum_{k=0}^{n} \\binom{n}{k} a^{k} b^{n-k}' },
  { name: 'Trigonometric identity', latex: '\\sin^2 \\theta + \\cos^2 \\theta = 1' },
  { name: "Euler's identity", latex: 'e^{i\\pi} + 1 = 0' },
  { name: 'Derivative (definition)', latex: "f'(x) = \\lim_{h \\to 0} \\frac{f(x + h) - f(x)}{h}" },
  { name: 'Fundamental theorem of calculus', latex: '\\int_{a}^{b} f(x)\\,dx = F(b) - F(a)' },
  { name: 'Taylor series', latex: 'f(x) = \\sum_{n=0}^{\\infty} \\frac{f^{(n)}(a)}{n!} (x - a)^n' },
  { name: 'Arithmetic mean', latex: '\\bar{x} = \\frac{1}{n} \\sum_{i=1}^{n} x_i' },
  { name: 'Standard deviation', latex: '\\sigma = \\sqrt{\\frac{1}{N} \\sum_{i=1}^{N} (x_i - \\mu)^2}' },
  { name: 'Normal distribution', latex: 'f(x) = \\frac{1}{\\sigma \\sqrt{2\\pi}} e^{-\\frac{(x - \\mu)^2}{2\\sigma^2}}' },
  { name: "Newton's second law", latex: '\\vec{F} = m \\vec{a}' },
  { name: 'Mass-energy equivalence', latex: 'E = mc^2' },
  { name: "Ohm's law", latex: 'V = I R' },
  { name: 'Kinematics', latex: 's = v_0 t + \\frac{1}{2} a t^2' },
  { name: 'Linear system', latex: '\\begin{cases} 2x + y = 5 \\\\ x - y = 1 \\end{cases}' }
];

/** KaTeX HTML for a button or gallery card; empty slots are shown as boxes. */
function glyph(latex: string, display = false): string {
  try {
    return katex.renderToString(latex.split('$').join('\\square'), { throwOnError: true, displayMode: display });
  } catch (e) {
    return latex;
  }
}

const RECENT_KEY = 'pe.equation.recent';
const ZOOMS = [16, 20, 26, 34];

function loadRecent(): Item[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x.tpl === 'string' && typeof x.name === 'string').slice(0, 12) : [];
  } catch (e) {
    return [];
  }
}

export interface EquationEditorProps {
  latex: string;
  onChange: (latex: string) => void;
  block: boolean;
  onBlockChange: (block: boolean) => void;
  /** The display mode of a formula already in the document cannot change. */
  blockLocked?: boolean;
  /** Ctrl+Enter. */
  onSubmit?: () => void;
  autoFocus?: boolean;
}

export function EquationEditor(props: EquationEditorProps) {
  const { latex, onChange } = props;
  const [groupId, setGroupId] = useState('structures');
  const [zoom, setZoom] = useState(1);
  const [recent, setRecent] = useState<Item[]>(loadRecent);
  const [copied, setCopied] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  // Own undo history: the browser's undo does not include text inserted from the ribbon.
  const history = useRef<{ stack: string[]; index: number; at: number }>({ stack: [latex], index: 0, at: 0 });

  const commit = (next: string, typing: boolean) => {
    const h = history.current;
    const now = Date.now();
    if (typing && h.index === h.stack.length - 1 && h.index > 0 && now - h.at < 800) h.stack[h.index] = next;
    else {
      h.stack = h.stack.slice(0, h.index + 1).concat([next]).slice(-200);
      h.index = h.stack.length - 1;
    }
    h.at = now;
    onChange(next);
  };
  const step = (delta: number) => {
    const h = history.current;
    const i = h.index + delta;
    if (i < 0 || i >= h.stack.length) return;
    h.index = i;
    h.at = 0;
    onChange(h.stack[i]);
  };

  useEffect(() => {
    if (!preview.current) return;
    try {
      katex.render(latex.trim() || '\\text{Your formula appears here}', preview.current, { throwOnError: true, displayMode: props.block });
      setError('');
    } catch (e) {
      // Keep the last good rendering and explain the problem below it.
      setError(e instanceof Error ? e.message.replace(/^KaTeX parse error:\s*/, '') : String(e));
    }
  }, [latex, props.block]);

  useEffect(() => {
    if (props.autoFocus && area.current) area.current.focus();
  }, []);

  const placeCaret = (pos: number) => {
    window.requestAnimationFrame(() => {
      const ta = area.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(pos, pos);
    });
  };

  const insert = (item: Item) => {
    const ta = area.current;
    const start = ta ? ta.selectionStart : latex.length;
    const end = ta ? ta.selectionEnd : latex.length;
    const selected = latex.slice(start, end);
    let tpl = item.tpl;
    if (selected && tpl.indexOf('$') >= 0) tpl = tpl.replace('$', () => selected);
    const caretInTpl = tpl.indexOf('$');
    const text = tpl.split('$').join('');
    const before = latex.slice(0, start);
    // Keep a command like \alpha from running into the letters typed before it.
    const pad = /\\[a-zA-Z]+$/.test(before) && /^[a-zA-Z]/.test(text) ? ' ' : '';
    commit(before + pad + text + latex.slice(end), false);
    placeCaret(start + pad.length + (caretInTpl >= 0 ? caretInTpl : text.length));
    const next = [item].concat(recent.filter((r) => r.tpl !== item.tpl)).slice(0, 12);
    setRecent(next);
    try {
      window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch (e) {
      /* storage unavailable */
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 'Enter' && props.onSubmit) {
      e.preventDefault();
      props.onSubmit();
    } else if (mod && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      step(-1);
    } else if (mod && (e.key === 'y' || e.key === 'Y' || (e.shiftKey && (e.key === 'z' || e.key === 'Z')))) {
      e.preventDefault();
      step(1);
    } else if (e.key === 'Tab' && !e.shiftKey) {
      // Jump to the next empty {} slot (wrapping round once).
      const from = e.currentTarget.selectionEnd;
      let i = latex.indexOf('{}', from);
      if (i < 0) i = latex.indexOf('{}');
      if (i >= 0) {
        e.preventDefault();
        placeCaret(i + 1);
      }
    }
  };

  const copy = () => {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(latex).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }, () => undefined);
  };

  const group = EQUATION_GROUPS.filter((g) => g.id === groupId)[0];
  const buttons = useMemo(() => (group ? group.items.map((it) => ({ it, html: glyph(it.show || it.tpl) })) : []), [groupId]);
  const recentButtons = useMemo(() => recent.map((it) => ({ it, html: glyph(it.show || it.tpl) })), [recent]);
  const gallery = useMemo(() => EQUATION_GALLERY.map((g) => ({ g, html: glyph(g.latex) })), []);
  const h = history.current;

  return (
    <div className="eq">
      <div className="eq-ribbon">
        <div className="eq-tabs" role="tablist">
          {EQUATION_GROUPS.map((g) => (
            <button key={g.id} role="tab" aria-selected={g.id === groupId} className={'eq-tab' + (g.id === groupId ? ' active' : '')} onClick={() => setGroupId(g.id)}>
              {g.label}
            </button>
          ))}
          <button role="tab" aria-selected={groupId === 'gallery'} className={'eq-tab' + (groupId === 'gallery' ? ' active' : '')} onClick={() => setGroupId('gallery')}>
            Equations
          </button>
        </div>
        {groupId === 'gallery' ? (
          <div className="eq-gallery">
            {gallery.map(({ g, html }) => (
              <button
                key={g.name}
                className="eq-card"
                title={'Insert: ' + g.name}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert({ tpl: g.latex, name: g.name, show: g.latex })}
              >
                <span className="eq-card-math" dangerouslySetInnerHTML={{ __html: html }} />
                <span className="eq-card-name">{g.name}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className={'eq-palette' + (group && group.wide ? ' wide' : '')}>
            {buttons.map(({ it, html }) => (
              <button key={it.tpl + it.name} className="eq-key" title={it.name + '   ' + it.tpl.split('$').join('□')} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(it)}>
                <span dangerouslySetInnerHTML={{ __html: html }} />
              </button>
            ))}
          </div>
        )}
        {recentButtons.length > 0 && (
          <div className="eq-recent">
            <span className="eq-recent-label">Recent</span>
            {recentButtons.map(({ it, html }) => (
              <button key={'r' + it.tpl} className="eq-key small" title={it.name} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(it)}>
                <span dangerouslySetInnerHTML={{ __html: html }} />
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="eq-stage">
        <div className="eq-stage-bar">
          <div className="eq-seg" role="group" aria-label="Display mode">
            <button className={!props.block ? 'active' : ''} disabled={props.blockLocked} onClick={() => props.onBlockChange(false)} title="Inside a line of text">
              Inline
            </button>
            <button className={props.block ? 'active' : ''} disabled={props.blockLocked} onClick={() => props.onBlockChange(true)} title="On its own line, centred">
              Display
            </button>
          </div>
          <span className="grow" />
          <button className="icon-btn" title="Smaller preview" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>
            <Minus size={16} />
          </button>
          <span className="eq-zoom">{Math.round((ZOOMS[zoom] / ZOOMS[1]) * 100)}%</span>
          <button className="icon-btn" title="Larger preview" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)}>
            <Plus size={16} />
          </button>
        </div>
        <div className={'eq-preview' + (error ? ' has-error' : '') + (latex.trim() ? '' : ' empty')} style={{ fontSize: ZOOMS[zoom] }}>
          <div ref={preview} />
        </div>
        {error && <div className="eq-error">⚠ {error}</div>}
      </div>

      <div className="eq-source">
        <div className="eq-source-bar">
          <span className="eq-source-label">LaTeX source</span>
          <span className="grow" />
          <button className="icon-btn" title="Undo (Ctrl+Z)" disabled={h.index === 0} onClick={() => step(-1)}>
            <Undo2 size={16} />
          </button>
          <button className="icon-btn" title="Redo (Ctrl+Y)" disabled={h.index >= h.stack.length - 1} onClick={() => step(1)}>
            <Redo2 size={16} />
          </button>
          <button className="icon-btn" title="Copy LaTeX" disabled={!latex} onClick={copy}>
            <Clipboard size={16} />
          </button>
          <button className="icon-btn danger" title="Clear" disabled={!latex} onClick={() => { commit('', false); placeCaret(0); }}>
            <Eraser size={16} />
          </button>
          {copied && <span className="eq-copied">Copied</span>}
        </div>
        <textarea
          ref={area}
          className="eq-textarea"
          rows={3}
          value={latex}
          spellCheck={false}
          onChange={(e) => commit(e.target.value, true)}
          onKeyDown={onKeyDown}
          placeholder="Click the buttons above, pick an equation, or type LaTeX, e.g. \frac{a}{b}"
        />
        <div className="eq-hints">
          <span><kbd>Tab</kbd> next empty box</span>
          <span><kbd>Ctrl</kbd>+<kbd>Z</kbd> undo</span>
          {props.onSubmit && <span><kbd>Ctrl</kbd>+<kbd>Enter</kbd> insert</span>}
          <span>Select text first to wrap it, e.g. in a fraction or root</span>
        </div>
      </div>
    </div>
  );
}
