/**
 * Application context: signed-in student, settings, page navigation,
 * translations, notifications and modal confirm/prompt dialogs.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { BrowserSettings, StudentAccount, ThemeMode } from '../../shared/browser';
import { errorMessage } from './format';
import { translate } from './i18n';

export type PageId = 'home' | 'courses' | 'learning' | 'assessments' | 'results' | 'license' | 'downloads' | 'settings' | 'about';

export interface NavParams {
  courseId?: string | null;
  sectionId?: string | null;
  assessmentId?: string | null;
  attemptId?: string | null;
  tab?: string | null;
}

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

interface PromptOptions {
  title: string;
  label: string;
  initial?: string;
  placeholder?: string;
  confirmText?: string;
  password?: boolean;
  message?: string;
}

export type Translate = (text: string, params?: Record<string, string | number>) => string;

interface AppContextValue {
  student: StudentAccount;
  setStudent: (s: StudentAccount) => void;
  settings: BrowserSettings;
  setSettings: (s: BrowserSettings) => void;
  t: Translate;
  page: PageId;
  params: NavParams;
  navigate: (page: PageId, params?: NavParams) => void;
  notify: (text: string, kind?: Toast['kind']) => void;
  /** Runs an async action and reports failures as an error toast. */
  run: <T>(action: () => Promise<T>, success?: string) => Promise<T | undefined>;
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  prompt: (o: PromptOptions) => Promise<string | null>;
  logout: () => void;
  /** Incremented whenever data changes that several pages show. */
  version: number;
  bump: () => void;
  /** Incremented on every navigation, so navigating to the current page starts it afresh. */
  navCount: number;
  /** Pages can block navigation (e.g. during a timed examination). */
  setNavigationGuard: (guard: ((next: PageId) => Promise<boolean>) | null) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('AppContext missing');
  return ctx;
}

export function useOptionalApp(): AppContextValue | null {
  return useContext(AppContext);
}

/** Applies the light/dark theme; "auto" follows Windows. */
export function applyTheme(mode: ThemeMode): void {
  const dark = mode === 'dark' || (mode === 'auto' && typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.body.classList.toggle('theme-dark', !!dark);
}

type DialogState =
  | { type: 'confirm'; options: ConfirmOptions; resolve: (v: boolean) => void }
  | { type: 'prompt'; options: PromptOptions; resolve: (v: string | null) => void }
  | null;

export function AppProvider(props: {
  student: StudentAccount;
  initialSettings: BrowserSettings;
  initialPage: PageId;
  initialParams: NavParams;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const [student, setStudent] = useState(props.student);
  const [settings, setSettings] = useState(props.initialSettings);
  const [page, setPage] = useState<PageId>(props.initialPage);
  const [params, setParams] = useState<NavParams>(props.initialParams);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [promptValue, setPromptValue] = useState('');
  const [version, setVersion] = useState(0);
  const [navCount, setNavCount] = useState(0);
  const toastId = useRef(0);
  const guard = useRef<((next: PageId) => Promise<boolean>) | null>(null);

  useEffect(() => {
    applyTheme(settings.theme);
    if (settings.theme !== 'auto' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = () => applyTheme('auto');
    mq.addEventListener('change', listener);
    return () => mq.removeEventListener('change', listener);
  }, [settings.theme]);

  useEffect(() => {
    document.documentElement.lang = settings.language === 'zh-CN' ? 'zh-CN' : 'en';
  }, [settings.language]);

  const t = useCallback<Translate>((text, p) => translate(settings.language, text, p), [settings.language]);

  const notify = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    toastId.current += 1;
    const id = toastId.current;
    setToasts((all) => all.concat([{ id, kind, text }]));
    setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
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

  const navigate = useCallback((next: PageId, p: NavParams = {}) => {
    const go = () => {
      setPage(next);
      setParams(p);
      setNavCount((n) => n + 1);
    };
    if (guard.current) {
      guard.current(next)
        .catch(() => false)
        .then((ok) => {
          if (ok) {
            guard.current = null;
            go();
          }
        });
    } else go();
  }, []);

  /** Signing out also asks the page guard first (e.g. leaving a running assessment saves its answers). */
  const onLogout = props.onLogout;
  const logout = useCallback(() => {
    if (guard.current) {
      guard.current('home')
        .catch(() => false)
        .then((ok) => {
          if (ok) {
            guard.current = null;
            onLogout();
          }
        });
    } else onLogout();
  }, [onLogout]);

  useEffect(() => {
    window.__leNavigate = (p: string, prm?: Record<string, unknown>) => navigate(p as PageId, (prm || {}) as NavParams);
    return () => {
      window.__leNavigate = undefined;
    };
  }, [navigate]);

  const confirm = useCallback((options: ConfirmOptions) => new Promise<boolean>((resolve) => setDialog({ type: 'confirm', options, resolve })), []);
  const prompt = useCallback(
    (options: PromptOptions) =>
      new Promise<string | null>((resolve) => {
        setPromptValue(options.initial || '');
        setDialog({ type: 'prompt', options, resolve });
      }),
    []
  );

  const value = useMemo<AppContextValue>(
    () => ({
      student,
      setStudent,
      settings,
      setSettings,
      t,
      page,
      params,
      navigate,
      notify,
      run,
      confirm,
      prompt,
      logout,
      version,
      bump: () => setVersion((v) => v + 1),
      navCount,
      setNavigationGuard: (g) => {
        guard.current = g;
      }
    }),
    [student, settings, t, page, params, navigate, notify, run, confirm, prompt, logout, version, navCount]
  );

  const closeDialog = (result: boolean | string | null) => {
    if (!dialog) return;
    if (dialog.type === 'confirm') dialog.resolve(result === true);
    else dialog.resolve(typeof result === 'string' ? result : null);
    setDialog(null);
  };

  return (
    <AppContext.Provider value={value}>
      {props.children}
      {dialog && (
        <div
          className="overlay"
          onMouseDown={(e) => e.target === e.currentTarget && closeDialog(dialog.type === 'confirm' ? false : null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') closeDialog(dialog.type === 'confirm' ? false : null);
          }}
        >
          <div className="modal" role="dialog">
            <div className="modal-head">
              {dialog.type === 'confirm' && dialog.options.danger && <AlertTriangle size={20} color="#dc2626" />}
              {dialog.options.title}
            </div>
            <div className="modal-body">
              {dialog.type === 'confirm' ? (
                <div style={{ whiteSpace: 'pre-wrap' }}>{dialog.options.message}</div>
              ) : (
                <div className="field">
                  {dialog.options.message && <div className="muted small mb">{dialog.options.message}</div>}
                  <label>{dialog.options.label}</label>
                  <input
                    className="input"
                    autoFocus
                    type={dialog.options.password ? 'password' : 'text'}
                    value={promptValue}
                    placeholder={dialog.options.placeholder}
                    onChange={(e) => setPromptValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && promptValue.trim()) closeDialog(dialog.options.password ? promptValue : promptValue.trim());
                    }}
                  />
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => closeDialog(dialog.type === 'confirm' ? false : null)}>
                {t('Cancel')}
              </button>
              {dialog.type === 'confirm' ? (
                <button className={'btn ' + (dialog.options.danger ? 'danger' : 'primary')} autoFocus onClick={() => closeDialog(true)}>
                  {dialog.options.confirmText || t('OK')}
                </button>
              ) : (
                <button className="btn primary" disabled={!promptValue.trim()} onClick={() => closeDialog(dialog.options.password ? promptValue : promptValue.trim())}>
                  {dialog.options.confirmText || t('OK')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      <div className="toasts">
        {toasts.map((x) => (
          <div key={x.id} className={'toast ' + x.kind}>
            {x.kind === 'error' ? <AlertTriangle size={18} /> : x.kind === 'success' ? <CheckCircle2 size={18} /> : <Info size={18} />}
            <div className="grow" style={{ whiteSpace: 'pre-wrap' }}>
              {x.text}
            </div>
            <button className="icon-btn" style={{ color: '#fff', padding: 0 }} onClick={() => setToasts((all) => all.filter((y) => y.id !== x.id))}>
              <X size={16} />
            </button>
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
}

/** Loads data with an async loader and reloads whenever deps change. */
export function useLoad<T>(loader: () => Promise<T>, deps: React.DependencyList, initial: T): [T, () => void, boolean, (v: T) => void] {
  const [data, setData] = useState<T>(initial);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const app = useContext(AppContext);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    loader()
      .then((v) => {
        if (alive) setData(v);
      })
      .catch((e) => {
        if (alive && app) app.notify(errorMessage(e), 'error');
      })
      .then(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps.concat([tick]));
  return [data, () => setTick((x) => x + 1), loading, setData];
}
