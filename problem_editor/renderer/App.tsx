import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  FileText,
  GraduationCap,
  Home,
  Image as ImageIcon,
  LineChart,
  ListChecks,
  LogOut,
  Package,
  QrCode,
  Settings
, LucideIcon } from 'lucide-react';
import { AppSettings, Permission, ROLE_LABELS, User } from '../shared/domain';
import { api } from './lib/api';
import { AppProvider, NavParams, PageId, runBeforeLeave, useApp } from './lib/app';
import { errorMessage, initials } from './lib/format';
import { DashboardView } from './views/DashboardView';
import { CoursesView } from './views/CoursesView';
import { ContentEditorView } from './views/ContentEditorView';
import { QuestionBankView } from './views/QuestionBankView';
import { AssessmentsView } from './views/AssessmentsView';
import { PackagesView } from './views/PackagesView';
import { MediaView } from './views/MediaView';
import { LicensingView } from './views/LicensingView';
import { ReportsView } from './views/ReportsView';
import { SettingsView } from './views/SettingsView';

const NAV: Array<{ id: PageId; label: string; icon: LucideIcon; permission: Permission | null }> = [
  { id: 'dashboard', label: 'Dashboard', icon: Home, permission: null },
  { id: 'courses', label: 'Courses', icon: BookOpen, permission: 'content' },
  { id: 'content', label: 'Content Editor', icon: FileText, permission: 'content' },
  { id: 'questions', label: 'Question Bank', icon: ListChecks, permission: 'questions' },
  { id: 'assessments', label: 'Assessments', icon: BarChart3, permission: 'assessments' },
  { id: 'packages', label: 'Package & Export', icon: Package, permission: 'packages' },
  { id: 'media', label: 'Media & Files', icon: ImageIcon, permission: 'media' },
  { id: 'licensing', label: 'Licensing (QR)', icon: QrCode, permission: 'licenses' },
  { id: 'reports', label: 'Reports', icon: LineChart, permission: 'reports' },
  { id: 'settings', label: 'Settings', icon: Settings, permission: null }
];

class ErrorBoundary extends React.Component<{ children: React.ReactNode; resetKey: string }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: Error) {
    return { error: e.message || String(e) };
  }
  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }
  render() {
    if (this.state.error)
      return (
        <div className="page">
          <div className="alert error" data-error-boundary>
            This screen failed to display: {this.state.error}
          </div>
        </div>
      );
    return this.props.children;
  }
}

function Sidebar() {
  const app = useApp();
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-logo">
          <GraduationCap size={28} />
        </div>
        <div>
          <div className="brand-title">Problem Editor</div>
          <div className="brand-sub">Course Authoring Studio</div>
        </div>
      </div>
      <nav className="nav">
        {NAV.filter((n) => !n.permission || app.can(n.permission)).map((n) => {
          const Icon = n.icon;
          return (
            <button key={n.id} className={'nav-item' + (app.page === n.id ? ' active' : '')} onClick={() => app.navigate(n.id, { courseId: app.courseId })}>
              <Icon size={21} />
              {n.label}
            </button>
          );
        })}
      </nav>
      <div className="sidebar-user">
        <div className="avatar">{initials(app.user.displayName)}</div>
        <div className="who">
          <div className="ellipsis" style={{ fontWeight: 600 }}>
            {app.user.displayName}
          </div>
          <div className="role">{ROLE_LABELS[app.user.role]}</div>
        </div>
        <button className="icon-btn-dark" title="Sign out" onClick={app.logout}>
          <LogOut size={16} />
        </button>
      </div>
    </aside>
  );
}

function Shell() {
  const app = useApp();
  useEffect(() => {
    if (!app.settings.autoSaveEnabled) return;
    const t = setInterval(() => api.app.save().catch(() => undefined), Math.max(1, app.settings.autoSaveMinutes) * 60000);
    return () => clearInterval(t);
  }, [app.settings.autoSaveEnabled, app.settings.autoSaveMinutes]);
  const views: Record<PageId, React.ReactNode> = {
    dashboard: <DashboardView />,
    courses: <CoursesView />,
    content: <ContentEditorView />,
    questions: <QuestionBankView />,
    assessments: <AssessmentsView />,
    packages: <PackagesView />,
    media: <MediaView />,
    licensing: <LicensingView />,
    reports: <ReportsView />,
    settings: <SettingsView />
  };
  return (
    <div className="shell">
      <Sidebar />
      <main className="main">
        <ErrorBoundary resetKey={app.page}>{views[app.page]}</ErrorBoundary>
      </main>
    </div>
  );
}

function AuthScreen(props: { setup: boolean; onDone: (u: User) => Promise<void> }) {
  const [username, setUsername] = useState(props.setup ? 'admin' : '');
  const [displayName, setDisplayName] = useState('Administrator');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (props.setup && password !== password2) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      // Awaited so a failure while loading the settings is shown instead of being lost.
      await props.onDone(props.setup ? await api.auth.setup(username, displayName, password) : await api.auth.login(username, password));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <div className="login-screen">
      <form className="login-card" onSubmit={submit}>
        <div className="brand">
          <div className="brand-logo" style={{ color: '#fff' }}>
            <GraduationCap size={28} />
          </div>
          <div>
            <div className="brand-title">Problem Editor</div>
            <div className="brand-sub muted">Self-Learning Support Program</div>
          </div>
        </div>
        <h2 style={{ fontSize: 20, marginBottom: 4 }}>{props.setup ? 'Create the administrator account' : 'Sign in'}</h2>
        <div className="muted small mb">
          {props.setup ? 'This is the first start. The administrator manages users, licenses and settings.' : 'Use your editor account.'}
        </div>
        <div className="col" style={{ gap: 12 }}>
          <div className="field">
            <label>Username</label>
            <input className="input" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
          </div>
          {props.setup && (
            <div className="field">
              <label>Display name</label>
              <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            </div>
          )}
          <div className="field">
            <label>Password</label>
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={props.setup ? 'new-password' : 'current-password'} />
          </div>
          {props.setup && (
            <div className="field">
              <label>Repeat password</label>
              <input className="input" type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" />
              <div className="muted small">At least 8 characters with letters and digits.</div>
            </div>
          )}
          {error && <div className="alert error">{error}</div>}
          <button className="btn primary lg block" disabled={busy || !username || !password}>
            {props.setup ? 'Create account' : 'Sign in'}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function App() {
  const [state, setState] = useState<{ loading: boolean; needsSetup: boolean; user: User | null; settings: AppSettings | null; page: PageId; params: NavParams; error: string }>({
    loading: true,
    needsSetup: false,
    user: null,
    settings: null,
    page: 'dashboard',
    params: {},
    error: ''
  });

  const enter = useCallback(async (user: User) => {
    const [settings, prefs] = await Promise.all([api.settings.get(), api.settings.prefs()]);
    const last = settings.restoreLastSession && prefs.lastSession ? prefs.lastSession : null;
    const page = last && NAV.some((n) => n.id === last.page) ? (last.page as PageId) : 'dashboard';
    setState({ loading: false, needsSetup: false, user, settings, page, params: last ? { courseId: last.courseId, sectionId: last.sectionId } : {}, error: '' });
  }, []);

  useEffect(() => {
    api.auth
      .status()
      .then((s) => (s.user ? enter(s.user) : setState((x) => Object.assign({}, x, { loading: false, needsSetup: s.needsSetup }))))
      .catch((e) => setState((x) => Object.assign({}, x, { loading: false, error: errorMessage(e) })));
  }, [enter]);

  const logout = useCallback(() => {
    // Write pending autosaves (Content Editor) while the session is still valid;
    // otherwise they would be rejected after sign-out and the last edits lost.
    runBeforeLeave()
      .then(() => api.auth.logout())
      .catch(() => undefined)
      .then(() => setState((x) => Object.assign({}, x, { user: null, settings: null })));
  }, []);

  if (state.loading) return <div className="login-screen" />;
  if (state.error) return <div className="page"><div className="alert error">{state.error}</div></div>;
  if (!state.user || !state.settings) return <AuthScreen setup={state.needsSetup} onDone={(u) => enter(u)} />;
  return (
    <AppProvider user={state.user} initialSettings={state.settings} initialPage={state.page} initialParams={state.params} onLogout={logout}>
      <Shell />
    </AppProvider>
  );
}
