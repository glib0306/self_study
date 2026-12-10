/**
 * Account: password change, face sign-in setup/removal, and the teacher
 * accounts of this computer.
 */
import React, { useState } from 'react';
import { KeyRound, ScanFace, Trash2, UserCog, UserPlus, Users } from 'lucide-react';
import { TeacherAccount } from '../../shared/domain';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatDateTime } from '../lib/format';
import { FaceEnrollDialog } from '../components/FaceEnroll';
import { Badge, Card, PageHeader } from '../components/ui';

export function AccountView() {
  const app = useApp();
  const me = app.user;
  const [enroll, setEnroll] = useState(false);
  const [pw, setPw] = useState({ current: '', next: '', repeat: '' });
  const [add, setAdd] = useState({ displayName: '', username: '', password: '' });
  const [teachers, reload] = useLoad(() => api.auth.teachers(), [me.hasFace], [] as TeacherAccount[]);

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw.next !== pw.repeat) return app.notify('The new passwords do not match.', 'error');
    const ok = await app.run(() => api.auth.changePassword(pw.current, pw.next).then(() => true), 'Password changed.');
    if (ok) setPw({ current: '', next: '', repeat: '' });
  };

  const removeFace = async () => {
    if (!(await app.confirm({ title: 'Delete face data', message: 'Delete your face template from this computer? You then sign in with your password.', confirmText: 'Delete', danger: true }))) return;
    const a = await app.run(() => api.auth.removeFace(), 'Face data deleted.');
    if (a) app.setUser(a);
  };

  const addTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    const a = await app.run(() => api.auth.addTeacher(add));
    if (a) {
      app.notify('Teacher account "' + a.username + '" created.', 'success');
      setAdd({ displayName: '', username: '', password: '' });
      reload();
    }
  };

  const removeTeacher = async (t: TeacherAccount) => {
    if (!(await app.confirm({ title: 'Delete teacher account', message: 'Delete the account "' + t.username + '" (' + t.displayName + ')? The imported results stay.', confirmText: 'Delete', danger: true }))) return;
    await app.run(() => api.auth.removeTeacher(t.id), 'Account deleted.');
    reload();
  };

  return (
    <div className="page">
      <PageHeader icon={UserCog} title="Account" subtitle={'Signed in as ' + me.displayName + ' (' + me.username + ')'} />
      <div className="split mb" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Card title="Face sign-in" icon={ScanFace}>
          {me.hasFace ? (
            <div className="col">
              <div className="alert ok" data-testid="face-status">
                <ScanFace size={16} /> Face sign-in is set up (since {formatDateTime(me.faceConsentAt)}).
              </div>
              <div className="row">
                <button className="btn" onClick={() => setEnroll(true)}>
                  <ScanFace size={16} /> Set up again
                </button>
                <button className="btn danger" onClick={removeFace}>
                  <Trash2 size={16} /> Delete face data
                </button>
              </div>
            </div>
          ) : (
            <div className="col">
              <div className="muted small" data-testid="face-status">
                Face sign-in is not set up. The camera picture is analysed on this computer only; just an encrypted face template is stored.
              </div>
              <button className="btn primary" onClick={() => setEnroll(true)} data-testid="enroll-face" style={{ alignSelf: 'flex-start' }}>
                <ScanFace size={16} /> Set up face sign-in
              </button>
            </div>
          )}
        </Card>
        <Card title="Change password" icon={KeyRound}>
          <form className="col" style={{ gap: 10 }} onSubmit={changePassword}>
            <input className="input" type="password" placeholder="Current password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" />
            <input className="input" type="password" placeholder="New password (8+ characters, letters and digits)" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" />
            <input className="input" type="password" placeholder="Repeat new password" value={pw.repeat} onChange={(e) => setPw({ ...pw, repeat: e.target.value })} autoComplete="new-password" />
            <button className="btn primary" disabled={!pw.current || !pw.next || !pw.repeat} style={{ alignSelf: 'flex-start' }}>
              <KeyRound size={16} /> Change password
            </button>
          </form>
        </Card>
      </div>
      <div className="split" style={{ gridTemplateColumns: '1.4fr 1fr' }}>
        <Card title="Teachers on this computer" icon={Users}>
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Username</th>
                <th>Face</th>
                <th>Last sign-in</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {teachers.map((t) => (
                <tr key={t.id}>
                  <td style={{ fontWeight: 600 }}>{t.displayName}</td>
                  <td className="mono small">{t.username}</td>
                  <td>{t.hasFace ? <Badge color="green">Set up</Badge> : <Badge color="gray">No</Badge>}</td>
                  <td className="small muted">{formatDateTime(t.lastLoginAt)}</td>
                  <td className="right">
                    {t.id !== me.id && (
                      <button className="icon-btn" title="Delete account" onClick={() => removeTeacher(t)}>
                        <Trash2 size={16} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Add a teacher" icon={UserPlus}>
          <form className="col" style={{ gap: 10 }} onSubmit={addTeacher}>
            <input className="input" placeholder="Name" value={add.displayName} onChange={(e) => setAdd({ ...add, displayName: e.target.value })} />
            <input className="input" placeholder="Username" value={add.username} onChange={(e) => setAdd({ ...add, username: e.target.value })} />
            <input className="input" type="password" placeholder="Initial password" value={add.password} onChange={(e) => setAdd({ ...add, password: e.target.value })} autoComplete="new-password" />
            <button className="btn primary" disabled={!add.displayName.trim() || !add.username.trim() || !add.password} style={{ alignSelf: 'flex-start' }}>
              <UserPlus size={16} /> Create account
            </button>
          </form>
        </Card>
      </div>
      {enroll && (
        <FaceEnrollDialog
          onClose={() => setEnroll(false)}
          onDone={(a) => {
            setEnroll(false);
            app.setUser(a);
            app.notify('Face sign-in is set up.', 'success');
          }}
        />
      )}
    </div>
  );
}
