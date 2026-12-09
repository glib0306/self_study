import React, { useState } from 'react';
import {
  Archive,
  FolderOpen,
  Globe,
  HardDrive,
  Info,
  KeyRound,
  Languages,
  Lock,
  Monitor,
  Package,
  QrCode,
  RotateCcw,
  ScrollText,
  Settings,
  ShieldCheck,
  UserPlus,
  Users,
  Wrench
, LucideIcon } from 'lucide-react';
import { AppSettings, PERMISSION_LABELS, Permission, Preferences, ROLE_LABELS, ROLE_PERMISSIONS, Role, StoragePaths, User } from '../../shared/domain';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatBytes, formatDateTime, relativeTime } from '../lib/format';
import { Badge, Card, Check, CommitInput, Empty, Modal, PageHeader } from '../components/ui';

type Section = 'general' | 'package' | 'licensing' | 'storage' | 'users' | 'application' | 'language' | 'backup' | 'logs' | 'about';

const SECTIONS: Array<{ id: Section; label: string; icon: LucideIcon; permission: Permission | null }> = [
  { id: 'general', label: 'General', icon: Settings, permission: 'settings' },
  { id: 'package', label: 'Package & Encryption', icon: Package, permission: 'settings' },
  { id: 'licensing', label: 'Licensing & QR', icon: QrCode, permission: 'settings' },
  { id: 'storage', label: 'Storage & Paths', icon: HardDrive, permission: null },
  { id: 'users', label: 'Users & Access', icon: Users, permission: 'users' },
  { id: 'application', label: 'Application', icon: Monitor, permission: null },
  { id: 'language', label: 'Language', icon: Languages, permission: 'settings' },
  { id: 'backup', label: 'Backup & Restore', icon: Archive, permission: 'backup' },
  { id: 'logs', label: 'Logs & Maintenance', icon: Wrench, permission: 'backup' },
  { id: 'about', label: 'About', icon: Info, permission: null }
];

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
      <PageHeader icon={Settings} title="Settings" subtitle="Configure the editor, packaging, licensing, storage, users and maintenance" />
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

          {section === 'package' && <PackageSettings settings={s} update={update} />}

          {section === 'licensing' && (
            <div className="form-grid" style={{ gridTemplateColumns: '220px minmax(0, 520px)' }}>
              <label>License number prefix</label>
              <CommitInput value={s.licensePrefix} onCommit={(v) => update({ licensePrefix: v.toUpperCase() })} />
              <label>Default validity</label>
              <select className="select" value={s.defaultValidityDays} onChange={(e) => update({ defaultValidityDays: Number(e.target.value) })}>
                <option value={0}>Permanent</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
                <option value={180}>180 days</option>
                <option value={365}>1 year</option>
                <option value={730}>2 years</option>
              </select>
              <label>QR error correction</label>
              <select className="select" value={s.qrErrorCorrection} onChange={(e) => update({ qrErrorCorrection: e.target.value as AppSettings['qrErrorCorrection'] })}>
                <option value="L">Low (7%) — smallest code</option>
                <option value="M">Medium (15%)</option>
                <option value="Q">Quartile (25%)</option>
                <option value="H">High (30%) — best for printing</option>
              </select>
              <label>License server key</label>
              <LicenseServerKey />
              <label>QR License Generator</label>
              <LinkGenerator />
              <label />
              <div className="alert info small">
                <Lock size={16} />
                <div>
                  Students activate a course by scanning its QR code only; they do not type the license number. The QR code is signed by the publisher and carries the
                  encrypted content key, bound to the course package, the student's machine (machine-bound licenses) and the validity date. The license number is the
                  reference for records, search and support. Older licenses that still need the number are reissued as QR-only when re-bound or extended.
                </div>
              </div>
            </div>
          )}

          {section === 'storage' && <StorageSettings canEdit={canEdit} quota={s.storageQuotaGb} update={update} />}
          {section === 'users' && <UsersSettings />}
          {section === 'application' && <ApplicationSettings settings={s} canEdit={canEdit} update={update} />}

          {section === 'language' && (
            <div className="form-grid" style={{ gridTemplateColumns: '220px minmax(0, 520px)' }}>
              <label>Interface language</label>
              <select className="select" value="en" disabled>
                <option value="en">English</option>
              </select>
              <label>Default content language</label>
              <select className="select" value={s.contentLanguage} onChange={(e) => update({ contentLanguage: e.target.value })}>
                {[
                  ['en', 'English'],
                  ['zh', 'Chinese'],
                  ['ko', 'Korean'],
                  ['ja', 'Japanese'],
                  ['ru', 'Russian'],
                  ['fr', 'French'],
                  ['de', 'German'],
                  ['es', 'Spanish']
                ].map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              <label />
              <div className="muted small">The content language is stored with new courses and tells the Learning Browser how to present them.</div>
            </div>
          )}

          {section === 'backup' && <BackupSettings />}
          {section === 'logs' && <LogsSettings />}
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

function PackageSettings(props: { settings: AppSettings; update: (p: Partial<AppSettings>) => void }) {
  const app = useApp();
  const s = props.settings;
  const [key] = useLoad(() => api.packages.publisherKey(), [], null as null | { fingerprint: string | null; available: boolean });
  return (
    <div className="form-grid" style={{ gridTemplateColumns: '220px minmax(0, 520px)' }}>
      <label>Encryption</label>
      <div>
        <b>AES-256-GCM</b> <span className="muted small">— a new random key for every package</span>
      </div>
      <label>Signature</label>
      <div>
        <b>ECDSA P-256 / SHA-256</b>
      </div>
      <label>Compression</label>
      <select className="select" value={s.compression} onChange={(e) => props.update({ compression: e.target.value as AppSettings['compression'] })}>
        <option value="none">None (fastest)</option>
        <option value="normal">Normal</option>
        <option value="maximum">Maximum (smallest)</option>
      </select>
      <label>Default authorization</label>
      <select className="select" value={s.defaultAuthMode} onChange={(e) => props.update({ defaultAuthMode: e.target.value as AppSettings['defaultAuthMode'] })}>
        <option value="qr_offline">QR code (offline)</option>
        <option value="license_server">License server</option>
      </select>
      <label>After build</label>
      <Check checked={s.verifyAfterBuild} onChange={(verifyAfterBuild) => props.update({ verifyAfterBuild })} label="Verify the package (decrypt and check every entry)" />
      <label>Publisher key</label>
      <div className="col" style={{ gap: 6 }}>
        <div className="mono small" style={{ wordBreak: 'break-all' }}>
          {key && key.fingerprint ? key.fingerprint : 'Created on the first package build'}
        </div>
        <div className="row">
          <button className="btn sm" disabled={!key || !key.fingerprint} onClick={() => app.run(() => api.packages.exportPublisherKey()).then((f) => f && app.notify('Saved to ' + f, 'success'))}>
            <KeyRound size={14} /> Export public key
          </button>
        </div>
        <div className="muted small">The Learning Browsers use this public key to check that packages and QR codes come from you. The private key is protected by Windows (DPAPI).</div>
      </div>
    </div>
  );
}

/**
 * Links a QR License Number Generator: signs an issuer certificate for its key
 * (the publisher key stays on this computer) and installs its escrow key.
 */
function LinkGenerator() {
  const app = useApp();
  const [years, setYears] = useState(3);
  const link = async () => {
    const r = await app.run(() => api.packages.linkGenerator({ validityYears: years }));
    if (r)
      app.notify(
        'Certificate for "' + r.name + '" saved' + (r.validUntil ? ' (valid until ' + r.validUntil.slice(0, 10) + ')' : '') + '. Import it in the generator under Settings > License.',
        'success'
      );
  };
  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="muted small">
        Open the generator's link request (.slspreq), then save the certificate (.slspcert) and import it in the generator. Build packages with the "license server" mode so
        their .paukey files can be imported there.
      </div>
      <div className="row" style={{ gap: 8 }}>
        <select className="select" style={{ maxWidth: 220 }} value={years} onChange={(e) => setYears(Number(e.target.value))}>
          <option value={1}>Valid for 1 year</option>
          <option value={3}>Valid for 3 years</option>
          <option value={5}>Valid for 5 years</option>
          <option value={0}>No end date</option>
        </select>
        <button className="btn sm" onClick={link}>
          <KeyRound size={14} /> Link generator...
        </button>
      </div>
    </div>
  );
}

function LicenseServerKey() {
  const app = useApp();
  const [fp, reload] = useLoad(() => api.packages.licenseServerKey(), [], null as string | null);
  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="mono small" style={{ wordBreak: 'break-all' }}>
        {fp || 'Not imported (only needed for the license server mode)'}
      </div>
      <div>
        <button className="btn sm" onClick={() => app.run(() => api.packages.importLicenseServerKey(), 'Key imported').then(reload)}>
          <KeyRound size={14} /> Import public key (.pem)
        </button>
      </div>
    </div>
  );
}

function StorageSettings(props: { canEdit: boolean; quota: number; update: (p: Partial<AppSettings>) => void }) {
  const app = useApp();
  const [prefs, reload] = useLoad(() => api.settings.prefs(), [], null as Preferences | null);
  const [stats] = useLoad(() => (app.can('media') ? api.media.stats() : Promise.resolve(null)), [], null as null | Awaited<ReturnType<typeof api.media.stats>>);
  const rows: Array<[keyof StoragePaths, string, string]> = [
    ['projects', 'Projects (database)', 'Changing it copies the database and restarts the editor.'],
    ['media', 'Media library', 'Changing it copies the media files and restarts the editor.'],
    ['packages', 'Built packages', 'New .pau files are written here.'],
    ['backup', 'Backups', 'Backup archives are written here.']
  ];
  const choose = async (key: keyof StoragePaths) => {
    if ((key === 'projects' || key === 'media') && !(await app.confirm({ title: 'Change folder', message: 'The data is copied to the new folder and the editor restarts. Continue?', confirmText: 'Choose folder' }))) return;
    const dir = await app.run(() => api.settings.choosePath(key));
    if (dir) reload();
  };
  return (
    <div className="col" style={{ gap: 14 }}>
      {prefs &&
        rows.map(([key, label, hint]) => (
          <div key={key} className="field">
            <label>{label}</label>
            <div className="input-with-btn">
              <input className="input mono small" readOnly value={prefs.paths[key]} />
              <button className="btn" title="Open" onClick={() => app.run(() => api.settings.openPath(key))}>
                <FolderOpen size={16} />
              </button>
              {props.canEdit && (
                <button className="btn" onClick={() => choose(key)}>
                  Change…
                </button>
              )}
            </div>
            <div className="muted small">{hint}</div>
          </div>
        ))}
      {stats && (
        <div className="field">
          <label>Media storage</label>
          <div className="row small">
            <span className="grow">
              {formatBytes(stats.totalBytes)} used by {stats.totalCount} files
            </span>
            <span className="muted">quota</span>
            <select className="select" style={{ width: 110 }} disabled={!props.canEdit} value={props.quota} onChange={(e) => props.update({ storageQuotaGb: Number(e.target.value) })}>
              {[1, 2, 5, 10, 20, 50, 100].map((g) => (
                <option key={g} value={g}>
                  {g} GB
                </option>
              ))}
            </select>
          </div>
          <div className="storage-bar">
            <div style={{ width: Math.min(100, (stats.totalBytes / stats.quotaBytes) * 100) + '%' }} />
          </div>
        </div>
      )}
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

function LogsSettings() {
  const app = useApp();
  const [log, reload] = useLoad(() => api.maintenance.auditLog(300), [], [] as Awaited<ReturnType<typeof api.maintenance.auditLog>>);
  const [filter, setFilter] = useState('');
  const shown = log.filter((l) => !filter || (l.username + ' ' + l.action + ' ' + l.entityType + ' ' + l.detail).toLowerCase().indexOf(filter.toLowerCase()) >= 0);
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="grid cols-4" style={{ gap: 10 }}>
        <button className="tile blue" onClick={() => app.run(() => api.maintenance.integrityCheck()).then((r) => r !== undefined && app.notify('Database check: ' + String(r), r === 'ok' ? 'success' : 'error'))}>
          <ShieldCheck size={24} /> Check Database
        </button>
        <button className="tile green" onClick={() => app.run(() => api.maintenance.verifyMedia()).then((bad) => bad && app.notify(bad.length === 0 ? 'All media files are intact.' : bad.length + ' damaged file(s): ' + bad.slice(0, 5).join(', '), bad.length ? 'error' : 'success'))}>
          <HardDrive size={24} /> Verify Media
        </button>
        <button
          className="tile amber"
          onClick={async () => {
            if (await app.confirm({ title: 'Remove unused media', message: 'Delete every media file that no course, section, material or question uses?', confirmText: 'Remove', danger: true }))
              app.run(() => api.maintenance.removeUnusedMedia()).then((n) => n !== undefined && app.notify(n + ' unused file(s) removed', 'success'));
          }}
        >
          <Wrench size={24} /> Remove Unused Media
        </button>
        <button className="tile purple" onClick={() => app.run(() => api.maintenance.openDataFolder())}>
          <FolderOpen size={24} /> Open Data Folder
        </button>
      </div>
      {app.can('settings') && (
        <div className="row">
          <span className="grow muted small">Imported examination results can be cleared, e.g. at the end of a school year.</span>
          <button
            className="btn sm danger"
            onClick={async () => {
              if (await app.confirm({ title: 'Clear results', message: 'Delete all imported examination results?', confirmText: 'Clear', danger: true })) app.run(() => api.reports.clearResults(), 'Results cleared');
            }}
          >
            Clear exam results
          </button>
        </div>
      )}
      <div>
        <div className="row mb">
          <div className="section-label grow" style={{ margin: 0 }}>
            <ScrollText size={12} /> Activity log
          </div>
          <input className="input" style={{ width: 240 }} placeholder="Filter..." value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button className="btn sm" onClick={reload}>
            Refresh
          </button>
        </div>
        <div className="table-wrap" style={{ maxHeight: 420 }}>
          <table className="table">
            <thead>
              <tr>
                <th>Time</th>
                <th>User</th>
                <th>Action</th>
                <th>Object</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((l) => (
                <tr key={l.id}>
                  <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                    {formatDateTime(l.at)}
                  </td>
                  <td className="small">{l.username}</td>
                  <td>
                    <Badge color={l.action === 'access_denied' || l.action === 'login_failed' ? 'red' : l.action === 'delete' ? 'amber' : 'gray'}>{l.action}</Badge>
                  </td>
                  <td className="small">{l.entityType}</td>
                  <td className="small ellipsis" style={{ maxWidth: 320 }} title={l.detail}>
                    {l.detail}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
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
