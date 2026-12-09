/**
 * Application shell: sign-in gate, blue sidebar navigation and the pages.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, Home, Info, Layers, LogOut, LucideIcon, Package, QrCode, Settings, Users } from 'lucide-react';
import { AdminUser, GeneratorSettings, Permission, ROLE_LABELS } from '../shared/generator';
import { api } from './lib/api';
import { AppProvider, applyTheme, PageId, useApp } from './lib/app';
import { errorMessage, initials } from './lib/format';
import { translateMessage } from './lib/i18n';
import { LoginView } from './views/LoginView';
import { DashboardView } from './views/DashboardView';
import { GenerateView } from './views/GenerateView';
import { LicensesView } from './views/LicensesView';
import { CoursesView } from './views/CoursesView';
import { StudentsView } from './views/StudentsView';
import { ReportsView } from './views/ReportsView';
import { SettingsView } from './views/SettingsView';
import { AboutView } from './views/AboutView';
import { Spinner } from './components/ui';

const NAV: Array<{ id: PageId; label: string; icon: LucideIcon; permission?: Permission }> = [
  { id: 'dashboard', label: 'Dashboard', icon: Home },
  { id: 'generate', label: 'Generate License', icon: QrCode, permission: 'licenses' },
  { id: 'licenses', label: 'Manage Licenses', icon: Layers, permission: 'licenses' },
  { id: 'courses', label: 'Courses (.pau)', icon: Package },
  { id: 'students', label: 'Students & Devices', icon: Users, permission: 'students' },
  { id: 'reports', label: 'Reports', icon: BarChart3, permission: 'reports' },
  { id: 'settings', label: 'Settings', icon: Settings, permission: 'settings' },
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
      <nav className="nav" style={{ marginTop: 14 }}>
        {NAV.filter((n) => !n.permission || app.can(n.permission)).map((n) => {
          const Icon = n.icon;
          return (
            <button key={n.id} className={'nav-item' + (app.page === n.id ? ' active' : '')} onClick={() => app.navigate(n.id)} data-nav={n.id}>
              <Icon size={22} />
              <span>{t(n.label)}</span>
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
          <div className="role ellipsis">{t(ROLE_LABELS[app.user.role])}</div>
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
    dashboard: <DashboardView />,
    generate: <GenerateView />,
    licenses: <LicensesView />,
    courses: <CoursesView />,
    students: <StudentsView />,
    reports: <ReportsView />,
    settings: <SettingsView />,
    about: <AboutView />
  };
  return (
    <main className="main" data-page={app.page}>
      <ErrorBoundary resetKey={app.page}>{views[app.page]}</ErrorBoundary>
    </main>
  );
}

export default function App() {
  const [state, setState] = useState<{ user: AdminUser | null; settings: GeneratorSettings | null; permissions: Permission[] } | null>(null);
  const [appearance, setAppearance] = useState<{ theme: string; language: string; organizationName: string } | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.app
      .appearance()
      .then((a) => {
        setAppearance(a);
        applyTheme(a.theme);
      })
      .catch((e) => setError(errorMessage(e)));
    api.auth
      .status()
      .then(async (s) => {
        setNeedsSetup(s.needsSetup);
        setState(s.user ? { user: s.user, settings: await api.settings.get(), permissions: await api.auth.permissions() } : { user: null, settings: null, permissions: [] });
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  useEffect(load, [load]);

  const onLogin = useCallback(async (user: AdminUser) => {
    setState({ user, settings: await api.settings.get(), permissions: await api.auth.permissions() });
  }, []);

  const onLogout = useCallback(() => {
    api.auth
      .logout()
      .catch(() => undefined)
      .then(load);
  }, [load]);

  if (error) return <div className="alert error" style={{ margin: 30 }}>{error}</div>;
  if (!state || !appearance)
    return (
      <div className="login-screen">
        <Spinner />
      </div>
    );
  if (!state.user || !state.settings)
    return <LoginView onLogin={onLogin} needsSetup={needsSetup} t={(s, p) => translateMessage(appearance.language === 'zh-CN' ? 'zh-CN' : 'en', s, p)} organizationName={appearance.organizationName} />;
  return (
    <AppProvider key={state.user.id} user={state.user} permissions={state.permissions} initialSettings={state.settings} initialPage="dashboard" initialParams={{}} onLogout={onLogout}>
      <div className="shell">
        <Sidebar />
        <Pages />
      </div>
    </AppProvider>
  );
}
