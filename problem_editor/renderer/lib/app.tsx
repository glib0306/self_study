/**
 * Application context: signed-in user, settings, page navigation, the course
 * selected across pages, notifications and modal confirm/prompt dialogs.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { AppSettings, Permission, ROLE_PERMISSIONS, User } from '../../shared/domain';
import { api } from './api';
import { errorMessage } from './format';
import { setUiLanguage } from './i18n';

export type PageId = 'courses' | 'content' | 'questions' | 'assessments' | 'packages' | 'media' | 'settings';

export interface NavParams {
  courseId?: string | null;
  sectionId?: string | null;
  questionId?: string | null;
  packageId?: string | null;
  assessmentId?: string | null;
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
}

interface AppContextValue {
  user: User;
  settings: AppSettings;
  setSettings: (s: AppSettings) => void;
  can: (p: Permission) => boolean;
  page: PageId;
  params: NavParams;
  navigate: (page: PageId, params?: NavParams) => void;
  courseId: string | null;
  setCourseId: (id: string | null) => void;
  notify: (text: string, kind?: Toast['kind']) => void;
  /** Runs an async action and reports failures as an error toast. */
  run: <T>(action: () => Promise<T>, success?: string) => Promise<T | undefined>;
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  prompt: (o: PromptOptions) => Promise<string | null>;
  logout: () => void;
  /** Incremented whenever data changes that several pages show. */
  version: number;
  bump: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('AppContext missing');
  return ctx;
}

type DialogState =
  | { type: 'confirm'; options: ConfirmOptions; resolve: (v: boolean) => void }
  | { type: 'prompt'; options: PromptOptions; resolve: (v: string | null) => void }
  | null;

export function AppProvider(props: {
  user: User;
  initialSettings: AppSettings;
  initialPage: PageId;
  initialParams: NavParams;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const [settings, setSettings] = useState(props.initialSettings);
  const [page, setPage] = useState<PageId>(props.initialPage);
  const [params, setParams] = useState<NavParams>(props.initialParams);
  const [courseId, setCourseIdState] = useState<string | null>(props.initialParams.courseId || null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [promptValue, setPromptValue] = useState('');
  const [version, setVersion] = useState(0);
  const toastId = useRef(0);

  useEffect(() => {
    document.body.classList.toggle('theme-dark', settings.theme === 'dark');
  }, [settings.theme]);

  useEffect(() => setUiLanguage(settings.uiLanguage === 'zh-CN' ? 'zh-CN' : 'en'), [settings.uiLanguage]);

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

  // The current page, read by callbacks that must not change identity on navigation.
  const pageRef = useRef(page);
  pageRef.current = page;

  const setCourseId = useCallback((id: string | null) => {
    setCourseIdState(id);
    // Remember the page the user is on (not always the dashboard), so "reopen the last page" works.
    api.settings.setLastSession(pageRef.current, id, null).catch(() => undefined);
  }, []);

  const navigate = useCallback(
    (next: PageId, p: NavParams = {}) => {
      setPage(next);
      setParams(p);
      if (p.courseId) setCourseIdState(p.courseId);
      api.settings.setLastSession(next, p.courseId || courseId, p.sectionId || null).catch(() => undefined);
    },
    [courseId]
  );

  useEffect(() => {
    window.__peNavigate = (p: string) => navigate(p as PageId);
    return () => {
      window.__peNavigate = undefined;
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
      user: props.user,
      settings,
      setSettings,
      can: (p: Permission) => ROLE_PERMISSIONS[props.user.role].indexOf(p) >= 0,
      page,
      params,
      navigate,
      courseId,
      setCourseId,
      notify,
      run,
      confirm,
      prompt,
      logout: props.onLogout,
      version,
      bump: () => setVersion((v) => v + 1)
    }),
    [props.user, settings, page, params, navigate, courseId, setCourseId, notify, run, confirm, prompt, props.onLogout, version]
  );

  const closeDialog = (result: boolean | string | null) => {
    if (!dialog) return;
    if (dialog.type === 'confirm') dialog.resolve(result === true);
    else dialog.resolve(typeof result === 'string' ? result : null);
    setDialog(null);
  };
  const closeRef = useRef(closeDialog);
  closeRef.current = closeDialog;

  // Escape cancels the confirm/prompt dialog (the prompt input handles its own keys).
  useEffect(() => {
    if (!dialog || dialog.type !== 'confirm') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [dialog]);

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
                  <label>{dialog.options.label}</label>
                  <input
                    className="input"
                    autoFocus
                    value={promptValue}
                    placeholder={dialog.options.placeholder}
                    onChange={(e) => setPromptValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && promptValue.trim()) closeDialog(promptValue.trim());
                      if (e.key === 'Escape') {
                        e.preventDefault(); // keeps a dialog underneath open
                        closeDialog(null);
                      }
                    }}
                  />
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => closeDialog(dialog.type === 'confirm' ? false : null)}>
                Cancel
              </button>
              {dialog.type === 'confirm' ? (
                <button className={'btn ' + (dialog.options.danger ? 'danger' : 'primary')} autoFocus onClick={() => closeDialog(true)}>
                  {dialog.options.confirmText || 'OK'}
                </button>
              ) : (
                <button className="btn primary" disabled={!promptValue.trim()} onClick={() => closeDialog(promptValue.trim())}>
                  {dialog.options.confirmText || 'OK'}
                </button>
              )}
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

const beforeLeave = new Set<() => Promise<void>>();

/** Registers work (e.g. pending autosaves) that must finish before the user signs out. */
export function onBeforeLeave(fn: () => Promise<void>): () => void {
  beforeLeave.add(fn);
  return () => {
    beforeLeave.delete(fn);
  };
}

/** Runs every registered before-leave handler; failures are reported by the handlers themselves. */
export async function runBeforeLeave(): Promise<void> {
  for (const fn of Array.from(beforeLeave)) await fn().catch(() => undefined);
}

/** Loads data with an async loader and reloads whenever deps change. */
export function useLoad<T>(loader: () => Promise<T>, deps: React.DependencyList, initial: T): [T, () => void, boolean, React.Dispatch<React.SetStateAction<T>>] {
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
  return [data, () => setTick((t) => t + 1), loading, setData];
}
