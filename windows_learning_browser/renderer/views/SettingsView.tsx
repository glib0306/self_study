/**
 * Settings: general, learning preferences and configurable learning-score
 * rules (SRS 6.3), license and publishers, storage, security (password, face
 * sign-in consent), language, backup and restore, and synchronisation with
 * the administrator by file exchange (shared/syncfile.ts).
 */
import React, { useState } from 'react';
import {
  ArrowLeftRight,
  Archive,
  BookOpen,
  Database,
  FileDown,
  FileInput,
  FolderOpen,
  Globe,
  HardDrive,
  Info,
  KeyRound,
  Languages,
  Lock,
  Monitor,
  Moon,
  Palette,
  QrCode,
  RotateCcw,
  Save,
  ScanFace,
  Settings as SettingsIcon,
  ShieldCheck,
  ShieldOff,
  Sliders,
  Sun,
  Trash2,
  Upload,
  UserX
} from 'lucide-react';
import { BrowserSettings, DEFAULT_SCORE_RULES, INITIAL_LEARNING_SCORE, ScoreRules, StatusImportResult, StorageInfo, SyncStatus, ThemeMode, UiLanguage } from '../../shared/browser';
import { api } from '../lib/api';
import { Translate, useApp, useLoad } from '../lib/app';
import { formatBytes, formatDateTime } from '../lib/format';
import { FaceEnrollDialog } from '../components/FaceEnroll';
import { Badge, Card, CommitInput, CommitRange, Empty, PageHeader, Tabs, Toggle } from '../components/ui';
import { fingerprintGroups } from './CoursesView';

type Tab = 'general' | 'learning' | 'license' | 'sync' | 'storage' | 'security' | 'language' | 'backup' | 'about';
const TABS: Tab[] = ['general', 'learning', 'license', 'sync', 'storage', 'security', 'language', 'backup', 'about'];

function useSettingsUpdate() {
  const app = useApp();
  return async (patch: Partial<BrowserSettings>, message?: string) => {
    const next = await app.run(() => api.settings.update(patch as Record<string, unknown>), message || app.t('Settings saved.'));
    if (next) app.setSettings(next);
    return next;
  };
}

function ThemePicker(props: { t: Translate }) {
  const app = useApp();
  const update = useSettingsUpdate();
  const options: Array<{ id: ThemeMode; label: string; icon: typeof Sun }> = [
    { id: 'light', label: 'Light', icon: Sun },
    { id: 'dark', label: 'Dark', icon: Moon },
    { id: 'auto', label: 'Auto', icon: Monitor }
  ];
  return (
    <div className="theme-options">
      {options.map((o) => {
        const Icon = o.icon;
        return (
          <button key={o.id} className={'theme-option' + (app.settings.theme === o.id ? ' active' : '')} onClick={() => update({ theme: o.id })} data-theme={o.id}>
            <div className={'theme-preview ' + o.id}>
              <span />
              <span />
            </div>
            <Icon size={15} /> {props.t(o.label)}
          </button>
        );
      })}
    </div>
  );
}

function LanguagePicker(props: { t: Translate }) {
  const app = useApp();
  const update = useSettingsUpdate();
  const options: Array<{ id: UiLanguage; label: string; native: string }> = [
    { id: 'en', label: 'English', native: 'English' },
    { id: 'zh-CN', label: 'Simplified Chinese', native: '简体中文' }
  ];
  return (
    <div className="col">
      {options.map((o) => (
        <label key={o.id} className={'radio-card' + (app.settings.language === o.id ? ' active' : '')}>
          <input type="radio" name="lang" checked={app.settings.language === o.id} onChange={() => update({ language: o.id })} data-lang={o.id} />
          <div>
            <div style={{ fontWeight: 700 }}>{o.native}</div>
            <div className="small muted">{props.t(o.label)}</div>
          </div>
        </label>
      ))}
    </div>
  );
}

function StorageCard(props: { t: Translate; storage: StorageInfo | null; detailed?: boolean; onChanged: () => void }) {
  const app = useApp();
  const t = props.t;
  const s = props.storage;
  if (!s) return null;
  const used = s.coursesBytes + s.dataBytes;
  const pct = s.diskTotal ? Math.min(100, (100 * (s.diskTotal - (s.diskFree || 0))) / s.diskTotal) : null;
  return (
    <div className="col">
      <div className="field">
        <label>{t('Course Package Location')}</label>
        <div className="input-with-btn">
          <input className="input small" readOnly value={s.coursesDir} />
          <button className="btn sm" onClick={() => app.run(() => api.settings.openFolder('courses'))} title={t('Open')}>
            <FolderOpen size={14} />
          </button>
          {props.detailed && (
            <button
              className="btn sm"
              onClick={() =>
                app.run(() => api.settings.chooseCoursesDir()).then((n) => {
                  if (n) {
                    app.setSettings(n);
                    props.onChanged();
                  }
                })
              }
            >
              {t('Change')}
            </button>
          )}
        </div>
      </div>
      <div className="field">
        <label>{t('Local Data')}</label>
        <div className="input-with-btn">
          <input className="input small" readOnly value={s.dataDir} />
          <button className="btn sm" onClick={() => app.run(() => api.settings.openFolder('data'))} title={t('Open')}>
            <FolderOpen size={14} />
          </button>
        </div>
      </div>
      <div>
        <div className="row small">
          <span className="grow">
            {t('Used by Learning Explorer')}: <strong>{formatBytes(used)}</strong>
          </span>
          {s.diskFree != null && (
            <span className="muted">
              {t('Free')}: {formatBytes(s.diskFree)}
            </span>
          )}
        </div>
        <div className="storage-bar mt-sm">
          <div style={{ width: (pct != null ? pct : Math.min(100, used / (1024 * 1024 * 10))) + '%' }} />
        </div>
        {props.detailed && (
          <div className="small muted mt-sm">
            {t('Courses')}: {formatBytes(s.coursesBytes)} · {t('Database')}: {formatBytes(s.dataBytes)} · {t('Memory cache')}: {formatBytes(s.cacheBytes)}
          </div>
        )}
      </div>
    </div>
  );
}

function RulesEditor(props: { t: Translate }) {
  const app = useApp();
  const t = props.t;
  const update = useSettingsUpdate();
  const [rules, setRules] = useState<ScoreRules>(app.settings.scoreRules);
  const num = (k: keyof ScoreRules, label: string, hint: string, step = 1) => (
    <>
      <label>{t(label)}</label>
      <div className="row">
        <input className="input" style={{ width: 110 }} type="number" step={step} value={rules[k] as number} onChange={(e) => setRules(Object.assign({}, rules, { [k]: Number(e.target.value) }))} data-rule={k} />
        <span className="small muted">{t(hint)}</span>
      </div>
    </>
  );
  return (
    <div>
      <div className="alert info mb">
        <Info size={18} />
        <div>{t('Every student starts with {n} points. These rules decide how the learning score changes. Changes apply to future activities only and are recorded in the audit log.', { n: INITIAL_LEARNING_SCORE })}</div>
      </div>
      <div className="form-grid">
        <label>{t('Initial Learning Score')}</label>
        <div className="row">
          <input className="input" style={{ width: 110 }} value={INITIAL_LEARNING_SCORE} readOnly />
          <span className="small muted">{t('points (fixed)')}</span>
        </div>
        {num('minScore', 'Minimum score', 'points')}
        {num('maxScore', 'Maximum score', 'points')}
        {num('sectionCompleted', 'Section completed', 'points, first completion of each section')}
        {num('practiceCorrect', 'Practice answer correct', 'points')}
        {num('practiceWrong', 'Practice answer wrong', 'points (use a negative number to deduct)')}
        {num('examPassed', 'Assessment passed', 'points')}
        {num('examFailed', 'Assessment not passed', 'points (use a negative number to deduct)')}
        {num('examPerfect', 'Perfect score bonus', 'points for 100%')}
        {num('examPercentFactor', 'Points per % above passing', 'points per percentage point (negative below passing), 0 = off', 0.1)}
        <label>{t('First attempt only')}</label>
        <Toggle checked={rules.firstAttemptOnly} onChange={(v) => setRules(Object.assign({}, rules, { firstAttemptOnly: v }))} label={t('Only the first attempt of a practice question or assessment changes the score')} />
      </div>
      <div className="row mt">
        <button className="btn primary" onClick={() => update({ scoreRules: rules }, t('Learning score rules saved.'))} data-testid="save-rules">
          <Save size={16} /> {t('Save rules')}
        </button>
        <button className="btn" onClick={() => setRules(DEFAULT_SCORE_RULES)}>
          <RotateCcw size={16} /> {t('Defaults')}
        </button>
      </div>
    </div>
  );
}

function SecurityPanel(props: { t: Translate }) {
  const app = useApp();
  const t = props.t;
  const update = useSettingsUpdate();
  const [enroll, setEnroll] = useState(false);
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [audit] = useLoad(() => api.settings.audit(60), [app.version], [] as Array<{ at: string; username: string; action: string; entityType: string; detail: string }>);
  const [sys] = useLoad(() => api.system.info(), [], null as null | { databaseEncrypted: boolean });
  const changePassword = async () => {
    if (pw.next !== pw.confirm) return app.notify(t('The passwords do not match.'), 'error');
    if ((await app.run(() => api.auth.changePassword(pw.current, pw.next), t('Password changed.'))) !== undefined) setPw({ current: '', next: '', confirm: '' });
  };
  const removeFace = async () => {
    if (!(await app.confirm({ title: t('Delete face data'), message: t('Delete your face template from this computer? You can set it up again later.'), confirmText: t('Delete'), danger: true }))) return;
    const a = await app.run(() => api.auth.removeFace(), t('Face data deleted.'));
    if (a) app.setStudent(a);
  };
  const deleteAccount = async () => {
    const pass = await app.prompt({ title: t('Delete my account'), label: t('Password'), password: true, message: t('This deletes your account and all of your learning progress, notes, results and learning score on this computer. It cannot be undone.'), confirmText: t('Delete account') });
    if (!pass) return;
    if ((await app.run(() => api.auth.deleteAccount(pass))) !== undefined) app.logout();
  };
  return (
    <div className="grid cols-2">
      <Card title={t('Face sign-in')} icon={ScanFace}>
        <div className="row mb">
          <span className="grow">{t('Status')}</span>
          {app.student.hasFace ? <Badge color="green">{t('Set up')} · {formatDateTime(app.student.faceConsentAt)}</Badge> : <Badge color="gray">{t('Not set up')}</Badge>}
        </div>
        <Toggle checked={app.settings.faceLoginEnabled} onChange={(v) => update({ faceLoginEnabled: v })} label={t('Allow face sign-in on this computer')} />
        <div className="field mt">
          <CommitRange
            min={0.3}
            max={0.6}
            step={0.01}
            value={app.settings.faceThreshold}
            onCommit={(v) => update({ faceThreshold: v })}
            label={(v) => (
              <>
                {t('Match strictness')} ({v.toFixed(2)})
              </>
            )}
          />
          <div className="row small muted">
            <span className="grow">{t('Stricter')}</span>
            <span>{t('More tolerant')}</span>
          </div>
        </div>
        <div className="row mt">
          <button className="btn primary" onClick={() => setEnroll(true)} disabled={!app.settings.faceLoginEnabled} data-testid="enroll-face">
            <ScanFace size={16} /> {app.student.hasFace ? t('Set up again') : t('Set up face sign-in')}
          </button>
          {app.student.hasFace && (
            <button className="btn danger" onClick={removeFace}>
              <Trash2 size={16} /> {t('Delete face data')}
            </button>
          )}
        </div>
      </Card>
      <Card title={t('Password')} icon={KeyRound}>
        <div className="col">
          <input className="input" type="password" placeholder={t('Current password')} value={pw.current} onChange={(e) => setPw(Object.assign({}, pw, { current: e.target.value }))} />
          <input className="input" type="password" placeholder={t('New password')} value={pw.next} onChange={(e) => setPw(Object.assign({}, pw, { next: e.target.value }))} />
          <input className="input" type="password" placeholder={t('Confirm password')} value={pw.confirm} onChange={(e) => setPw(Object.assign({}, pw, { confirm: e.target.value }))} />
          <button className="btn primary" disabled={!pw.current || !pw.next} onClick={changePassword}>
            <Lock size={16} /> {t('Change password')}
          </button>
        </div>
      </Card>
      <Card title={t('Data protection')} icon={ShieldCheck}>
        <div className="kv wide">
          <div>{t('Database')}</div>
          <div>{sys ? (sys.databaseEncrypted ? <Badge color="green">{t('Encrypted (AES-256, Windows DPAPI key)')}</Badge> : <Badge color="amber">{t('Not encrypted')}</Badge>) : '...'}</div>
          <div>{t('Passwords')}</div>
          <div>{t('Stored only as salted scrypt hashes')}</div>
          <div>{t('Course content')}</div>
          <div>{t('Decrypted in memory only, after license verification')}</div>
          <div>{t('Face data')}</div>
          <div>{t('Numeric template only, encrypted; no pictures')}</div>
        </div>
        <button className="btn danger mt" onClick={deleteAccount}>
          <UserX size={16} /> {t('Delete my account')}
        </button>
      </Card>
      <Card title={t('Audit log')} icon={Archive}>
        <div className="table-wrap" style={{ maxHeight: 300 }}>
          <table className="table">
            <tbody>
              {audit.map((a, i) => (
                <tr key={i}>
                  <td className="small">{formatDateTime(a.at)}</td>
                  <td className="small">{a.username}</td>
                  <td className="small">
                    <strong>{a.action}</strong> {a.entityType}
                  </td>
                  <td className="small muted ellipsis" style={{ maxWidth: 160 }} title={a.detail}>
                    {a.detail}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {enroll && (
        <FaceEnrollDialog
          t={t}
          onClose={() => setEnroll(false)}
          onDone={(a) => {
            setEnroll(false);
            app.setStudent(a);
            app.notify(t('Face sign-in is set up.'), 'success');
          }}
        />
      )}
    </div>
  );
}

function LicensePanel(props: { t: Translate }) {
  const app = useApp();
  const t = props.t;
  const [publishers, reload] = useLoad(() => api.library.publishers(), [app.version], [] as Array<{ fingerprint: string; name: string; source: string; trustedAt: string }>);
  const [machineId] = useLoad(() => api.licenses.machineId(), [], '');
  return (
    <div className="grid cols-2">
      <Card title={t('This device')} icon={QrCode}>
        <div className="kv wide">
          <div>{t('Device ID')}</div>
          <div className="mono">{machineId}</div>
        </div>
        <div className="small muted mt">{t('Machine-bound licenses are issued for this ID. It is derived from the Windows installation and reveals no hardware serial numbers.')}</div>
        <button className="btn mt" onClick={() => app.navigate('license', { tab: 'activate' })}>
          <QrCode size={16} /> {t('Open License (QR)')}
        </button>
      </Card>
      <Card
        title={t('Trusted course publishers')}
        icon={ShieldCheck}
        actions={
          <button className="btn sm" onClick={() => app.run(() => api.library.importPublisherKey(), t('Publisher key imported.')).then(reload)}>
            <Upload size={14} /> {t('Import key (.pem)')}
          </button>
        }
      >
        {publishers.length === 0 ? (
          <Empty title={t('No trusted publisher yet')} hint={t('Import the publisher key file from your teacher, or confirm the publisher when you import a course.')} />
        ) : (
          publishers.map((p) => (
            <div key={p.fingerprint} className="folder-row">
              <ShieldCheck size={18} color="var(--green-600)" />
              <div className="grow" style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{p.name}</div>
                <div className="small mono muted">{fingerprintGroups(p.fingerprint)}</div>
                <div className="small muted">
                  {p.source === 'file' ? t('Imported key file') : t('Confirmed by student')} · {formatDateTime(p.trustedAt)}
                </div>
              </div>
              <button
                className="icon-btn danger"
                title={t('Remove')}
                onClick={async () => {
                  if (await app.confirm({ title: t('Remove publisher'), message: t('Courses from this publisher cannot be opened until it is trusted again.'), confirmText: t('Remove'), danger: true })) app.run(() => api.library.removePublisher(p.fingerprint)).then(() => app.bump());
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))
        )}
      </Card>
    </div>
  );
}

function importSummary(r: StatusImportResult, t: Translate): string {
  return t('{applied} applied · ignored: {older} not newer, {unknown} not on this device, {scope} out of scope', { applied: r.applied, older: r.older, unknown: r.unknown, scope: r.outOfScope });
}

/** Synchronisation card: export changes for the administrator, import license status. */
function SyncPanel(props: { t: Translate }) {
  const app = useApp();
  const t = props.t;
  const [status, reload] = useLoad<SyncStatus | null>(() => api.sync.status(), [app.version], null);
  const exportFile = async (all: boolean) => {
    if (all && !(await app.confirm({ title: t('Export all again'), message: t('Write every change recorded on this computer to a new sync file again, for example when the last file was lost. The administrator can import it safely; changes already imported are skipped.'), confirmText: t('Export') })))
      return;
    const r = await app.run(() => api.sync.exportFile(all));
    if (r) app.notify(t('{n} changes exported to {path}', { n: r.changes, path: r.file }), 'success');
    reload();
  };
  const importStatus = async () => {
    const r = await app.run(() => api.sync.importStatus());
    if (!r) return;
    app.notify(t('License status imported: {summary}', { summary: importSummary(r, t) }), r.blockedCourses.length ? 'error' : 'success');
    if (r.blockedCourses.length) app.notify(t('Blocked by the administrator: {courses}', { courses: r.blockedCourses.join(', ') }), 'error');
    app.bump();
    reload();
  };
  const last = status ? status.lastStatusImport : null;
  return (
    <div className="grid cols-2">
      <Card title={t('Synchronization')} icon={ArrowLeftRight}>
        <div className="kv wide" data-testid="sync-status">
          <div>{t('Device ID')}</div>
          <div className="mono">{status ? status.deviceId : '...'}</div>
          <div>{t('Device name')}</div>
          <div>{status ? status.deviceName : '...'}</div>
          <div>{t('Pending changes')}</div>
          <div>{status ? status.pendingChanges ? <Badge color="amber">{status.pendingChanges}</Badge> : <Badge color="green">{t('None')}</Badge> : '...'}</div>
          <div>{t('Last export')}</div>
          <div>
            {status && status.lastExportAt ? (
              <>
                {formatDateTime(status.lastExportAt)} {status.lastExportFile && <span className="small muted mono">{status.lastExportFile}</span>}
              </>
            ) : (
              t('Never')
            )}
          </div>
          <div>{t('License status')}</div>
          <div>
            {last ? (
              <>
                {formatDateTime(last.importedAt)} · {last.issuer}
                <div className="small muted">{importSummary(last, t)}</div>
              </>
            ) : (
              t('Not imported yet')
            )}
          </div>
          {status && status.blockedLicenses > 0 && (
            <>
              <div>{t('Blocked licenses')}</div>
              <div>
                <Badge color="red">
                  <ShieldOff size={12} /> {status.blockedLicenses}
                </Badge>
              </div>
            </>
          )}
        </div>
        <div className="col mt">
          <button className="action-btn" onClick={() => exportFile(false)} disabled={!!status && status.pendingChanges === 0} data-testid="sync-export">
            <FileDown size={18} /> {t('Export sync file...')}
          </button>
          <button className="action-btn" onClick={() => exportFile(true)} disabled={!!status && status.totalChanges === 0}>
            <RotateCcw size={18} /> {t('Export all again')}
          </button>
          <button className="action-btn" onClick={importStatus} data-testid="sync-import-status">
            <FileInput size={18} /> {t('Import license status file...')}
          </button>
        </div>
      </Card>
      <Card title={t('About synchronization')} icon={Info}>
        <div className="small">
          <p>{t('Learning Explorer works without a server. To keep the administrator up to date, export a sync file (.slspsync) and give it to the administrator, for example on a USB stick. It contains student profiles, license activations, learning progress, assessment results and learning score changes.')}</p>
          <p>{t('It never contains passwords, face data, license numbers or course keys.')}</p>
          <p>{t('The administrator sends back a license status file (.slspstatus) signed by the QR License Generator. Import it here: licenses revoked or deactivated by the administrator are blocked on this computer, and a later file can activate them again. Older files never undo newer changes.')}</p>
        </div>
      </Card>
    </div>
  );
}

function BackupPanel(props: { t: Translate }) {
  const app = useApp();
  const t = props.t;
  const backup = async () => {
    const pass = await app.prompt({ title: t('Backup Data'), label: t('Backup password'), password: true, message: t('The backup is encrypted with this password. You need it to restore the backup, also on another computer.') });
    if (!pass) return;
    const p = await app.run(() => api.settings.backup(pass));
    if (p) app.notify(t('Backup saved to {path}', { path: p }), 'success');
  };
  const restore = async () => {
    if (!(await app.confirm({ title: t('Restore Data'), message: t('Restoring replaces all learning data on this computer with the backup and restarts Learning Explorer. Licenses may need to be activated again.'), confirmText: t('Continue'), danger: true }))) return;
    const pass = await app.prompt({ title: t('Restore Data'), label: t('Backup password'), password: true });
    if (!pass) return;
    const ok = await app.run(() => api.settings.restore(pass));
    if (ok) app.notify(t('Restoring... Learning Explorer restarts.'), 'success');
  };
  const clearCache = async () => {
    await app.run(() => api.settings.clearCache(), t('Cache cleared.'));
  };
  return (
    <div className="col">
      <button className="action-btn" onClick={backup} data-testid="backup">
        <Database size={18} /> {t('Backup Data')}
      </button>
      <button className="action-btn" onClick={restore}>
        <RotateCcw size={18} /> {t('Restore Data')}
      </button>
      <button className="action-btn" onClick={clearCache}>
        <Trash2 size={18} /> {t('Clear Cache')}
      </button>
    </div>
  );
}

export function SettingsView() {
  const app = useApp();
  const t = app.t;
  const update = useSettingsUpdate();
  const [tab, setTab] = useState<Tab>(TABS.indexOf(app.params.tab as Tab) >= 0 ? (app.params.tab as Tab) : 'general');
  const [storage, reloadStorage] = useLoad<StorageInfo | null>(() => api.settings.storage(), [tab], null);
  const [runtimes] = useLoad(() => api.system.runtimes(), [tab === 'learning'], null as null | { python: string | null; java: { javac: string; java: string } | null });
  const s = app.settings;

  const learningToggles = (
    <div className="col">
      <Toggle checked={s.autoContinue} onChange={(v) => update({ autoContinue: v })} label={t('Auto-continue to next section')} />
      <Toggle checked={s.showProgress} onChange={(v) => update({ showProgress: v })} label={t('Show learning progress')} />
      <Toggle checked={s.enableNotes} onChange={(v) => update({ enableNotes: v })} label={t('Enable learning notes')} />
      <Toggle checked={s.autoSaveReading} onChange={(v) => update({ autoSaveReading: v })} label={t('Auto-save reading position')} />
    </div>
  );

  return (
    <div className="page" data-testid="settings">
      <PageHeader icon={SettingsIcon} title={t('Settings')} subtitle={t('Preferences of Learning Explorer on this computer')} />
      <Tabs
        tabs={[
          { id: 'general', label: t('General'), icon: Sliders },
          { id: 'learning', label: t('Learning'), icon: BookOpen },
          { id: 'license', label: t('License & QR'), icon: QrCode },
          { id: 'sync', label: t('Synchronization'), icon: ArrowLeftRight },
          { id: 'storage', label: t('Storage'), icon: HardDrive },
          { id: 'security', label: t('Security'), icon: ShieldCheck },
          { id: 'language', label: t('Language'), icon: Languages },
          { id: 'backup', label: t('Backup & Restore'), icon: Database },
          { id: 'about', label: t('About'), icon: Info }
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'general' && (
        <div className="grid cols-3">
          <Card title={t('General Settings')} icon={Sliders}>
            <div className="form-grid narrow">
              <label>{t('Application Name')}</label>
              <CommitInput value={s.applicationName} onCommit={(v) => update({ applicationName: v })} />
              <label>{t('Student Name')}</label>
              <CommitInput value={app.student.displayName} onCommit={(v) => app.run(() => api.auth.updateProfile(v), t('Settings saved.')).then((a) => a && app.setStudent(a))} />
              <label>{t('Initial Learning Score')}</label>
              <div className="row">
                <strong>{INITIAL_LEARNING_SCORE}</strong> <span className="muted small">{t('points')}</span>
              </div>
            </div>
            <div className="col mt">
              <Toggle checked={s.rememberLastCourse} onChange={(v) => update({ rememberLastCourse: v })} label={t('Remember Last Course')} />
              <Toggle checked={s.startWithHome} onChange={(v) => update({ startWithHome: v })} label={t('Start with Home Page')} />
            </div>
          </Card>
          <Card title={t('Learning Preferences')} icon={BookOpen}>
            {learningToggles}
          </Card>
          <Card title={t('Language')} icon={Globe}>
            <LanguagePicker t={t} />
          </Card>
          <Card title={t('Storage & Data')} icon={HardDrive}>
            <StorageCard t={t} storage={storage} onChanged={reloadStorage} />
          </Card>
          <Card title={t('Theme')} icon={Palette}>
            <ThemePicker t={t} />
          </Card>
          <Card title={t('Backup & Maintenance')} icon={Archive}>
            <BackupPanel t={t} />
          </Card>
        </div>
      )}
      {tab === 'learning' && (
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)' }}>
          <div className="col">
            <Card title={t('Learning Preferences')} icon={BookOpen}>
              {learningToggles}
              <Toggle checked={s.practiceRevealAnswers} onChange={(v) => update({ practiceRevealAnswers: v })} label={t('Show correct answers after checking a practice question')} />
              <div className="field mt">
                <CommitRange
                  min={70}
                  max={200}
                  step={10}
                  value={s.fontScale}
                  onCommit={(v) => update({ fontScale: v })}
                  label={(v) => (
                    <>
                      {t('Reading text size')} ({v}%)
                    </>
                  )}
                />
              </div>
            </Card>
            <Card title={t('Running code examples')} icon={Sliders}>
              <div className="form-grid narrow">
                <label>Python</label>
                <CommitInput value={s.pythonPath} placeholder={runtimes && runtimes.python ? runtimes.python : t('Not found')} onCommit={(v) => update({ pythonPath: v })} />
                <label>JDK</label>
                <CommitInput value={s.javaHome} placeholder={runtimes && runtimes.java ? runtimes.java.javac : t('Not found')} onCommit={(v) => update({ javaHome: v })} />
                <label>{t('Time limit')}</label>
                <div className="row">
                  <CommitInput type="number" style={{ width: 90 }} min={1} max={60} value={String(s.codeTimeoutSeconds)} onCommit={(v) => v.trim() && update({ codeTimeoutSeconds: Number(v) })} />
                  <span className="small muted">{t('seconds')}</span>
                </div>
              </div>
              <div className="small muted mt">{t('JavaScript and HTML run inside the app; Python and Java need the runtime installed on this computer.')}</div>
            </Card>
          </div>
          <Card title={t('Learning score rules')} icon={Sliders}>
            <RulesEditor t={t} />
          </Card>
        </div>
      )}
      {tab === 'license' && <LicensePanel t={t} />}
      {tab === 'sync' && <SyncPanel t={t} />}
      {tab === 'storage' && (
        <div className="grid cols-2">
          <Card title={t('Storage & Data')} icon={HardDrive}>
            <StorageCard t={t} storage={storage} detailed onChanged={reloadStorage} />
          </Card>
          <Card title={t('Maintenance')} icon={Archive}>
            <BackupPanel t={t} />
          </Card>
        </div>
      )}
      {tab === 'security' && <SecurityPanel t={t} />}
      {tab === 'language' && (
        <div className="grid cols-2">
          <Card title={t('Language')} icon={Globe}>
            <LanguagePicker t={t} />
            <div className="small muted mt">{t('Course content is shown in the language it was written in.')}</div>
          </Card>
          <Card title={t('Theme')} icon={Palette}>
            <ThemePicker t={t} />
          </Card>
        </div>
      )}
      {tab === 'backup' && (
        <div className="grid cols-2">
          <Card title={t('Backup & Restore')} icon={Database}>
            <BackupPanel t={t} />
          </Card>
          <Card title={t('About backups')} icon={Info}>
            <div className="small">
              <p>{t('A backup contains your accounts, learning progress, notes, results, learning score history and settings. Course packages are not included; keep the .pau files or import them again.')}</p>
              <p>{t('Backups are encrypted with the password you choose (AES-256-GCM, scrypt).')}</p>
            </div>
          </Card>
        </div>
      )}
      {tab === 'about' && (
        <Card>
          <div className="row">
            <Info size={20} />
            <span className="grow">{t('Version, system information and licenses of this application.')}</span>
            <button className="btn primary" onClick={() => app.navigate('about')}>
              {t('Open About')}
            </button>
          </div>
        </Card>
      )}
    </div>
  );
}
