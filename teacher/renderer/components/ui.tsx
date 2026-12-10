import React from 'react';
import { Inbox, LucideIcon, X } from 'lucide-react';

export function PageHeader(props: { icon: LucideIcon; title: string; subtitle: string; actions?: React.ReactNode }) {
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

export function Card(props: { title?: React.ReactNode; icon?: LucideIcon; actions?: React.ReactNode; children: React.ReactNode; style?: React.CSSProperties }) {
  const Icon = props.icon;
  return (
    <div className="card" style={props.style}>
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

export function Modal(props: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; size?: 'normal' | 'wide' }) {
  const onClose = React.useRef(props.onClose);
  onClose.current = props.onClose;
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={'modal ' + (props.size === 'wide' ? 'wide' : '')} role="dialog">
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

export function StatCard(props: { icon: LucideIcon; label: string; value: React.ReactNode; color: 'blue' | 'green' | 'amber' | 'purple'; trend?: number | null; trendSuffix?: string }) {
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

export function Empty(props: { icon?: LucideIcon; title: string; hint?: string; action?: React.ReactNode }) {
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

export function Badge(props: { color: 'green' | 'amber' | 'red' | 'blue' | 'gray'; children: React.ReactNode }) {
  return <span className={'badge ' + props.color}>{props.children}</span>;
}
