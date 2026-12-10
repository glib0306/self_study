import React from 'react';
import { Check as CheckIcon, ChevronLeft, ChevronRight, Copy, Inbox, X, LucideIcon } from 'lucide-react';

type IconType = LucideIcon;

export function PageHeader(props: { icon: IconType; title: string; subtitle: string; actions?: React.ReactNode }) {
  const Icon = props.icon;
  return (
    <div className="page-header">
      <div className="page-icon">
        <Icon size={30} />
      </div>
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
  const close = React.useRef(props.onClose);
  close.current = props.onClose;
  React.useEffect(() => {
    // Escape closes the dialog (unless a confirm/prompt dialog is open on top of it).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && document.querySelectorAll('.overlay').length <= 1) close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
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

/** On/off switch used on the Settings page. */
export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; disabled?: boolean; testId?: string }) {
  return (
    <label className={'toggle-row' + (props.disabled ? ' disabled' : '')}>
      {props.label && <span className="grow">{props.label}</span>}
      <span className={'switch' + (props.checked ? ' on' : '')}>
        <input type="checkbox" data-testid={props.testId} checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
        <span className="knob" />
      </span>
    </label>
  );
}

export function ProgressBar(props: { value: number; color?: string; height?: number; label?: boolean }) {
  const v = Math.max(0, Math.min(100, props.value || 0));
  return (
    <div className="row" style={{ gap: 8 }}>
      <div className="progress grow" style={{ height: props.height || 8 }}>
        <div style={{ width: v + '%', background: props.color }} />
      </div>
      {props.label && <span className="small" style={{ fontWeight: 700, minWidth: 34, textAlign: 'right' }}>{Math.round(v)}%</span>}
    </div>
  );
}

export function Tabs<T extends string>(props: { tabs: Array<{ id: T; label: React.ReactNode; icon?: IconType }>; value: T; onChange: (id: T) => void; className?: string }) {
  return (
    <div className={props.className || 'underline-tabs'}>
      {props.tabs.map((x) => {
        const Icon = x.icon;
        return (
          <button key={x.id} className={'tab' + (x.id === props.value ? ' active' : '')} onClick={() => props.onChange(x.id)} data-tab={x.id}>
            {Icon && <Icon size={16} />}
            {x.label}
          </button>
        );
      })}
    </div>
  );
}

const HUES = [
  ['#3b82f6', '#dbeafe'],
  ['#22c55e', '#dcfce7'],
  ['#f59e0b', '#fef3c7'],
  ['#8b5cf6', '#ede9fe'],
  ['#ec4899', '#fce7f3'],
  ['#14b8a6', '#ccfbf1']
];

export function hueColors(hue: number): [string, string] {
  const h = HUES[Math.abs(hue) % HUES.length];
  return [h[0], h[1]];
}

/** Coloured course icon (first letters of the course title). */
export function CourseIcon(props: { title: string; hue: number; size?: number }) {
  const [fg, bg] = hueColors(props.hue);
  const size = props.size || 44;
  const letters =
    props.title
      .split(/\s+/)
      .filter((w) => /[A-Za-z0-9一-鿿]/.test(w))
      .slice(0, 2)
      .map((w) => w.charAt(0).toUpperCase())
      .join('') || '?';
  return (
    <div className="course-badge" style={{ width: size, height: size, background: bg, color: fg, fontSize: size * 0.36 }}>
      {letters}
    </div>
  );
}

/** Copies text (e.g. a license number) to the clipboard, with a short confirmation. */
export function CopyButton(props: { text: string; title: string; testId?: string }) {
  const [done, setDone] = React.useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = props.text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <button className="icon-btn" title={props.title} aria-label={props.title} onClick={copy} data-testid={props.testId} style={{ verticalAlign: 'middle' }}>
      {done ? <CheckIcon size={16} color="#16a34a" /> : <Copy size={16} color="#2563eb" />}
    </button>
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
