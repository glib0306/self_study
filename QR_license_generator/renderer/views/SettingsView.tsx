/** Settings: system, license, package, database, storage, device, account and update preferences. */
import React, { useEffect, useState } from 'react';
import {
  Building2,
  CalendarDays,
  Clock,
  Database,
  Download,
  FolderOpen,
  Globe,
  HardDrive,
  KeyRound,
  Monitor,
  Package,
  RefreshCw,
  RotateCcw,
  Save,
  Settings as SettingsIcon,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Upload,
  User,
  Zap,
  CheckCircle2,
  AlertTriangle,
  FileText,
  UserPlus,
  Trash2,
  LucideIcon
} from 'lucide-react';
import { AdminUser, GeneratorSettings, IssuerStatus, ROLE_LABELS, Role, StorageInfo, SystemInfo } from '../../shared/generator';
import { api } from '../lib/api';
import { applyTheme, useApp, useLoad } from '../lib/app';
import { formatBytes, formatDate, formatDateTime } from '../lib/format';
import { Badge, Card, Check, Modal, PageHeader, Spinner } from '../components/ui';

type Tab = 'general' | 'license' | 'package' | 'database' | 'storage' | 'devices' | 'system' | 'update';

const TABS: Array<{ id: Tab; label: string; icon: LucideIcon }> = [
  { id: 'general', label: 'General', icon: SettingsIcon },
  { id: 'license', label: 'License', icon: Shield },
  { id: 'package', label: 'Package (.pau)', icon: Package },
  { id: 'database', label: 'Database', icon: Database },
  { id: 'storage', label: 'Storage', icon: FolderOpen },
  { id: 'devices', label: 'Devices', icon: Monitor },
  { id: 'system', label: 'System', icon: SlidersHorizontal },
  { id: 'update', label: 'Local Update', icon: RefreshCw }
];

function Row(props: { icon: LucideIcon; label: string; children: React.ReactNode }) {
  const Icon = props.icon;
  return (
    <>
      <label className="settings-label">
        <Icon size={20} /> {props.label}
      </label>
      <div>{props.children}</div>
    </>
  );
}

function FolderInput(props: { value: string; onChange: (v: string) => void; which: 'backupDir' | 'packageDir' | 'updateDir' }) {
  const app = useApp();
  return (
    <div className="input-with-btn">
      <input className="input" value={props.value} onChange={(e) => props.onChange(e.target.value)} />
      <button
        className="btn"
        title={app.t('Choose folder')}
        onClick={async () => {
          const d = await app.run(() => api.settings.chooseFolder(props.which));
          if (d) props.onChange(d);
        }}
      >
        <FolderOpen size={18} />
      </button>
    </div>
  );
}

function IssuerCard() {
  const app = useApp();
  const t = app.t;
  const [s, reload] = useLoad<IssuerStatus | null>(() => api.keys.status(), [], null);
  if (!s) return <Spinner />;
  const c = s.certificate;
  return (
    <Card title={t('Issuer key and certificate')} icon={KeyRound}>
      <div className="kv wide">
        <div>{t('Issuer key fingerprint')}</div>
        <div className="mono small" style={{ wordBreak: 'break-all' }}>
          {s.issuerFingerprint}
        </div>
        <div>{t('Escrow key fingerprint')}</div>
        <div className="mono small" style={{ wordBreak: 'break-all' }}>
          {s.escrowFingerprint}
        </div>
        <div>{t('Certificate')}</div>
        <div>
          {!c ? (
            <Badge color="amber">{t('Not linked')}</Badge>
          ) : c.state === 'valid' ? (
            <Badge color="green">
              <CheckCircle2 size={14} /> {t('Valid')}
            </Badge>
          ) : (
            <Badge color="red">{t(c.state === 'expired' ? 'Expired' : 'Not valid yet')}</Badge>
          )}
        </div>
        {c && (
          <>
            <div>{t('Name')}</div>
            <div>{c.name}</div>
            <div>{t('Valid')}</div>
            <div>
              {formatDate(c.validFrom)} – {c.validUntil ? formatDate(c.validUntil) : t('no end date')}
            </div>
            <div>{t('Publisher fingerprint')}</div>
            <div className="mono small" style={{ wordBreak: 'break-all' }}>
              {c.publisherFingerprint}
            </div>
            <div>{t('Courses')}</div>
            <div>{c.courses ? c.courses.length : t('All courses of the publisher')}</div>
          </>
        )}
      </div>
      <div className="small muted mt">
        {t('1. Save the link request and give it to the Problem Editor (Settings > Licensing > Link generator...). 2. Import the certificate it saves. The publisher key stays in the Problem Editor.')}
      </div>
      <div className="row wrap mt" style={{ gap: 8 }}>
        <button className="btn" onClick={() => app.run(() => api.keys.saveLinkRequest(), 'Link request saved.')} data-testid="save-link-request">
          <FileText size={16} /> {t('Save link request (.slspreq)')}
        </button>
        <button
          className="btn primary"
          onClick={async () => {
            const before = s.certificate ? s.certificate.importedAt : null;
            const r = await app.run(() => api.keys.importCertificate());
            // Cancelling the file dialog returns the unchanged status.
            if (r && r.certificate && r.certificate.importedAt !== before) {
              app.notify(t('Certificate imported.'), 'success');
              reload();
              app.bump();
            }
          }}
        >
          <ShieldCheck size={16} /> {t('Import certificate (.slspcert)')}
        </button>
      </div>
    </Card>
  );
}

function UsersCard() {
  const app = useApp();
  const t = app.t;
  const [users, reload] = useLoad<AdminUser[]>(() => api.users.list(), [], []);
  const [form, setForm] = useState<{ id: string | null; username: string; displayName: string; role: Role; status: 'active' | 'disabled'; password: string } | null>(null);
  const save = async () => {
    if (!form) return;
    const r = form.id
      ? await app.run(() => api.users.update(form.id as string, form.displayName, form.role, form.status), 'Saved.')
      : await app.run(() => api.users.create(form.username, form.displayName, form.role, form.password), 'Account created.');
    if (r) {
      setForm(null);
      reload();
    }
  };
  return (
    <Card title={t('Accounts')} icon={User}>
      <table className="table">
        <thead>
          <tr>
            <th>{t('Username')}</th>
            <th>{t('Name')}</th>
            <th>{t('Role')}</th>
            <th>{t('Status')}</th>
            <th>{t('Last sign-in')}</th>
            <th className="right">{t('Actions')}</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td className="mono">{u.username}</td>
              <td>{u.displayName}</td>
              <td>{t(ROLE_LABELS[u.role])}</td>
              <td>{u.status === 'active' ? <Badge color="green">{t('Active')}</Badge> : <Badge color="gray">{t('Disabled')}</Badge>}</td>
              <td>{formatDateTime(u.lastLoginAt)}</td>
              <td className="right nowrap">
                <button className="btn sm" onClick={() => setForm({ id: u.id, username: u.username, displayName: u.displayName, role: u.role, status: u.status, password: '' })}>
                  {t('Edit')}
                </button>{' '}
                <button
                  className="btn sm"
                  onClick={async () => {
                    const p = await app.prompt({ title: t('Reset password'), label: t('New password'), password: true });
                    if (p) app.run(() => api.users.resetPassword(u.id, p), 'Password changed.');
                  }}
                >
                  {t('Reset password')}
                </button>{' '}
                <button
                  className="icon-btn"
                  title={t('Delete')}
                  onClick={async () => {
                    if (await app.confirm({ title: t('Delete'), message: t('Delete the account {u}?', { u: u.username }), danger: true, confirmText: t('Delete') }))
                      if ((await app.run(() => api.users.remove(u.id))) !== undefined) reload();
                  }}
                >
                  <Trash2 size={16} color="#dc2626" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn mt" onClick={() => setForm({ id: null, username: '', displayName: '', role: 'operator', status: 'active', password: '' })}>
        <UserPlus size={16} /> {t('Add account')}
      </button>
      <div className="small muted mt">{t('License Operators can generate and manage licenses, students and reports; only administrators manage keys, courses, settings and accounts.')}</div>
      {form && (
        <Modal
          title={t(form.id ? 'Edit account' : 'Add account')}
          onClose={() => setForm(null)}
          footer={
            <>
              <button className="btn" onClick={() => setForm(null)}>
                {t('Cancel')}
              </button>
              <button className="btn primary" onClick={save}>
                {t('Save')}
              </button>
            </>
          }
        >
          <div className="form-grid">
            <label>{t('Username')}</label>
            <input className="input" disabled={!!form.id} value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
            <label>{t('Name')}</label>
            <input className="input" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
            <label>{t('Role')}</label>
            <select className="select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              <option value="administrator">{t('Administrator')}</option>
              <option value="operator">{t('License Operator')}</option>
            </select>
            {form.id ? (
              <>
                <label>{t('Status')}</label>
                <select className="select" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as 'active' | 'disabled' })}>
                  <option value="active">{t('Active')}</option>
                  <option value="disabled">{t('Disabled')}</option>
                </select>
              </>
            ) : (
              <>
                <label>{t('Password')}</label>
                <input className="input" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              </>
            )}
          </div>
        </Modal>
      )}
    </Card>
  );
}

function AuditCard() {
  const app = useApp();
  const t = app.t;
  const [rows] = useLoad<Array<{ at: string; username: string; action: string; entityType: string; detail: string }>>(() => api.settings.audit(200), [], []);
  return (
    <Card title={t('Audit log')} icon={FileText}>
      <div style={{ maxHeight: 320, overflow: 'auto' }}>
        <table className="table">
          <thead>
            <tr>
              <th>{t('Time')}</th>
              <th>{t('User')}</th>
              <th>{t('Action')}</th>
              <th>{t('Detail')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td className="nowrap">{formatDateTime(r.at)}</td>
                <td>{r.username}</td>
                <td>
                  {r.action} · {r.entityType}
                </td>
                <td className="small">{r.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function SettingsView() {
  const app = useApp();
  const t = app.t;
  const [tab, setTab] = useState<Tab>((app.params.tab as Tab) || 'general');
  const [draft, setDraft] = useState<GeneratorSettings>(app.settings);
  const [storage, reloadStorage] = useLoad<StorageInfo | null>(() => api.settings.storage(), [], null);
  const [info] = useLoad<SystemInfo | null>(() => api.system.info(), [], null);
  const [update, setUpdate] = useState<{ folder: string; current: string; found: null | { file: string; version: string } } | null>(null);
  const set = (patch: Partial<GeneratorSettings>) => setDraft({ ...draft, ...patch });
  const dirty = JSON.stringify(draft) !== JSON.stringify(app.settings);

  // Leaving the page with unsaved changes asks first.
  useEffect(() => {
    app.setNavigationGuard(
      dirty
        ? () => app.confirm({ title: t('Unsaved changes'), message: t('Discard the changes to the settings?'), confirmText: t('Discard'), danger: true })
        : null
    );
    return () => app.setNavigationGuard(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty]);

  const save = async () => {
    const s = await app.run(() => api.settings.update(draft as unknown as Record<string, unknown>), 'Settings saved.');
    if (s) {
      app.setSettings(s);
      setDraft(s);
      applyTheme(s.theme);
    }
  };
  const reset = async () => {
    if (!(await app.confirm({ title: t('Reset to Default'), message: t('Reset all settings to their defaults?'), confirmText: t('Reset') }))) return;
    const s = await app.run(() => api.settings.reset(), 'Settings reset.');
    if (s) {
      app.setSettings(s);
      setDraft(s);
    }
  };

  return (
    <div className="page" data-testid="settings">
      <PageHeader icon={SettingsIcon} title={t('Settings')} subtitle={t('Configure system, license, package, and application preferences')} />
      <div className="settings-layout">
        <div className="settings-tabs">
          {TABS.map((x) => {
            const Icon = x.icon;
            return (
              <button key={x.id} className={'settings-tab' + (tab === x.id ? ' active' : '')} onClick={() => setTab(x.id)} data-tab={x.id}>
                <Icon size={20} /> {t(x.label)}
              </button>
            );
          })}
        </div>
        <div className="settings-panel">
          {tab === 'general' && (
            <Card title={t('General Settings')} icon={SettingsIcon}>
              <div className="settings-grid">
                <Row icon={Building2} label={t('Organization Name')}>
                  <input className="input" value={draft.organizationName} onChange={(e) => set({ organizationName: e.target.value })} />
                </Row>
                <Row icon={User} label={t('Administrator')}>
                  <input className="input" value={draft.administratorName} onChange={(e) => set({ administratorName: e.target.value })} />
                </Row>
                <Row icon={Globe} label={t('Application Language')}>
                  <select className="select" value={draft.language} onChange={(e) => set({ language: e.target.value as GeneratorSettings['language'] })}>
                    <option value="en">English</option>
                    <option value="zh-CN">简体中文 (Simplified Chinese)</option>
                  </select>
                </Row>
                <Row icon={Sun} label={t('UI Theme')}>
                  <select className="select" value={draft.theme} onChange={(e) => set({ theme: e.target.value as GeneratorSettings['theme'] })}>
                    <option value="light">{t('Light')}</option>
                    <option value="dark">{t('Dark')}</option>
                  </select>
                </Row>
                <Row icon={CalendarDays} label={t('Date Format')}>
                  <select className="select" value={draft.dateFormat} onChange={(e) => set({ dateFormat: e.target.value as GeneratorSettings['dateFormat'] })}>
                    <option value="YYYY-MM-DD">YYYY-MM-DD (2027-12-06)</option>
                    <option value="DD/MM/YYYY">DD/MM/YYYY (06/12/2027)</option>
                    <option value="MM/DD/YYYY">MM/DD/YYYY (12/06/2027)</option>
                  </select>
                </Row>
                <Row icon={Clock} label={t('Time Format')}>
                  <select className="select" value={draft.timeFormat} onChange={(e) => set({ timeFormat: e.target.value as GeneratorSettings['timeFormat'] })}>
                    <option value="24h">{t('24-hour (HH:mm)')}</option>
                    <option value="12h">{t('12-hour (h:mm AM/PM)')}</option>
                  </select>
                </Row>
                <Row icon={Zap} label={t('Auto Backup')}>
                  <div className="row" style={{ gap: 12 }}>
                    <Check checked={draft.autoBackup} onChange={(v) => set({ autoBackup: v })} label={t('Enable automatic backup')} />
                    <span className="grow" />
                    <span>{t('Every')}</span>
                    <select className="select" style={{ width: 90 }} value={draft.backupEveryDays} onChange={(e) => set({ backupEveryDays: Number(e.target.value) })}>
                      {[1, 3, 7, 14, 30].map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                    <span>{t('days')}</span>
                  </div>
                </Row>
                <Row icon={FolderOpen} label={t('Backup Location')}>
                  <FolderInput value={draft.backupDir} onChange={(v) => set({ backupDir: v })} which="backupDir" />
                </Row>
              </div>
            </Card>
          )}
          {tab === 'license' && (
            <>
              <Card title={t('License defaults')} icon={Shield}>
                <div className="settings-grid">
                  <Row icon={KeyRound} label={t('License Prefix')}>
                    <input className="input" value={draft.defaultPrefix} maxLength={10} onChange={(e) => set({ defaultPrefix: e.target.value.toUpperCase() })} />
                  </Row>
                  <Row icon={FileText} label={t('Number Format')}>
                    <input className="input mono" value={draft.defaultFormat} onChange={(e) => set({ defaultFormat: e.target.value.toUpperCase() })} />
                  </Row>
                  <Row icon={CalendarDays} label={t('Validity (days, 0 = permanent)')}>
                    <input className="input" type="number" min={0} max={3650} value={draft.defaultValidityDays} onChange={(e) => set({ defaultValidityDays: Number(e.target.value) })} />
                  </Row>
                  <Row icon={Monitor} label={t('Device Binding')}>
                    <Check checked={draft.defaultBindToDevice} onChange={(v) => set({ defaultBindToDevice: v })} label={t('Bind to Device (Recommended)')} />
                  </Row>
                  <Row icon={Database} label={t('Currency')}>
                    <input className="input" value={draft.defaultCurrency} maxLength={8} onChange={(e) => set({ defaultCurrency: e.target.value.toUpperCase() })} />
                  </Row>
                </div>
                <div className="small muted mt">{t('X = random character (at least 8). Characters 0, O, 1 and I are never used, so numbers are easy to type.')}</div>
              </Card>
              {app.can('keys') && <IssuerCard />}
            </>
          )}
          {tab === 'package' && (
            <Card title={t('Package (.pau)')} icon={Package}>
              <div className="settings-grid">
                <Row icon={FolderOpen} label={t('Package Folder')}>
                  <FolderInput value={draft.packageDir} onChange={(v) => set({ packageDir: v })} which="packageDir" />
                </Row>
                <Row icon={Package} label={t('Copies')}>
                  <Check checked={draft.copyPackages} onChange={(v) => set({ copyPackages: v })} label={t('Keep a copy of imported packages (for verification and distribution)')} />
                </Row>
                <Row icon={HardDrive} label={t('Storage quota (GB)')}>
                  <input className="input" type="number" min={1} value={draft.storageQuotaGb} onChange={(e) => set({ storageQuotaGb: Number(e.target.value) })} />
                </Row>
              </div>
            </Card>
          )}
          {tab === 'database' && info && (
            <Card title={t('Database')} icon={Database}>
              <div className="kv wide">
                <div>{t('Database')}</div>
                <div>SQLite ({t('Local')})</div>
                <div>{t('Encryption')}</div>
                <div>{info.databaseEncrypted ? <Badge color="green">AES-256-GCM, Windows DPAPI</Badge> : <Badge color="red">{t('Off (DPAPI unavailable)')}</Badge>}</div>
                <div>{t('Integrity check')}</div>
                <div>{info.dbIntegrity}</div>
                <div>{t('Last backup')}</div>
                <div>{storage && storage.lastBackupAt ? formatDateTime(storage.lastBackupAt) : t('Never')}</div>
              </div>
              <div className="row wrap mt" style={{ gap: 8 }}>
                <button className="btn" onClick={() => app.run(() => api.settings.backupNow(), 'Backup saved.').then(reloadStorage)}>
                  <Save size={16} /> {t('Back up now')}
                </button>
                {app.can('keys') && (
                  <>
                    <button
                      className="btn"
                      onClick={async () => {
                        const p = await app.prompt({ title: t('Portable backup'), label: t('Backup password'), password: true, message: t('Includes the database and the generator keys, encrypted with this password. Use it to move the generator to another computer.') });
                        if (!p) return;
                        if (p.length < 8) return app.notify(t('The backup password must be 8-128 characters.'), 'error');
                        // The backup cannot be opened without the password: ask for it twice.
                        const again = await app.prompt({ title: t('Portable backup'), label: t('Confirm password'), password: true });
                        if (again === null) return;
                        if (again !== p) return app.notify(t('The passwords do not match.'), 'error');
                        app.run(() => api.settings.backupPortable(p), 'Backup saved.');
                      }}
                    >
                      <Download size={16} /> {t('Portable backup (password)')}
                    </button>
                    <button
                      className="btn danger-soft"
                      onClick={async () => {
                        const ok = await app.confirm({ title: t('Restore'), message: t('Restoring replaces all data with the backup and restarts the generator.'), danger: true, confirmText: t('Choose backup') });
                        if (!ok) return;
                        const p = await app.prompt({ title: t('Restore'), label: t('Backup password (portable backups only)'), password: true, initial: ' ' });
                        if (p !== null) app.run(() => api.settings.restore(p.trim()));
                      }}
                    >
                      <Upload size={16} /> {t('Restore...')}
                    </button>
                  </>
                )}
              </div>
              <div className="small muted mt">{t('Automatic backups can be restored only on this Windows account; portable backups anywhere with their password.')}</div>
            </Card>
          )}
          {tab === 'storage' && storage && (
            <Card title={t('Storage')} icon={FolderOpen}>
              <div className="kv wide">
                <div>{t('Data Location')}</div>
                <div className="mono small">{storage.dataDir}</div>
                <div>{t('Database size')}</div>
                <div>{formatBytes(storage.databaseBytes)}</div>
                <div>{t('Package Folder')}</div>
                <div className="mono small">{storage.packageDir}</div>
                <div>{t('Packages')}</div>
                <div>
                  {formatBytes(storage.packageBytes)} / {formatBytes(storage.quotaBytes)}
                </div>
                <div>{t('Backup Location')}</div>
                <div className="mono small">{storage.backupDir}</div>
                <div>{t('Free disk space')}</div>
                <div>{storage.diskFree === null ? '-' : formatBytes(storage.diskFree)}</div>
              </div>
              <div className="row wrap mt" style={{ gap: 8 }}>
                <button className="btn" onClick={() => app.run(() => api.settings.openFolder('data'))}>
                  <FolderOpen size={16} /> {t('Open data folder')}
                </button>
                <button className="btn" onClick={() => app.run(() => api.settings.openFolder('packages'))}>
                  <FolderOpen size={16} /> {t('Open package folder')}
                </button>
                <button className="btn" onClick={() => app.run(() => api.settings.openFolder('backup'))}>
                  <FolderOpen size={16} /> {t('Open backup folder')}
                </button>
              </div>
            </Card>
          )}
          {tab === 'devices' && (
            <Card title={t('Devices')} icon={Monitor}>
              <div className="settings-grid">
                <Row icon={Monitor} label={t('Devices per student')}>
                  <input className="input" type="number" min={1} max={20} value={draft.maxDevicesPerStudent} onChange={(e) => set({ maxDevicesPerStudent: Number(e.target.value) })} />
                </Row>
              </div>
              <div className="small muted mt">
                {t('Device IDs (HW-...) come from the Learning Browsers: they are derived from the Windows or Android installation and reveal no hardware serial numbers.')}
              </div>
            </Card>
          )}
          {tab === 'system' && (
            <>
              {app.can('users') && <UsersCard />}
              <Card title={t('Your password')} icon={KeyRound}>
                <button
                  className="btn"
                  onClick={async () => {
                    const cur = await app.prompt({ title: t('Change password'), label: t('Current password'), password: true });
                    if (!cur) return;
                    const next = await app.prompt({ title: t('Change password'), label: t('New password'), password: true, message: t('At least 8 characters with letters and digits.') });
                    if (next) app.run(() => api.auth.changePassword(cur, next), 'Password changed.');
                  }}
                >
                  <KeyRound size={16} /> {t('Change password')}
                </button>
              </Card>
              <AuditCard />
            </>
          )}
          {tab === 'update' && (
            <Card title={t('Local Update')} icon={RefreshCw}>
              <div className="settings-grid">
                <Row icon={FolderOpen} label={t('Update folder')}>
                  <FolderInput value={draft.updateDir} onChange={(v) => set({ updateDir: v })} which="updateDir" />
                </Row>
              </div>
              <div className="small muted mt">{t('Copy a newer installer ("QR License Number Generator Setup x.y.z.exe") into this folder, e.g. from a USB stick. No internet connection is used.')}</div>
              <div className="row mt" style={{ gap: 8 }}>
                <button className="btn" onClick={() => app.run(() => api.settings.checkUpdate()).then((r) => r && setUpdate(r))}>
                  <RefreshCw size={16} /> {t('Check Local Update')}
                </button>
                {update && update.found && (
                  <button className="btn primary" onClick={() => app.run(() => api.settings.installUpdate((update.found as { file: string }).file))}>
                    <Download size={16} /> {t('Install version {v}', { v: update.found.version })}
                  </button>
                )}
              </div>
              {update && (
                <div className={'alert ' + (update.found ? 'success' : 'info') + ' mt small'}>
                  {update.found ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
                  <div>{update.found ? t('Version {v} is available.', { v: update.found.version }) : t('No newer version found (installed: {v}).', { v: update.current })}</div>
                </div>
              )}
            </Card>
          )}
        </div>
      </div>
      <div className="row action-bar" style={{ justifyContent: 'space-between' }}>
        <div className="row" style={{ gap: 12 }}>
          <button className="btn primary lg" onClick={save} data-testid="save-settings" disabled={!dirty}>
            <Save size={20} /> {t('Save Settings')}
          </button>
          <button className="btn soft lg" onClick={reset}>
            <RotateCcw size={20} /> {t('Reset to Default')}
          </button>
        </div>
        <div className="row" style={{ gap: 12 }}>
          <button
            className="btn soft lg"
            onClick={async () => {
              const s = await app.run(() => api.settings.importSettings(), 'Settings imported.');
              if (s) {
                app.setSettings(s);
                setDraft(s);
              }
            }}
          >
            <Upload size={20} /> {t('Import Settings')}
          </button>
          <button className="btn soft lg" onClick={() => app.run(() => api.settings.exportSettings(), 'Settings exported.')}>
            <Download size={20} /> {t('Export Settings')}
          </button>
        </div>
      </div>
    </div>
  );
}
