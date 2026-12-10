import React, { useState } from 'react';
import {
  Archive,
  Globe,
  Info,
  KeyRound,
  Languages,
  Lock,
  Monitor,
  RotateCcw,
  Settings,
  ShieldCheck,
  UserPlus,
  Users,
  LucideIcon
} from 'lucide-react';
import { AppSettings, PERMISSION_LABELS, Permission, Preferences, ROLE_LABELS, ROLE_PERMISSIONS, Role, User } from '../../shared/domain';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatBytes, formatDateTime, relativeTime } from '../lib/format';
import { Badge, Card, Check, CommitInput, Empty, Modal, PageHeader } from '../components/ui';

type Section = 'general' | 'users' | 'organization' | 'application' | 'language' | 'backup' | 'about';

const SECTIONS: Array<{ id: Section; label: string; icon: LucideIcon; permission: Permission | null }> = [
  { id: 'general', label: 'General', icon: Settings, permission: 'settings' },
  { id: 'users', label: 'Users & Access', icon: Users, permission: 'users' },
  { id: 'organization', label: 'Organisation key', icon: KeyRound, permission: 'settings' },
  { id: 'application', label: 'Application', icon: Monitor, permission: null },
  { id: 'language', label: 'Language', icon: Languages, permission: 'settings' },
  { id: 'backup', label: 'Backup & Restore', icon: Archive, permission: 'backup' },
  { id: 'about', label: 'About', icon: Info, permission: null }
];

/**
 * Optional organisation escrow key from the QR License Number Generator.
 * Without it, courses can be imported by any generator (built-in product key).
 */
function OrganizationKeySettings() {
  const app = useApp();
  const [key, reload] = useLoad(() => api.packages.organizationKey(), [], null);
  return (
    <div>
      <div className="muted small" style={{ maxWidth: 720 }}>
        Every .pau package carries its content key, wrapped so that a QR License Number Generator can import the course and issue licenses. By default it is wrapped for the
        built-in product key, which every generator holds. Import your licensing office's organisation key (Settings &gt; License &gt; Organisation key in the generator) to
        wrap new packages only for your organisation: generators of other organisations then cannot import them. Packages built earlier keep their key.
      </div>
      <div className="form-grid mt" style={{ gridTemplateColumns: '220px minmax(0, 520px)' }}>
        <label>New packages are wrapped for</label>
        <div data-testid="org-key-status">
          {key ? (
            <>
              <Badge color="green">{key.name}</Badge>
              <div className="mono small muted" style={{ wordBreak: 'break-all', marginTop: 4 }}>
                {key.fingerprint}
              </div>
              <div className="small muted">Imported {formatDateTime(key.importedAt)}</div>
            </>
          ) : (
            <Badge color="gray">Any QR License Number Generator (product key)</Badge>
          )}
        </div>
        <label />
        <div className="row" style={{ gap: 8 }}>
          <button
            className="btn"
            data-testid="import-org-key"
            onClick={async () => {
              const k = await app.run(() => api.packages.importOrganizationKey());
              if (k) {
                app.notify('Organisation key "' + k.name + '" imported. New packages can only be imported by its generators.', 'success');
                reload();
              }
            }}
          >
            <KeyRound size={16} /> Import organisation key (.slsporg)
          </button>
          {key && (
            <button
              className="btn"
              data-testid="remove-org-key"
              onClick={async () => {
                if (await app.confirm({ title: 'Remove organisation key', message: 'New packages will be importable by any QR License Number Generator again. Continue?', confirmText: 'Remove' })) {
                  await app.run(() => api.packages.removeOrganizationKey(), 'Organisation key removed');
                  reload();
                }
              }}
            >
              Remove
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function SettingsView() {
  const app = useApp();
  const visible = SECTIONS.filter((s) => !s.permission || app.can(s.permission));
  const [section, setSection] = useState<Section>(visible[0].id);
  const s = app.settings;
  const canEdit = app.can('settings');
  const update = async (patch: Partial<AppSettings>) => {
    const next = await app.run(() => api.settings.update(patch), 'Settings saved');
    if (next) app.setSettings(next);
  };
  const current = SECTIONS.find((x) => x.id === section)!;

  return (
    <div className="page">
      <PageHeader icon={Settings} title="Settings" subtitle="Editor preferences, users and backup" />
      <div className="split" style={{ gridTemplateColumns: '250px minmax(0, 1fr)' }}>
        <Card style={{ padding: 10 }}>
          <div className="settings-nav">
            {visible.map((x) => {
              const Icon = x.icon;
              return (
                <button key={x.id} className={'tab' + (section === x.id ? ' active' : '')} onClick={() => setSection(x.id)}>
                  <Icon size={18} /> {x.label}
                </button>
              );
            })}
          </div>
        </Card>
        <Card title={current.label} icon={current.icon}>
          {section === 'general' && (
            <div className="form-grid" style={{ gridTemplateColumns: '220px minmax(0, 520px)' }}>
              <label>System name</label>
              <CommitInput value={s.systemName} onCommit={(systemName) => update({ systemName })} />
              <label>Organization</label>
              <CommitInput value={s.organization} onCommit={(organization) => update({ organization })} />
              <label>Auto save</label>
              <div className="row">
                <Check checked={s.autoSaveEnabled} onChange={(autoSaveEnabled) => update({ autoSaveEnabled })} label="Save the project every" />
                <select className="select" style={{ width: 110 }} value={s.autoSaveMinutes} disabled={!s.autoSaveEnabled} onChange={(e) => update({ autoSaveMinutes: Number(e.target.value) })}>
                  {[1, 2, 5, 10, 15, 30].map((m) => (
                    <option key={m} value={m}>
                      {m} min
                    </option>
                  ))}
                </select>
              </div>
              <label>Start-up</label>
              <Check checked={s.restoreLastSession} onChange={(restoreLastSession) => update({ restoreLastSession })} label="Reopen the last page and course" />
              <label>Welcome banner</label>
              <Check checked={s.showWelcome} onChange={(showWelcome) => update({ showWelcome })} label="Show on the dashboard" />
              <label>Code execution</label>
              <div className="row">
                <span className="small muted">Time limit</span>
                <select className="select" style={{ width: 110 }} value={s.codeTimeoutSeconds} onChange={(e) => update({ codeTimeoutSeconds: Number(e.target.value) })}>
                  {[5, 10, 20, 30, 60].map((m) => (
                    <option key={m} value={m}>
                      {m} s
                    </option>
                  ))}
                </select>
              </div>
              <label>Python interpreter</label>
              <CommitInput value={s.pythonPath} placeholder="Automatic (python on PATH)" onCommit={(pythonPath) => update({ pythonPath })} />
              <label>Java (JDK) home</label>
              <CommitInput value={s.javaHome} placeholder="Automatic (JAVA_HOME or PATH)" onCommit={(javaHome) => update({ javaHome })} />
              <label />
              <CodeEnvironment />
            </div>
          )}


          {section === 'users' && <UsersSettings />}
          {section === 'organization' && <OrganizationKeySettings />}
          {section === 'application' && <ApplicationSettings settings={s} canEdit={canEdit} update={update} />}

          {section === 'language' && (
            <div className="form-grid" style={{ gridTemplateColumns: '220px minmax(0, 520px)' }}>
              <label>Interface language</label>
              <select className="select" value={s.uiLanguage === 'zh-CN' ? 'zh-CN' : 'en'} disabled={!canEdit} onChange={(e) => update({ uiLanguage: e.target.value as 'en' | 'zh-CN' })} data-testid="ui-language" data-no-i18n>
                <option value="en">English</option>
                <option value="zh-CN">简体中文 (Chinese)</option>
              </select>
              <label>Default content language</label>
              <select className="select" value={s.contentLanguage === 'zh' ? 'zh' : 'en'} disabled={!canEdit} onChange={(e) => update({ contentLanguage: e.target.value })}>
                <option value="en">English</option>
                <option value="zh">Chinese</option>
              </select>
              <label />
              <div className="muted small">The interface language changes the editor's screens at once. The content language is stored with new courses and tells the Learning Browser how to present them.</div>
            </div>
          )}

          {section === 'backup' && <BackupSettings />}
          {section === 'about' && <About />}
        </Card>
      </div>
    </div>
  );
}

function CodeEnvironment() {
  const [env, reload] = useLoad(() => api.code.environment(), [], null as null | { python: string | null; java: boolean });
  if (!env) return <div />;
  return (
    <div className="row small">
      <Badge color={env.python ? 'green' : 'red'}>Python {env.python ? 'found' : 'not found'}</Badge>
      <Badge color={env.java ? 'green' : 'amber'}>Java {env.java ? 'found' : 'not found'}</Badge>
      <button className="btn sm ghost" onClick={reload}>
        Check again
      </button>
    </div>
  );
}



function UsersSettings() {
  const app = useApp();
  const [users, reload] = useLoad(() => api.users.list(), [], [] as User[]);
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const resetPassword = async (u: User) => {
    const pw = await app.prompt({ title: 'Reset password', label: 'New password for ' + u.username + ' (8+ characters, letters and digits)', confirmText: 'Reset' });
    if (pw) await app.run(() => api.users.resetPassword(u.id, pw), 'Password reset');
  };
  const remove = async (u: User) => {
    if (await app.confirm({ title: 'Delete user', message: 'Delete the account "' + u.username + '"?', confirmText: 'Delete', danger: true }))
      if (await app.run(() => api.users.remove(u.id).then(() => true), 'User deleted')) reload();
  };
  return (
    <div>
      <div className="row mb">
        <span className="grow muted small">Administrators have every permission; course creators author content but cannot manage licenses, settings or users.</span>
        <button className="btn primary" onClick={() => setEditing('new')}>
          <UserPlus size={16} /> Add User
        </button>
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>User</th>
            <th>Role</th>
            <th>Status</th>
            <th>Last sign-in</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>
                <b>{u.displayName}</b>
                <div className="muted small">{u.username}</div>
              </td>
              <td>
                <Badge color={u.role === 'administrator' ? 'purple' : 'blue'}>{ROLE_LABELS[u.role]}</Badge>
              </td>
              <td>
                <Badge color={u.status === 'active' ? 'green' : 'gray'}>{u.status === 'active' ? 'Active' : 'Disabled'}</Badge>
              </td>
              <td className="muted small">{u.lastLoginAt ? relativeTime(u.lastLoginAt) : 'Never'}</td>
              <td className="right">
                <button className="btn sm ghost" onClick={() => setEditing(u)}>
                  Edit
                </button>
                <button className="btn sm ghost" onClick={() => resetPassword(u)}>
                  Password
                </button>
                {u.id !== app.user.id && (
                  <button className="btn sm ghost" style={{ color: 'var(--red-600)' }} onClick={() => remove(u)}>
                    Delete
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="section-label mt">Role permissions</div>
      <table className="table">
        <thead>
          <tr>
            <th>Permission</th>
            {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
              <th key={r} style={{ textAlign: 'center' }}>
                {ROLE_LABELS[r]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(Object.keys(PERMISSION_LABELS) as Permission[]).map((p) => (
            <tr key={p}>
              <td>{PERMISSION_LABELS[p]}</td>
              {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
                <td key={r} style={{ textAlign: 'center' }}>
                  {ROLE_PERMISSIONS[r].indexOf(p) >= 0 ? <ShieldCheck size={17} color="#16a34a" /> : <span className="muted">—</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {editing && (
        <UserDialog
          user={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function UserDialog(props: { user: User | null; onClose: () => void; onSaved: () => void }) {
  const app = useApp();
  const u = props.user;
  const [username, setUsername] = useState(u ? u.username : '');
  const [displayName, setDisplayName] = useState(u ? u.displayName : '');
  const [role, setRole] = useState<Role>(u ? u.role : 'course_creator');
  const [status, setStatus] = useState(u ? u.status : 'active');
  const [password, setPassword] = useState('');
  const save = async () => {
    const ok = await app.run(
      () => (u ? api.users.update(u.id, displayName, role, status) : api.users.create(username, displayName, role, password)),
      u ? 'User updated' : 'User created'
    );
    if (ok) props.onSaved();
  };
  return (
    <Modal
      title={u ? 'Edit user' : 'Add user'}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label>Username</label>
        <input className="input" value={username} disabled={!!u} onChange={(e) => setUsername(e.target.value)} />
        <label>Display name</label>
        <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        <label>Role</label>
        <select className="select" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
        {u ? (
          <>
            <label>Status</label>
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value as User['status'])}>
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
            </select>
          </>
        ) : (
          <>
            <label>Password</label>
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </>
        )}
      </div>
    </Modal>
  );
}

function ApplicationSettings(props: { settings: AppSettings; canEdit: boolean; update: (p: Partial<AppSettings>) => void }) {
  const app = useApp();
  const s = props.settings;
  const [prefs, reload] = useLoad(() => api.settings.prefs(), [], null as Preferences | null);
  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [newPw2, setNewPw2] = useState('');
  const changePassword = async () => {
    if (newPw !== newPw2) return app.notify('The new passwords do not match.', 'error');
    if ((await app.run(() => api.auth.changePassword(oldPw, newPw).then(() => true), 'Password changed')) === true) {
      setOldPw('');
      setNewPw('');
      setNewPw2('');
    }
  };
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="form-grid" style={{ gridTemplateColumns: '220px minmax(0, 520px)' }}>
        <label>Theme</label>
        <div className="row">
          {(['light', 'dark'] as const).map((t) => (
            <label key={t} className={'radio-card' + (s.theme === t ? ' active' : '')} style={{ padding: '8px 14px', opacity: props.canEdit ? 1 : 0.6 }}>
              <input type="radio" disabled={!props.canEdit} checked={s.theme === t} onChange={() => props.update({ theme: t })} />
              {t === 'light' ? 'Light' : 'Dark'}
            </label>
          ))}
        </div>
        <label>Interface scale</label>
        <select className="select" disabled={!props.canEdit} value={s.uiScale} onChange={(e) => props.update({ uiScale: Number(e.target.value) })}>
          {[80, 90, 100, 110, 125, 150].map((z) => (
            <option key={z} value={z}>
              {z}%
            </option>
          ))}
        </select>
        <label>Graphics</label>
        <div>
          <Check
            checked={!!prefs && prefs.hardwareAcceleration}
            disabled={!props.canEdit}
            onChange={(v) => app.run(() => api.settings.setHardwareAcceleration(v), 'Takes effect after restarting the editor').then(reload)}
            label="Use hardware acceleration (turn off on old graphics drivers)"
          />
        </div>
      </div>
      <div>
        <div className="section-label">Change my password</div>
        <div className="grid cols-3" style={{ gap: 10, maxWidth: 760 }}>
          <input className="input" type="password" placeholder="Current password" value={oldPw} onChange={(e) => setOldPw(e.target.value)} autoComplete="current-password" />
          <input className="input" type="password" placeholder="New password" value={newPw} onChange={(e) => setNewPw(e.target.value)} autoComplete="new-password" />
          <input className="input" type="password" placeholder="Repeat new password" value={newPw2} onChange={(e) => setNewPw2(e.target.value)} autoComplete="new-password" />
        </div>
        <button className="btn mt" disabled={!oldPw || !newPw} onClick={changePassword}>
          <Lock size={15} /> Change password
        </button>
      </div>
    </div>
  );
}

function BackupSettings() {
  const app = useApp();
  const [backups, reload] = useLoad(() => api.maintenance.backups(), [], [] as Awaited<ReturnType<typeof api.maintenance.backups>>);
  const [busy, setBusy] = useState(false);
  const backupNow = async () => {
    setBusy(true);
    const b = await app.run(() => api.maintenance.backupNow(), 'Backup created');
    setBusy(false);
    if (b) reload();
  };
  const restore = async (file?: string) => {
    if (!(await app.confirm({ title: 'Restore backup', message: 'Replace ALL current data (courses, media, packages list, licenses, users) with the backup? The editor restarts to complete the restore.', confirmText: 'Restore', danger: true }))) return;
    await app.run(() => api.maintenance.restore(file));
  };
  return (
    <div>
      <div className="row mb">
        <span className="grow muted small">A backup contains the database, the media library and the publisher keys (still protected by this Windows account).</span>
        <button className="btn" onClick={() => restore()}>
          <RotateCcw size={16} /> Restore from file…
        </button>
        <button className="btn primary" onClick={backupNow} disabled={busy}>
          <Archive size={16} /> {busy ? 'Backing up…' : 'Back Up Now'}
        </button>
      </div>
      {backups.length === 0 ? (
        <Empty icon={Archive} title="No backups yet" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Backup</th>
              <th>Created</th>
              <th className="right">Size</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {backups.map((b) => (
              <tr key={b.file}>
                <td className="mono small">{b.file.split(/[\\/]/).pop()}</td>
                <td>{formatDateTime(b.createdAt)}</td>
                <td className="right">{formatBytes(b.sizeBytes)}</td>
                <td className="right">
                  <button className="btn sm ghost" onClick={() => app.run(() => api.app.openExternalPath(b.file))}>
                    Show
                  </button>
                  <button className="btn sm ghost" onClick={() => restore(b.file)}>
                    Restore
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}


function About() {
  const [info] = useLoad(() => api.app.info(), [], null as null | Awaited<ReturnType<typeof api.app.info>>);
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="row" style={{ gap: 16 }}>
        <div className="brand-logo" style={{ color: '#fff', width: 60, height: 60 }}>
          <Globe size={32} />
        </div>
        <div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>Problem Editor</div>
          <div className="muted">Self-Learning Support Program · Course Authoring Studio</div>
        </div>
      </div>
      {info && (
        <div className="kv" style={{ gridTemplateColumns: '170px 1fr', maxWidth: 760 }}>
          <div>Version</div>
          <div>{info.version}</div>
          <div>Electron / Chromium</div>
          <div>
            {info.electron} / {info.chrome}
          </div>
          <div>Node.js</div>
          <div>{info.node}</div>
          <div>Platform</div>
          <div>{info.platform}</div>
          <div>Data folder</div>
          <div className="mono small">{info.dataDirectory}</div>
          <div>Database</div>
          <div className="mono small">{info.databaseFile}</div>
          <div>Package format</div>
          <div>.pau v1 (AES-256-GCM, ECDSA P-256 signature)</div>
        </div>
      )}
    </div>
  );
}
