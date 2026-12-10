/**
 * Teacher sign-in: password or face recognition. On the first start the
 * screen creates the first teacher account instead (there are no default
 * credentials).
 */
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, KeyRound, LineChart, ScanFace, UserPlus } from 'lucide-react';
import { TeacherAccount } from '../../shared/domain';
import { api } from '../lib/api';
import { errorMessage } from '../lib/format';
import { faceDescriptor, FaceError, loadFaceApi } from '../lib/face';
import { Camera, CameraHandle } from '../components/Camera';
import { FaceConsentText, FaceEnrollDialog } from '../components/FaceEnroll';
import { Spinner } from '../components/ui';

const MAX_FACE_TRIES = 8;

function FaceSignIn(props: { onSuccess: (a: TeacherAccount) => void; onCancel: () => void }) {
  const cam = useRef<CameraHandle>(null);
  const [status, setStatus] = useState('Loading face recognition...');
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    loadFaceApi()
      .then(() => setStatus('Starting camera...'))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    (async () => {
      for (let tries = 0; alive && tries < MAX_FACE_TRIES; ) {
        const v = cam.current && cam.current.video();
        if (!v) return;
        try {
          setStatus('Looking for your face...');
          const s = await faceDescriptor(v);
          tries += 1;
          const account = await api.auth.faceLogin(s.descriptor);
          if (alive) props.onSuccess(account);
          return;
        } catch (e) {
          if (!(e instanceof FaceError)) tries += 1;
          const m = errorMessage(e);
          if (!alive) return;
          setStatus(m);
          if (/Too many|No teacher/.test(m)) return setError(m);
        }
        await new Promise((r) => setTimeout(r, 900));
      }
      if (alive) setError('Face not recognised. Try again or sign in with your password.');
    })();
    return () => {
      alive = false;
    };
  }, [ready, round]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <Camera ref={cam} height={260} onReady={() => setReady(true)} onError={setError} overlay={<div className="face-guide scanning" />} />
      <div className={'alert mt ' + (error ? 'error' : 'info')} data-testid="face-status">
        {!error && <Spinner />} {error || status}
      </div>
      <div className="row mt">
        <button className="btn" onClick={props.onCancel}>
          <ArrowLeft size={16} /> Use password
        </button>
        {error && ready && (
          <button
            className="btn primary"
            onClick={() => {
              setError(null);
              setRound((r) => r + 1);
            }}
          >
            Try again
          </button>
        )}
      </div>
    </div>
  );
}

export function LoginView(props: { needsSetup: boolean; faceEnrolled: boolean; onLogin: (a: TeacherAccount) => void }) {
  const [mode, setMode] = useState<'password' | 'face'>('password');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [setupFace, setSetupFace] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Signed in and now enrolling the face; the app opens when the dialog closes. */
  const [enrolling, setEnrolling] = useState<TeacherAccount | null>(null);
  const setup = props.needsSetup;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (setup && password !== confirm) throw new Error('The passwords do not match.');
      const account = setup ? await api.auth.setup({ username, displayName, password }) : await api.auth.login(username, password);
      if (setupFace && !account.hasFace) setEnrolling(account);
      else props.onLogin(account);
    } catch (err) {
      setError(errorMessage(err));
      if (!setup) setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-screen">
      <div className="login-card" data-testid="login-card">
        <div className="brand">
          <div className="brand-logo" style={{ color: '#fff' }}>
            <LineChart size={26} />
          </div>
          <div>
            <div className="brand-title">Teacher</div>
            <div className="brand-sub muted">Examination results and reports</div>
          </div>
        </div>
        {setup ? (
          <h2 className="login-title">
            <UserPlus size={22} /> Create your teacher account
          </h2>
        ) : (
          <div className="login-tabs">
            <button className={'tab' + (mode === 'password' ? ' active' : '')} onClick={() => setMode('password')} data-testid="tab-password">
              <KeyRound size={16} /> Password
            </button>
            <button
              className={'tab' + (mode === 'face' ? ' active' : '')}
              data-testid="tab-face"
              onClick={() => {
                setError(null);
                setMode('face');
              }}
            >
              <ScanFace size={16} /> Face recognition
            </button>
          </div>
        )}

        {!setup && mode === 'face' ? (
          props.faceEnrolled ? (
            <FaceSignIn onSuccess={props.onLogin} onCancel={() => setMode('password')} />
          ) : (
            <div className="alert info" data-testid="face-not-set-up">
              <ScanFace size={16} />
              <div>
                No teacher on this computer uses face sign-in yet. Sign in with your password once with &quot;Set up face sign-in after signing in&quot; ticked, or set it up later on the Account page.
              </div>
            </div>
          )
        ) : (
          <form className="col" style={{ gap: 12 }} onSubmit={submit}>
            {setup && <div className="muted small">This is the first start. The account you create here protects the students&apos; results on this computer.</div>}
            {setup && (
              <div className="field">
                <label>Your name</label>
                <input className="input" name="displayName" value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoFocus />
              </div>
            )}
            <div className="field">
              <label>Username</label>
              <input className="input" name="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus={!setup} />
            </div>
            <div className="field">
              <label>Password</label>
              <input className="input" name="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={setup ? 'new-password' : 'current-password'} />
            </div>
            {setup && (
              <div className="field">
                <label>Repeat password</label>
                <input className="input" name="confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
                <div className="muted small">At least 8 characters with letters and digits.</div>
              </div>
            )}
            <label className="check">
              <input type="checkbox" data-testid="setup-face" checked={setupFace} onChange={(e) => setSetupFace(e.target.checked)} />
              <span>Set up face sign-in after signing in</span>
            </label>
            {error && <div className="alert error">{error}</div>}
            <button className="btn primary lg block" type="submit" disabled={busy || !username.trim() || !password || (setup && (!displayName.trim() || !confirm))}>
              {busy ? <Spinner /> : setup ? <UserPlus size={18} /> : <KeyRound size={18} />}
              {setup ? 'Create account' : 'Sign in'}
            </button>
            {setup && (
              <details className="small">
                <summary>About face sign-in</summary>
                <FaceConsentText />
              </details>
            )}
          </form>
        )}
      </div>
      {enrolling && <FaceEnrollDialog onClose={() => props.onLogin(enrolling)} onDone={props.onLogin} />}
    </div>
  );
}
