/**
 * Application shell: sign-in gate, blue sidebar navigation and the pages.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, BookOpen, ClipboardCheck, Download, GraduationCap, Home, Info, LogOut, LucideIcon, MonitorPlay, QrCode, Settings } from 'lucide-react';
import { BrowserSettings, StudentAccount } from '../shared/browser';
import { api } from './lib/api';
import { AppProvider, applyTheme, PageId, useApp } from './lib/app';
import { errorMessage, initials } from './lib/format';
import { LoginView } from './views/LoginView';
import { HomeView } from './views/HomeView';
import { CoursesView } from './views/CoursesView';
import { LearningView } from './views/LearningView';
import { AssessmentsView } from './views/AssessmentsView';
import { ResultsView } from './views/ResultsView';
import { LicenseView } from './views/LicenseView';
import { DownloadsView } from './views/DownloadsView';
import { SettingsView } from './views/SettingsView';
import { AboutView } from './views/AboutView';
import { Spinner } from './components/ui';

const NAV: Array<{ id: PageId; label: string; icon: LucideIcon }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'courses', label: 'My Courses', icon: BookOpen },
  { id: 'learning', label: 'Learning', icon: MonitorPlay },
  { id: 'assessments', label: 'Assessments', icon: ClipboardCheck },
  { id: 'results', label: 'Results & Reports', icon: BarChart3 },
  { id: 'license', label: 'License (QR)', icon: QrCode },
  { id: 'downloads', label: 'Downloads', icon: Download },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'about', label: 'About', icon: Info }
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
  const t = app.t;
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-logo">
          <GraduationCap size={28} />
        </div>
        <div>
          <div className="brand-title">{app.settings.applicationName}</div>
          <div className="brand-sub">{t('Offline Learning Browser')}</div>
        </div>
      </div>
      <nav className="nav">
        {NAV.map((n) => {
          const Icon = n.icon;
          return (
            <button key={n.id} className={'nav-item' + (app.page === n.id ? ' active' : '')} onClick={() => app.navigate(n.id)} data-nav={n.id}>
              <Icon size={20} />
              <span>{t(n.label)}</span>
            </button>
          );
        })}
      </nav>
      <div className="sidebar-user">
        <div className="avatar">{initials(app.student.displayName)}</div>
        <div className="who">
          <div className="ellipsis" style={{ fontWeight: 600 }}>
            {app.student.displayName}
          </div>
          <div className="role ellipsis">@{app.student.username}</div>
        </div>
        <button className="icon-btn-dark" title={t('Sign out')} onClick={app.logout} data-testid="logout">
          <LogOut size={16} />
        </button>
      </div>
    </aside>
  );
}

function Pages() {
  const app = useApp();
  const views: Record<PageId, React.ReactNode> = {
    home: <HomeView />,
    courses: <CoursesView />,
    learning: <LearningView />,
    assessments: <AssessmentsView />,
    results: <ResultsView />,
    license: <LicenseView />,
    downloads: <DownloadsView />,
    settings: <SettingsView />,
    about: <AboutView />
  };
  return (
    <main className="main" data-page={app.page}>
      <ErrorBoundary resetKey={app.page + ':' + app.navCount}>
        <React.Fragment key={app.navCount}>{views[app.page]}</React.Fragment>
      </ErrorBoundary>
    </main>
  );
}

export default function App() {
  const [state, setState] = useState<{ student: StudentAccount | null; settings: BrowserSettings | null } | null>(null);
  const [appearance, setAppearance] = useState<{ theme: BrowserSettings['theme']; language: BrowserSettings['language']; applicationName: string; faceLoginEnabled: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAppearance = useCallback(() => {
    api.app
      .appearance()
      .then((a) => {
        setAppearance(a);
        applyTheme(a.theme);
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  useEffect(() => {
    loadAppearance();
    api.auth
      .current()
      .then(async (student) => setState({ student, settings: student ? await api.settings.get() : null }))
      .catch((e) => setError(errorMessage(e)));
  }, [loadAppearance]);

  const onLogin = useCallback((student: StudentAccount) => {
    api.settings
      .get()
      .then((settings) => setState({ student, settings }))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  const onLogout = useCallback(() => {
    api.auth
      .logout()
      .catch(() => undefined)
      .then(() => {
        setState({ student: null, settings: null });
        loadAppearance();
      });
  }, [loadAppearance]);

  if (error) return <div className="alert error" style={{ margin: 30 }}>{error}</div>;
  if (!state || !appearance)
    return (
      <div className="login-screen">
        <Spinner />
      </div>
    );
  if (!state.student || !state.settings)
    return <LoginView onLogin={onLogin} language={appearance.language} faceEnabled={appearance.faceLoginEnabled} applicationName={appearance.applicationName} />;
  const s = state.settings;
  return (
    <AppProvider key={state.student.id} student={state.student} initialSettings={s} initialPage={s.startWithHome ? 'home' : 'courses'} initialParams={{}} onLogout={onLogout}>
      <div className="shell">
        <Sidebar />
        <Pages />
      </div>
    </AppProvider>
  );
}
