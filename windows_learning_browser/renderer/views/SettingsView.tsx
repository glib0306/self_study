/**
 * Settings: general, learning preferences and the fixed learning-score
 * rules (SRS 6.3), security (password, face sign-in consent), language,
 * and synchronisation with
 * the administrator by file exchange (shared/syncfile.ts).
 */
import React, { useState } from 'react';
import {
  ArrowLeftRight,
  Archive,
  BookOpen,
  FileDown,
  FileInput,
  Globe,
  Info,
  KeyRound,
  Lock,
  Monitor,
  Moon,
  Palette,
  ScanFace,
  Settings as SettingsIcon,
  ShieldCheck,
  ShieldOff,
  Sliders,
  Sun,
  Trash2,
  UserX
} from 'lucide-react';
import { BrowserSettings, INITIAL_LEARNING_SCORE, StatusImportResult, SyncStatus, ThemeMode, UiLanguage } from '../../shared/browser';
import { api } from '../lib/api';
import { Translate, useApp, useLoad } from '../lib/app';
import { formatDateTime } from '../lib/format';
import { FaceEnrollDialog } from '../components/FaceEnroll';
import { Badge, Card, CommitInput, CommitRange, PageHeader, Tabs, Toggle } from '../components/ui';

type Tab = 'general' | 'learning' | 'sync' | 'security';
const TABS: Tab[] = ['general', 'learning', 'sync', 'security'];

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

function RulesEditor(props: { t: Translate }) {
  const app = useApp();
  const t = props.t;
  const rules = app.settings.scoreRules;
  const row = (label: string, value: number | string, hint: string) => (
    <>
      <label>{t(label)}</label>
      <div className="row">
        <input className="input" style={{ width: 110 }} value={value} readOnly tabIndex={-1} />
        <span className="small muted">{t(hint)}</span>
      </div>
    </>
  );
  return (
    <div data-testid="score-rules">
      <div className="alert info mb">
        <Info size={18} />
        <div>{t('Every student starts with {n} points. These rules are fixed. If the learning score falls to 0 or less, studying is locked until a score code from the license administrator adds points.', { n: INITIAL_LEARNING_SCORE })}</div>
      </div>
      <div className="form-grid">
        {row('Initial Learning Score', INITIAL_LEARNING_SCORE, 'points')}
        {row('Minimum score', rules.minScore, 'points')}
        {row('Maximum score', rules.maxScore, 'points')}
        {row('Section completed', rules.sectionCompleted, 'points, first completion of each section')}
        {row('Practice answer correct', rules.practiceCorrect, 'points')}
        {row('Practice answer wrong', rules.practiceWrong, 'points')}
        {row('Assessment passed', rules.examPassed, 'points')}
        {row('Assessment not passed', rules.examFailed, 'points')}
        {row('Perfect score bonus', rules.examPerfect, 'points for 100%')}
        {row('Points per % above passing', rules.examPercentFactor, 'points per percentage point (negative below passing)')}
        {row('First attempt only', rules.firstAttemptOnly ? t('Yes') : t('No'), 'Only the first attempt of a practice question or assessment changes the score')}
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

function importSummary(r: StatusImportResult, t: Translate): string {
  return t('{applied} applied · ignored: {older} not newer, {unknown} not on this device, {scope} out of scope', { applied: r.applied, older: r.older, unknown: r.unknown, scope: r.outOfScope });
}

/** Synchronisation card: export changes for the administrator, import license status. */
function SyncPanel(props: { t: Translate }) {
  const app = useApp();
  const t = props.t;
  const [status, reload] = useLoad<SyncStatus | null>(() => api.sync.status(), [app.version], null);
  const exportFile = async () => {
    const r = await app.run(() => api.sync.exportFile(false));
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
          <button className="action-btn" onClick={exportFile} disabled={!!status && status.pendingChanges === 0} data-testid="sync-export">
            <FileDown size={18} /> {t('Export sync file...')}
          </button>
          <button className="action-btn" onClick={importStatus} data-testid="sync-import-status">
            <FileInput size={18} /> {t('Import license status file...')}
          </button>
        </div>
      </Card>
    </div>
  );
}


export function SettingsView() {
  const app = useApp();
  const t = app.t;
  const update = useSettingsUpdate();
  const [tab, setTab] = useState<Tab>(TABS.indexOf(app.params.tab as Tab) >= 0 ? (app.params.tab as Tab) : 'general');
  const s = app.settings;

  return (
    <div className="page" data-testid="settings">
      <PageHeader icon={SettingsIcon} title={t('Settings')} subtitle={t('Preferences of Learning Explorer on this computer')} />
      <Tabs
        tabs={[
          { id: 'general', label: t('General'), icon: Sliders },
          { id: 'learning', label: t('Learning'), icon: BookOpen },
          { id: 'sync', label: t('Synchronization'), icon: ArrowLeftRight },
          { id: 'security', label: t('Security'), icon: ShieldCheck }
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
            </div>
          </Card>
          <Card title={t('Language')} icon={Globe}>
            <LanguagePicker t={t} />
          </Card>
          <Card title={t('Theme')} icon={Palette}>
            <ThemePicker t={t} />
          </Card>
        </div>
      )}
      {tab === 'learning' && (
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)' }}>
          <div className="col">
            <Card title={t('Learning Preferences')} icon={BookOpen}>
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
          </div>
          <Card title={t('Learning score rules')} icon={Sliders}>
            <RulesEditor t={t} />
          </Card>
        </div>
      )}
      {tab === 'sync' && <SyncPanel t={t} />}
      {tab === 'security' && <SecurityPanel t={t} />}
    </div>
  );
}
