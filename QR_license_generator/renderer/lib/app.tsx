/**
 * Application context: signed-in administrator and permissions, settings,
 * page navigation, translations, notifications and confirm/prompt dialogs.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { AdminUser, GeneratorSettings, Permission } from '../../shared/generator';
import { errorMessage, setDateTimeFormat } from './format';
import { translate } from './i18n';

export type PageId = 'dashboard' | 'generate' | 'licenses' | 'courses' | 'students' | 'reports' | 'settings' | 'about';

export interface NavParams {
  packageId?: string | null;
  licenseId?: string | null;
  studentId?: string | null;
  tab?: string | null;
  /** Purchase request text to process on the Generate License page. */
  request?: string | null;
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

export interface AppContextValue {
  user: AdminUser;
  setUser: (u: AdminUser) => void;
  can: (p: Permission) => boolean;
  settings: GeneratorSettings;
  setSettings: (s: GeneratorSettings) => void;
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
  /** Pages can block navigation (e.g. with unsaved changes). */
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

/** Applies the light/dark theme. */
export function applyTheme(mode: string): void {
  document.body.classList.toggle('theme-dark', mode === 'dark');
}

type DialogState =
  | { type: 'confirm'; options: ConfirmOptions; resolve: (v: boolean) => void }
  | { type: 'prompt'; options: PromptOptions; resolve: (v: string | null) => void }
  | null;

export function AppProvider(props: {
  user: AdminUser;
  permissions: Permission[];
  initialSettings: GeneratorSettings;
  initialPage: PageId;
  initialParams: NavParams;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const [user, setUser] = useState(props.user);
  const [settings, setSettings] = useState(props.initialSettings);
  const [page, setPage] = useState<PageId>(props.initialPage);
  const [params, setParams] = useState<NavParams>(props.initialParams);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [promptValue, setPromptValue] = useState('');
  const [version, setVersion] = useState(0);
  const toastId = useRef(0);
  const guard = useRef<((next: PageId) => Promise<boolean>) | null>(null);

  useEffect(() => {
    applyTheme(settings.theme);
  }, [settings.theme]);
  setDateTimeFormat(settings.dateFormat, settings.timeFormat);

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
        // null / false: a file dialog was cancelled, nothing happened.
        if (success && result !== null && (result as unknown) !== false) notify(t(success), 'success');
        return result;
      } catch (e) {
        notify(errorMessage(e), 'error');
        return undefined;
      }
    },
    [notify, t]
  );

  const navigate = useCallback((next: PageId, p: NavParams = {}) => {
    const go = () => {
      setPage(next);
      setParams(p);
    };
    if (guard.current) {
      guard.current(next).then((ok) => {
        if (ok) {
          guard.current = null;
          go();
        }
      });
    } else go();
  }, []);

  useEffect(() => {
    window.__lgNavigate = (p: string, prm?: Record<string, unknown>) => navigate(p as PageId, (prm || {}) as NavParams);
    return () => {
      window.__lgNavigate = undefined;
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
      user,
      setUser,
      can: (p: Permission) => props.permissions.indexOf(p) >= 0,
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
      logout: props.onLogout,
      version,
      bump: () => setVersion((v) => v + 1),
      setNavigationGuard: (g) => {
        guard.current = g;
      }
    }),
    [user, props.permissions, settings, t, page, params, navigate, notify, run, confirm, prompt, props.onLogout, version]
  );

  useEffect(() => {
    if (!dialog || dialog.type !== 'confirm') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dialog.resolve(false);
        setDialog(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog]);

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
        <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && closeDialog(dialog.type === 'confirm' ? false : null)}>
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
                      if (e.key === 'Escape') closeDialog(null);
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
