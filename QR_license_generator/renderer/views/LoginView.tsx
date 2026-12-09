/**
 * Administrator sign-in, and creation of the first administrator on the
 * first start (SRS 10: secure authentication).
 */
import React, { useState } from 'react';
import { KeyRound, LogIn, QrCode, ShieldCheck, UserPlus } from 'lucide-react';
import { AdminUser } from '../../shared/generator';
import { api } from '../lib/api';
import { errorMessage } from '../lib/format';
import { Spinner } from '../components/ui';

export function LoginView(props: { onLogin: (u: AdminUser) => void; needsSetup: boolean; t: (s: string, p?: Record<string, string | number>) => string; organizationName: string }) {
  const t = props.t;
  const [username, setUsername] = useState(props.needsSetup ? 'admin' : '');
  const [displayName, setDisplayName] = useState('Administrator');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      if (props.needsSetup) {
        if (password !== confirm) throw new Error(t('The passwords do not match.'));
        props.onLogin(await api.auth.setup(username, displayName, password));
      } else props.onLogin(await api.auth.login(username, password));
    } catch (e) {
      setError(t(errorMessage(e)));
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-screen">
      <div className="login-hero">
        <div className="brand">
          <div className="brand-logo">
            <QrCode size={28} />
          </div>
          <div>
            <div className="brand-title">{t('QR License Number Generator')}</div>
            <div className="brand-sub">{props.organizationName}</div>
          </div>
        </div>
        <h1>{t('License Management for Learning Explorer')}</h1>
        <p>{t('Generate and manage QR course licenses for the Windows and Android Learning Browsers.')}</p>
      </div>
      <div className="login-card" data-testid="login-card">
        <h2 className="login-title">
          {props.needsSetup ? <UserPlus size={22} /> : <LogIn size={22} />}
          {props.needsSetup ? t('Create the administrator account') : t('Administrator sign-in')}
        </h2>
        {props.needsSetup && <div className="muted small mb">{t('This is the first start. The administrator manages keys, courses, licenses and other accounts.')}</div>}
        <form
          className="col"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {props.needsSetup && (
            <div className="field">
              <label>{t('Name')}</label>
              <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            </div>
          )}
          <div className="field">
            <label>{t('Username')}</label>
            <input className="input" name="username" value={username} autoFocus={!props.needsSetup} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
          </div>
          <div className="field">
            <label>{t('Password')}</label>
            <input className="input" name="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={props.needsSetup ? 'new-password' : 'current-password'} />
          </div>
          {props.needsSetup && (
            <>
              <div className="field">
                <label>{t('Confirm password')}</label>
                <input className="input" name="confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
              </div>
              <div className="small muted">{t('At least 8 characters with letters and digits.')}</div>
            </>
          )}
          {error && <div className="alert error">{error}</div>}
          <button className="btn primary lg block" type="submit" disabled={busy || !username || !password}>
            {busy ? <Spinner /> : props.needsSetup ? <ShieldCheck size={18} /> : <KeyRound size={18} />}
            {props.needsSetup ? t('Create account') : t('Sign in')}
          </button>
        </form>
      </div>
    </div>
  );
}
