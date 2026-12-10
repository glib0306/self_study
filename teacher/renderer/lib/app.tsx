/**
 * Application context: signed-in teacher, page navigation, notifications and
 * the confirm dialog.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { TeacherAccount } from '../../shared/domain';
import { errorMessage } from './format';

export type PageId = 'reports' | 'account';

interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
}

interface AppContextValue {
  user: TeacherAccount;
  setUser: (u: TeacherAccount) => void;
  page: PageId;
  navigate: (page: PageId) => void;
  notify: (text: string, kind?: Toast['kind']) => void;
  /** Runs an async action and reports failures as an error toast. */
  run: <T>(action: () => Promise<T>, success?: string) => Promise<T | undefined>;
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  logout: () => void;
}

declare global {
  interface Window {
    __tcNavigate?: (page: string) => void;
  }
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('AppContext missing');
  return ctx;
}

export function AppProvider(props: { user: TeacherAccount; onLogout: () => void; children: React.ReactNode }) {
  const [user, setUser] = useState(props.user);
  const [page, setPage] = useState<PageId>('reports');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dialog, setDialog] = useState<{ options: ConfirmOptions; resolve: (v: boolean) => void } | null>(null);
  const toastId = useRef(0);

  const notify = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    toastId.current += 1;
    const id = toastId.current;
    setToasts((t) => t.concat([{ id, kind, text }]));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);

  const run = useCallback(
    async <T,>(action: () => Promise<T>, success?: string): Promise<T | undefined> => {
      try {
        const result = await action();
        if (success) notify(success, 'success');
        return result;
      } catch (e) {
        notify(errorMessage(e), 'error');
        return undefined;
      }
    },
    [notify]
  );

  const navigate = useCallback((p: PageId) => setPage(p), []);
  useEffect(() => {
    window.__tcNavigate = (p: string) => navigate(p as PageId);
    return () => {
      window.__tcNavigate = undefined;
    };
  }, [navigate]);

  const confirm = useCallback((options: ConfirmOptions) => new Promise<boolean>((resolve) => setDialog({ options, resolve })), []);
  const close = (result: boolean) => {
    if (dialog) dialog.resolve(result);
    setDialog(null);
  };

  const value = useMemo<AppContextValue>(
    () => ({ user, setUser, page, navigate, notify, run, confirm, logout: props.onLogout }),
    [user, page, navigate, notify, run, confirm, props.onLogout]
  );

  return (
    <AppContext.Provider value={value}>
      {props.children}
      {dialog && (
        <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
          <div className="modal" role="dialog">
            <div className="modal-head">
              {dialog.options.danger && <AlertTriangle size={20} color="#dc2626" />}
              {dialog.options.title}
            </div>
            <div className="modal-body">
              <div style={{ whiteSpace: 'pre-wrap' }}>{dialog.options.message}</div>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => close(false)}>
                Cancel
              </button>
              <button className={'btn ' + (dialog.options.danger ? 'danger' : 'primary')} autoFocus onClick={() => close(true)}>
                {dialog.options.confirmText || 'OK'}
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={'toast ' + t.kind}>
            {t.kind === 'error' ? <AlertTriangle size={18} /> : t.kind === 'success' ? <CheckCircle2 size={18} /> : <Info size={18} />}
            <div className="grow" style={{ whiteSpace: 'pre-wrap' }}>
              {t.text}
            </div>
            <button className="icon-btn" style={{ color: '#fff', padding: 0 }} onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}>
              <X size={16} />
            </button>
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
}

/** Loads data with an async loader and reloads whenever deps change. */
export function useLoad<T>(loader: () => Promise<T>, deps: React.DependencyList, initial: T): [T, () => void] {
  const [data, setData] = useState<T>(initial);
  const [tick, setTick] = useState(0);
  const app = useContext(AppContext);
  useEffect(() => {
    let alive = true;
    loader()
      .then((v) => {
        if (alive) setData(v);
      })
      .catch((e) => {
        if (alive && app) app.notify(errorMessage(e), 'error');
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps.concat([tick]));
  return [data, () => setTick((t) => t + 1)];
}
