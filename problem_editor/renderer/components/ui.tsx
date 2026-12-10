import React from 'react';
import { ChevronLeft, ChevronRight, Inbox, X , LucideIcon } from 'lucide-react';
import { Course } from '../../shared/domain';

type IconType = LucideIcon;

export function PageHeader(props: { icon: IconType; title: string; subtitle: string; actions?: React.ReactNode }) {
  const Icon = props.icon;
  return (
    <div className="page-header">
      <Icon size={40} className="page-icon" />
      <div>
        <h1>{props.title}</h1>
        <div className="subtitle">{props.subtitle}</div>
      </div>
      <div className="actions">{props.actions}</div>
    </div>
  );
}

export function Card(props: { title?: React.ReactNode; icon?: IconType; actions?: React.ReactNode; children: React.ReactNode; className?: string; style?: React.CSSProperties }) {
  const Icon = props.icon;
  return (
    <div className={'card ' + (props.className || '')} style={props.style}>
      {props.title && (
        <div className="card-title">
          {Icon && <Icon size={20} />}
          <span>{props.title}</span>
          <span className="spacer" />
          {props.actions}
        </div>
      )}
      {props.children}
    </div>
  );
}

export function Modal(props: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; size?: 'normal' | 'wide' | 'xwide' }) {
  const overlay = React.useRef<HTMLDivElement>(null);
  const onClose = React.useRef(props.onClose);
  onClose.current = props.onClose;
  // Escape closes the topmost dialog only (a confirm on top of it handles Escape itself).
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const all = document.querySelectorAll('.overlay');
      if (all[all.length - 1] !== overlay.current) return;
      e.preventDefault();
      onClose.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="overlay" ref={overlay} onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={'modal ' + (props.size && props.size !== 'normal' ? props.size : '')} role="dialog">
        <div className="modal-head">
          <div className="grow">{props.title}</div>
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}

export function StatCard(props: { icon: IconType; label: string; value: React.ReactNode; color: 'blue' | 'green' | 'amber' | 'purple' | 'pink' | 'white'; trend?: number | null; trendSuffix?: string }) {
  const Icon = props.icon;
  return (
    <div className={'stat ' + props.color}>
      <div className="stat-icon">
        <Icon size={28} />
      </div>
      <div>
        <div className="stat-label">{props.label}</div>
        <div className="stat-value">{props.value}</div>
      </div>
      {props.trend != null && (
        <span className={'trend ' + (props.trend >= 0 ? 'up' : 'down')}>
          {props.trend >= 0 ? '↑ +' : '↓ '}
          {props.trend}
          {props.trendSuffix || '%'}
        </span>
      )}
    </div>
  );
}

export function Empty(props: { icon?: IconType; title: string; hint?: string; action?: React.ReactNode }) {
  const Icon = props.icon || Inbox;
  return (
    <div className="empty">
      <Icon size={40} />
      <div style={{ fontWeight: 600, color: 'var(--text)' }}>{props.title}</div>
      {props.hint && <div className="small" style={{ marginTop: 4 }}>{props.hint}</div>}
      {props.action && <div style={{ marginTop: 12 }}>{props.action}</div>}
    </div>
  );
}

export function Spinner() {
  return <div className="spinner" />;
}

export function Badge(props: { color: 'green' | 'amber' | 'red' | 'blue' | 'purple' | 'gray'; children: React.ReactNode }) {
  return <span className={'badge ' + props.color}>{props.children}</span>;
}

export function Check(props: { checked: boolean; onChange: (v: boolean) => void; label: React.ReactNode; disabled?: boolean }) {
  return (
    <label className="check" style={props.disabled ? { opacity: 0.6, cursor: 'not-allowed' } : undefined}>
      <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

export function Pagination(props: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(props.total / props.pageSize));
  if (pages <= 1) return null;
  const list: Array<number | '...'> = [];
  for (let i = 1; i <= pages; i += 1) {
    if (i === 1 || i === pages || Math.abs(i - props.page) <= 2) list.push(i);
    else if (list[list.length - 1] !== '...') list.push('...');
  }
  return (
    <div className="pagination">
      <button disabled={props.page <= 1} onClick={() => props.onPage(props.page - 1)}>
        <ChevronLeft size={16} />
      </button>
      {list.map((p, i) =>
        p === '...' ? (
          <span key={'e' + i}>…</span>
        ) : (
          <button key={p} className={p === props.page ? 'active' : ''} onClick={() => props.onPage(p)}>
            {p}
          </button>
        )
      )}
      <button disabled={props.page >= pages} onClick={() => props.onPage(props.page + 1)}>
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

export function CourseSelect(props: { courses: Course[]; value: string | null; onChange: (id: string) => void; allowAll?: boolean; style?: React.CSSProperties }) {
  return (
    <select className="select" style={props.style} value={props.value || ''} onChange={(e) => props.onChange(e.target.value)}>
      {props.allowAll && <option value="">All courses</option>}
      {!props.allowAll && props.courses.length === 0 && <option value="">No courses yet</option>}
      {props.courses.map((c) => (
        <option key={c.id} value={c.id}>
          {c.title}
        </option>
      ))}
    </select>
  );
}

export function TagInput(props: { tags: string[]; onChange: (tags: string[]) => void; placeholder?: string }) {
  const [text, setText] = React.useState('');
  const add = () => {
    const t = text.trim();
    if (t && props.tags.indexOf(t) < 0) props.onChange(props.tags.concat([t]));
    setText('');
  };
  return (
    <div>
      <div className="row wrap" style={{ gap: 6, marginBottom: props.tags.length ? 8 : 0 }}>
        {props.tags.map((t) => (
          <span className="tag" key={t}>
            {t}
            <button onClick={() => props.onChange(props.tags.filter((x) => x !== t))} aria-label={'Remove ' + t}>
              <X size={13} />
            </button>
          </span>
        ))}
      </div>
      <input
        className="input"
        value={text}
        placeholder={props.placeholder || 'Add tag and press Enter'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          }
        }}
        onBlur={add}
      />
    </div>
  );
}

/** Text input that commits on blur / Enter instead of every keystroke. */
export function CommitInput(props: { value: string; onCommit: (v: string) => void; className?: string; placeholder?: string; multiline?: boolean; rows?: number; type?: string }) {
  const [v, setV] = React.useState(props.value);
  React.useEffect(() => setV(props.value), [props.value]);
  const commit = () => {
    if (v !== props.value) props.onCommit(v);
  };
  if (props.multiline)
    return <textarea className={props.className || 'textarea'} rows={props.rows || 3} value={v} placeholder={props.placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit} />;
  return (
    <input
      className={props.className || 'input'}
      type={props.type || 'text'}
      value={v}
      placeholder={props.placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

/** A QR code image that opens full screen when clicked, so a phone camera can read it from the monitor. */
export function QrImage(props: { src: string; hint: string; closeHint?: string; testId?: string; className?: string; crisp?: boolean }) {
  const [big, setBig] = React.useState(false);
  // crisp: the image is rendered at 8 px per module; showing it at half size gives exactly 4 screen pixels per module (sharp edges read best).
  const [size, setSize] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (!big) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setBig(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [big]);
  return (
    <>
      <img src={props.src} alt="QR" className={'qr-zoomable ' + (props.className || '')} data-testid={props.testId} title={props.hint} onClick={() => setBig(true)} style={size ? { width: size, height: size } : undefined} onLoad={(e) => props.crisp && setSize(Math.round(e.currentTarget.naturalWidth / 2))} />
      {big && (
        <div className="overlay qr-full" data-testid="qr-full" onMouseDown={() => setBig(false)}>
          <img src={props.src} alt="QR" />
          <div className="qr-full-hint">{props.closeHint || 'Click anywhere or press Esc to close.'}</div>
        </div>
      )}
    </>
  );
}
