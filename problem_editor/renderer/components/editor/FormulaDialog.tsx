import React, { useState } from 'react';
import { Modal } from '../ui';
import { EquationEditor } from './EquationEditor';

/**
 * Equation editor window (SRS 3.4: formula editing), opened from the toolbar's
 * formula button or by double-clicking a formula in the document.
 */
export function FormulaDialog(props: { initial: string; block: boolean; onSave: (latex: string, block: boolean) => void; onClose: () => void }) {
  const [latex, setLatex] = useState(props.initial);
  const [block, setBlock] = useState(props.block);
  const editing = props.initial !== '';
  const save = () => {
    if (latex.trim()) props.onSave(latex.trim(), block);
  };
  return (
    <Modal
      title={editing ? 'Edit equation' : 'Insert equation'}
      onClose={props.onClose}
      size="wide"
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!latex.trim()} onClick={save} title="Ctrl+Enter">
            {editing ? 'Update equation' : 'Insert equation'}
          </button>
        </>
      }
    >
      <EquationEditor latex={latex} onChange={setLatex} block={block} onBlockChange={setBlock} blockLocked={editing} onSubmit={save} autoFocus />
    </Modal>
  );
}
