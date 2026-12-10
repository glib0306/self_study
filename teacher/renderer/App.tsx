import React, { useCallback, useEffect, useState } from 'react';
import { LineChart, LogOut, LucideIcon, UserCog } from 'lucide-react';
import { TeacherAccount } from '../shared/domain';
import { api } from './lib/api';
import { AppProvider, PageId, useApp } from './lib/app';
import { errorMessage, initials } from './lib/format';
import { AccountView } from './views/AccountView';
import { LoginView } from './views/LoginView';
import { ReportsView } from './views/ReportsView';

const NAV: Array<{ id: PageId; label: string; icon: LucideIcon }> = [
  { id: 'reports', label: 'Reports', icon: LineChart },
  { id: 'account', label: 'Account', icon: UserCog }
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

function Shell() {
  const app = useApp();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo">
            <LineChart size={26} />
          </div>
          <div>
            <div className="brand-title">Teacher</div>
            <div className="brand-sub">Results & Reports</div>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((n) => {
            const Icon = n.icon;
            return (
              <button key={n.id} className={'nav-item' + (app.page === n.id ? ' active' : '')} onClick={() => app.navigate(n.id)}>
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
            <div className="role">Teacher</div>
          </div>
          <button className="icon-btn-dark" title="Sign out" onClick={app.logout} data-testid="logout">
            <LogOut size={16} />
          </button>
        </div>
      </aside>
      <main className="main">
        <ErrorBoundary resetKey={app.page}>{app.page === 'account' ? <AccountView /> : <ReportsView />}</ErrorBoundary>
      </main>
    </div>
  );
}

export default function App() {
  const [state, setState] = useState<{ loading: boolean; needsSetup: boolean; faceEnrolled: boolean; user: TeacherAccount | null; error: string }>({
    loading: true,
    needsSetup: false,
    faceEnrolled: false,
    user: null,
    error: ''
  });

  const refresh = useCallback(() => {
    Promise.all([api.auth.status(), api.auth.current()])
      .then(([s, user]) => setState({ loading: false, needsSetup: s.needsSetup, faceEnrolled: s.faceEnrolled, user, error: '' }))
      .catch((e) => setState((x) => Object.assign({}, x, { loading: false, error: errorMessage(e) })));
  }, []);
  useEffect(refresh, [refresh]);

  const logout = useCallback(() => {
    api.auth
      .logout()
      .catch(() => undefined)
      .then(refresh);
  }, [refresh]);

  if (state.loading) return <div className="login-screen" />;
  if (state.error)
    return (
      <div className="page">
        <div className="alert error">{state.error}</div>
      </div>
    );
  if (!state.user) return <LoginView needsSetup={state.needsSetup} faceEnrolled={state.faceEnrolled} onLogin={(user) => setState((x) => Object.assign({}, x, { user }))} />;
  return (
    <AppProvider key={state.user.id} user={state.user} onLogout={logout}>
      <Shell />
    </AppProvider>
  );
}
