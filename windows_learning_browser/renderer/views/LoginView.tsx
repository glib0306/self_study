/**
 * Student identification and sign-in (SRS 6.2): password or face recognition,
 * and registration of a new student account on this computer.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, GraduationCap, KeyRound, LogIn, ScanFace, UserPlus } from 'lucide-react';
import { StudentAccount, UiLanguage } from '../../shared/browser';
import { api } from '../lib/api';
import { errorMessage, initials } from '../lib/format';
import { faceDescriptor, FaceError, loadFaceApi } from '../lib/face';
import { translate } from '../lib/i18n';
import { Camera, CameraHandle } from '../components/Camera';
import { FaceConsentText, FaceEnrollDialog } from '../components/FaceEnroll';
import { Spinner } from '../components/ui';

type Mode = 'signin' | 'face' | 'register';

function FaceSignIn(props: { username: string | null; onSuccess: (a: StudentAccount) => void; onCancel: () => void; t: (s: string, p?: Record<string, string | number>) => string }) {
  const t = props.t;
  const cam = useRef<CameraHandle>(null);
  const [status, setStatus] = useState(t('Loading face recognition...'));
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const attempts = useRef(0);

  useEffect(() => {
    loadFaceApi()
      .then(() => setStatus(t('Starting camera...')))
      .catch((e) => setError(t(errorMessage(e))));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const loop = async () => {
      while (alive && attempts.current < 8) {
        const v = cam.current && cam.current.video();
        if (!v) break;
        try {
          setStatus(t('Looking for your face...'));
          const s = await faceDescriptor(v);
          attempts.current += 1;
          const account = await api.auth.faceLogin(props.username, s.descriptor);
          if (alive) props.onSuccess(account);
          return;
        } catch (e) {
          if (!(e instanceof FaceError)) attempts.current += 1;
          if (alive) setStatus(t(errorMessage(e)));
          if (/Too many|not set up|turned off|No account/.test(errorMessage(e))) {
            if (alive) setError(t(errorMessage(e)));
            return;
          }
        }
        await new Promise((r) => setTimeout(r, 900));
      }
      if (alive && attempts.current >= 8) setError(t('Face not recognised. Try again or sign in with your password.'));
    };
    loop();
    return () => {
      alive = false;
    };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <Camera ref={cam} height={260} onReady={() => setReady(true)} onError={(m) => setError(t(m))} overlay={<div className="face-guide scanning" />} />
      <div className={'alert mt ' + (error ? 'error' : 'info')}>
        {!error && <Spinner />} {error || status}
      </div>
      <div className="row mt">
        <button className="btn" onClick={props.onCancel}>
          <ArrowLeft size={16} /> {t('Use password')}
        </button>
        {error && (
          <button
            className="btn primary"
            onClick={() => {
              attempts.current = 0;
              setError(null);
              setReady(false);
              setTimeout(() => setReady(true), 50);
            }}
          >
            {t('Try again')}
          </button>
        )}
      </div>
    </div>
  );
}

export function LoginView(props: { onLogin: (a: StudentAccount) => void; language: UiLanguage; faceEnabled: boolean; applicationName: string }) {
  const t = (s: string, p?: Record<string, string | number>) => translate(props.language, s, p);
  const [accounts, setAccounts] = useState<StudentAccount[] | null>(null);
  const [mode, setMode] = useState<Mode>('signin');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [machineId, setMachineId] = useState('');
  /** Set up face sign-in right after the account is created or signed in with its password. */
  const [setupFace, setSetupFace] = useState(false);
  /** Account that is signed in and is now enrolling its face; the app opens when the dialog closes. */
  const [enrolling, setEnrolling] = useState<StudentAccount | null>(null);

  useEffect(() => {
    api.auth
      .accounts()
      .then((list) => {
        setAccounts(list);
        if (list.length === 0) setMode('register');
        else setUsername(list[0].username);
      })
      .catch((e) => setError(errorMessage(e)));
    api.app.info().then((i) => setMachineId(i.machineId)).catch(() => undefined);
  }, []);

  const selected = accounts ? accounts.find((a) => a.username.toLowerCase() === username.toLowerCase()) || null : null;

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      if (mode === 'register') {
        if (password !== confirm) throw new Error(t('The passwords do not match.'));
        const account = await api.auth.register({ username, displayName, password });
        if (setupFace && props.faceEnabled) setEnrolling(account);
        else props.onLogin(account);
      } else {
        const account = await api.auth.login(username, password);
        if (setupFace && props.faceEnabled && !account.hasFace) setEnrolling(account);
        else props.onLogin(account);
      }
    } catch (e) {
      setError(t(errorMessage(e)));
      // A wrong sign-in password is cleared; on registration the entries are kept so only the reported field needs fixing.
      if (mode !== 'register') setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-screen">
      <div className="login-hero">
        <div className="brand">
          <div className="brand-logo">
            <GraduationCap size={28} />
          </div>
          <div>
            <div className="brand-title">{props.applicationName}</div>
            <div className="brand-sub">{t('Offline Learning Browser')}</div>
          </div>
        </div>
        <h1>{t('Welcome to Learning Explorer')}</h1>
        <p>{t('Your Offline Learning Platform')}</p>
        {machineId && <div className="small" style={{ opacity: 0.75, marginTop: 18 }}>{t('Device ID')}: <span className="mono">{machineId}</span></div>}
      </div>
      <div className="login-card" data-testid="login-card">
        {accounts === null ? (
          <Spinner />
        ) : mode === 'face' ? (
          <>
            <h2 className="login-title">
              <ScanFace size={22} /> {t('Face sign-in')}
            </h2>
            {selected && <div className="muted mb">{selected.displayName}</div>}
            <FaceSignIn username={selected && selected.hasFace ? selected.username : null} onSuccess={props.onLogin} onCancel={() => setMode('signin')} t={t} />
          </>
        ) : (
          <>
            <h2 className="login-title">
              {mode === 'register' ? <UserPlus size={22} /> : <LogIn size={22} />}
              {mode === 'register' ? t('Create student account') : t('Student sign-in')}
            </h2>
            {mode === 'signin' && accounts.length > 0 && (
              <div className="account-list">
                {accounts.slice(0, 6).map((a) => (
                  <button key={a.id} className={'account-chip' + (selected && selected.id === a.id ? ' active' : '')} onClick={() => setUsername(a.username)}>
                    <span className="avatar sm">{initials(a.displayName)}</span>
                    <span className="ellipsis">{a.displayName}</span>
                    {a.hasFace && <ScanFace size={14} />}
                  </button>
                ))}
              </div>
            )}
            <form
              className="col"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              {mode === 'register' && (
                <div className="field">
                  <label>{t('Student name')}</label>
                  <input className="input" name="displayName" value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoFocus />
                </div>
              )}
              <div className="field">
                <label>{t('Username')}</label>
                <input className="input" name="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
              </div>
              <div className="field">
                <label>{t('Password')}</label>
                <input className="input" name="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus={mode === 'signin'} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} />
              </div>
              {mode === 'register' && (
                <>
                  <div className="field">
                    <label>{t('Confirm password')}</label>
                    <input className="input" name="confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
                  </div>
                  <div className="small muted">{t('At least 6 characters with letters and digits. Your learning score starts at 500 points.')}</div>
                  {props.faceEnabled && (
                    <label className="check">
                      <input type="checkbox" data-testid="register-face" checked={setupFace} onChange={(e) => setSetupFace(e.target.checked)} />
                      <span>{t('Set up face sign-in after creating the account')}</span>
                    </label>
                  )}
                </>
              )}
              {mode === 'signin' && setupFace && (
                <div className="alert info">
                  <ScanFace size={16} /> {t('Face sign-in is not set up for this account yet. Sign in with your password once; the face setup opens next.')}
                </div>
              )}
              {error && <div className="alert error">{error}</div>}
              <button className="btn primary lg block" type="submit" disabled={busy || !username.trim() || !password || (mode === 'register' && (!displayName.trim() || !confirm))}>
                {busy ? <Spinner /> : mode === 'register' ? <UserPlus size={18} /> : <KeyRound size={18} />}
                {mode === 'register' ? t('Create account') : t('Sign in')}
              </button>
            </form>
            {mode === 'signin' && props.faceEnabled && (
              <button
                className="btn block mt"
                data-testid="face-signin"
                onClick={() => {
                  setError(null);
                  // Accounts with a face template sign in by face; otherwise the face is set up after one password sign-in.
                  if ((selected && selected.hasFace) || (!selected && accounts.some((a) => a.hasFace))) {
                    setSetupFace(false);
                    setMode('face');
                  } else setSetupFace(true);
                }}
              >
                <ScanFace size={18} /> {t('Sign in with face recognition')}
              </button>
            )}
            <div className="login-switch">
              {mode === 'signin' ? (
                <button
                  className="link-btn"
                  onClick={() => {
                    setSetupFace(false);
                    setMode('register');
                  }}
                >
                  {t('New student? Create an account')}
                </button>
              ) : accounts.length > 0 ? (
                <button
                  className="link-btn"
                  onClick={() => {
                    setSetupFace(false);
                    setMode('signin');
                  }}
                >
                  {t('Already registered? Sign in')}
                </button>
              ) : null}
            </div>
            {mode === 'register' && props.faceEnabled && (
              <details className="mt small">
                <summary>{t('About face sign-in')}</summary>
                <FaceConsentText t={t} />
              </details>
            )}
          </>
        )}
      </div>
      {enrolling && <FaceEnrollDialog t={t} onClose={() => props.onLogin(enrolling)} onDone={(a) => props.onLogin(a)} />}
    </div>
  );
}
