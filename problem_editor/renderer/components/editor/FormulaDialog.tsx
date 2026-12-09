import React, { useEffect, useRef, useState } from 'react';
import { Modal } from '../ui';
import { renderLatex } from './extensions';

export const FORMULA_SNIPPETS: Array<{ label: string; latex: string }> = [
  { label: 'Fraction', latex: '\\frac{a}{b}' },
  { label: 'Square root', latex: '\\sqrt{x}' },
  { label: 'Power', latex: 'x^{2}' },
  { label: 'Subscript', latex: 'x_{i}' },
  { label: 'Sum', latex: '\\sum_{i=1}^{n} x_i' },
  { label: 'Integral', latex: '\\int_{a}^{b} f(x)\\,dx' },
  { label: 'Limit', latex: '\\lim_{x \\to \\infty} f(x)' },
  { label: 'Matrix', latex: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}' },
  { label: 'Quadratic', latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}' },
  { label: 'Greek', latex: '\\alpha + \\beta = \\gamma' },
  { label: 'Inequality', latex: 'a \\le b \\ne c \\ge d' },
  { label: 'Vector', latex: '\\vec{v} = (x, y, z)' }
];

/** LaTeX formula editor with live KaTeX preview (SRS 3.4: formula editing). */
export function FormulaDialog(props: { initial: string; block: boolean; onSave: (latex: string, block: boolean) => void; onClose: () => void }) {
  const [latex, setLatex] = useState(props.initial);
  const [block, setBlock] = useState(props.block);
  const preview = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (preview.current) renderLatex(latex, preview.current, true);
  }, [latex]);
  return (
    <Modal
      title="Formula editor"
      onClose={props.onClose}
      size="wide"
      footer={
        <>
          <label className="check" style={{ marginRight: 'auto' }}>
            <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} disabled={props.initial !== ''} />
            Display as separate block
          </label>
          <button className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!latex.trim()} onClick={() => props.onSave(latex.trim(), block)}>
            {props.initial ? 'Update formula' : 'Insert formula'}
          </button>
        </>
      }
    >
      <div className="row wrap mb" style={{ gap: 6 }}>
        {FORMULA_SNIPPETS.map((s) => (
          <button key={s.label} className="btn sm" onClick={() => setLatex((l) => (l ? l + ' ' : '') + s.latex)}>
            {s.label}
          </button>
        ))}
      </div>
      <div className="field">
        <label>LaTeX</label>
        <textarea className="textarea mono" rows={4} value={latex} autoFocus onChange={(e) => setLatex(e.target.value)} placeholder="e.g. x = \frac{-b \pm \sqrt{b^2-4ac}}{2a}" />
      </div>
      <div className="section-label">Preview</div>
      <div ref={preview} className="card" style={{ minHeight: 80, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20 }} />
    </Modal>
  );
}
