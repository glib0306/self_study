/**
 * Course licenses (SRS 6.5, 6.6): status, QR purchase workflow, activation
 * by scanning, opening or pasting the license QR code, verification and
 * re-binding. Only older (payload version 1) licenses also ask for the license
 * number; the field appears after such a QR code has been read.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  BadgeCheck,
  Camera as CameraIcon,
  CheckCircle2,
  ClipboardCopy,
  FileText,
  Image as ImageIcon,
  Infinity as InfinityIcon,
  Info,
  KeyRound,
  Laptop,
  ListChecks,
  QrCode,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  ShieldOff,
  ShoppingCart,
  Trash2,
  XCircle
} from 'lucide-react';
import { CourseSummary, LicenseInfo, PurchaseRequest } from '../../shared/browser';
import { api } from '../lib/api';
import { Translate, useApp, useLoad } from '../lib/app';
import { errorMessage, formatDate, formatDateTime } from '../lib/format';
import { Camera, CameraHandle } from '../components/Camera';
import { Badge, Card, CourseIcon, Empty, Modal, PageHeader, Spinner, Tabs } from '../components/ui';

type Tab = 'status' | 'activate' | 'verify' | 'mine' | 'about';

type Inspection = Awaited<ReturnType<typeof api.licenses.inspect>>;

function stateBadge(l: LicenseInfo | null, t: Translate) {
  if (!l) return <Badge color="gray">{t('Not licensed')}</Badge>;
  if (l.state === 'active') return <Badge color="green">{t('Active')}</Badge>;
  if (l.state === 'expired') return <Badge color="amber">{t('Expired')}</Badge>;
  if (l.state === 'revoked' && l.serverStatus) return <Badge color="red">{t('Revoked by the administrator')}</Badge>;
  if (l.state === 'deactivated') return <Badge color="red">{t('Deactivated by the administrator')}</Badge>;
  return <Badge color="red">{t('Invalid')}</Badge>;
}

const SERVER_STATUS_LABEL: Record<string, string> = {
  issued: 'Issued',
  activated: 'Activated',
  deactivated: 'Deactivated by the administrator',
  revoked: 'Revoked by the administrator'
};

function QrScanner(props: { onText: (text: string) => void; onClose: () => void; t: Translate }) {
  const cam = useRef<CameraHandle>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => {
      const text = cam.current && cam.current.scanQr();
      if (text) {
        window.clearInterval(timer);
        props.onText(text);
      }
    }, 300);
    return () => window.clearInterval(timer);
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal title={props.t('Scan license QR code')} onClose={props.onClose} size="wide">
      <Camera ref={cam} mirrored={false} height={360} onReady={() => setReady(true)} onError={(m) => setError(props.t(m))} overlay={<div className="qr-guide" />} />
      <div className={'alert mt ' + (error ? 'error' : 'info')}>{error || props.t('Hold the license QR code in front of the camera.')}</div>
    </Modal>
  );
}

/** Ways to get the license QR text into the app: camera, image file, text file or paste. */
function TokenInput(props: { value: string; onChange: (v: string) => void; t: Translate }) {
  const app = useApp();
  const t = props.t;
  const [scan, setScan] = useState(false);
  return (
    <div className="col">
      <div className="row wrap">
        <button className="btn" onClick={() => setScan(true)}>
          <CameraIcon size={16} /> {t('Scan with camera')}
        </button>
        <button className="btn" onClick={() => app.run(() => api.licenses.readQrImage()).then((x) => x && props.onChange(x))} data-testid="qr-image">
          <ImageIcon size={16} /> {t('Open QR image')}
        </button>
        <button className="btn" onClick={() => app.run(() => api.licenses.readLicenseFile()).then((x) => x && props.onChange(x))}>
          <FileText size={16} /> {t('Open license file')}
        </button>
      </div>
      <textarea className="textarea mono small" rows={3} placeholder={t('...or paste the license code (SLSP1.... or SLSP2....)')} value={props.value} onChange={(e) => props.onChange(e.target.value.replace(/\s+/g, ''))} data-testid="token" />
      {scan && (
        <QrScanner
          t={t}
          onClose={() => setScan(false)}
          onText={(x) => {
            setScan(false);
            props.onChange(x);
          }}
        />
      )}
    </div>
  );
}

function InspectionBox(props: { info: Inspection | null; error: string | null; t: Translate }) {
  const t = props.t;
  if (props.error)
    return (
      <div className="alert error" data-testid="inspect-error">
        <XCircle size={18} /> {t(props.error)}
      </div>
    );
  if (!props.info) return null;
  const i = props.info;
  return (
    <div className={'alert ' + (i.problem ? 'warn' : 'ok')} data-testid="inspect-result">
      {i.problem ? <Info size={18} /> : <CheckCircle2 size={18} />}
      <div>
        <div>
          <strong>{i.courseTitle || t('Course not installed')}</strong> · {i.type === 'machine_bound' ? t('Machine-bound') : t('Floating')}
          {i.bindId ? ' · ' + i.bindId : ''} · {i.expiresAt ? t('valid until {d}', { d: formatDate(i.expiresAt) }) : t('Permanent')}
        </div>
        <div>{i.problem ? t(i.problem) : t('The license signature is valid and it matches this device and course.')}</div>
      </div>
    </div>
  );
}

function PurchasePanel(props: { course: CourseSummary | null; t: Translate; rebind?: LicenseInfo | null }) {
  const app = useApp();
  const t = props.t;
  const [req, setReq] = useState<PurchaseRequest | null>(null);
  useEffect(() => {
    setReq(null);
    if (props.course) api.licenses.purchaseRequest(props.course.courseId, props.rebind ? props.rebind.id : null).then(setReq).catch((e) => app.notify(errorMessage(e), 'error'));
  }, [props.course && props.course.courseId, props.rebind && props.rebind.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!props.course) return <Empty title={t('Select a course')} />;
  return (
    <div className="row" style={{ alignItems: 'flex-start', gap: 18 }}>
      <div className="qr-box lg">{req ? <img src={req.qrDataUrl} alt="Purchase request QR" data-testid="purchase-qr" /> : <Spinner />}</div>
      <div className="col grow">
        <div className="small muted">
          {props.rebind
            ? t('Send this request to your teacher or the license administrator to move your license to this device.')
            : t('Show this QR code to your teacher or the license administrator, or send them the request file. It contains only the course and this device ID — no password or key.')}
        </div>
        <div className="kv">
          <div>{t('Course')}</div>
          <div>{props.course.title}</div>
          <div>{t('Device ID')}</div>
          <div className="mono" data-testid="machine-id">
            {req ? req.machineId : '...'}
          </div>
        </div>
        <div className="row wrap">
          <button className="btn" onClick={() => req &&
                navigator.clipboard
                  .writeText(req.machineId)
                  .then(() => app.notify(t('Device ID copied.'), 'success'))
                  .catch(() => app.notify(t('Could not copy to the clipboard. Select the device ID and copy it manually.'), 'error'))}>
            <ClipboardCopy size={16} /> {t('Copy device ID')}
          </button>
          <button className="btn" onClick={() => props.course && app.run(() => api.licenses.savePurchaseRequest(props.course!.courseId, props.rebind ? props.rebind.id : null)).then((p) => p && app.notify(t('Saved to {path}', { path: p }), 'success'))}>
            <FileText size={16} /> {t('Save request file')}
          </button>
        </div>
      </div>
    </div>
  );
}

function ActivatePanel(props: { courses: CourseSummary[]; initialCourseId: string | null; t: Translate; onActivated: () => void }) {
  const app = useApp();
  const t = props.t;
  const [courseId, setCourseId] = useState<string | null>(props.initialCourseId || (props.courses[0] ? props.courses[0].courseId : null));
  const [token, setToken] = useState('');
  const [number, setNumber] = useState('');
  const [info, setInfo] = useState<Inspection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const course = props.courses.find((c) => c.courseId === courseId) || null;

  useEffect(() => {
    if (!courseId && props.courses[0]) setCourseId(props.courses[0].courseId);
  }, [props.courses, courseId]);

  useEffect(() => {
    setInfo(null);
    setError(null);
    setNumber('');
    if (!token) return;
    // Typing or pasting changes the token quickly: only the answer for the current text counts.
    let alive = true;
    api.licenses
      .inspect(token)
      .then((i) => {
        if (!alive) return;
        setInfo(i);
        if (i.courseId && props.courses.some((c) => c.courseId === i.courseId)) setCourseId(i.courseId);
      })
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  // The number field is shown only once the QR code was read and turned out to be an older (version 1) license.
  const needsNumber = !!info && !error && !info.problem && info.needsNumber;
  const canActivate = !busy && !!token && !!info && !error && !info.problem && (!needsNumber || !!number.trim());

  const activate = async () => {
    if (!canActivate) return;
    setBusy(true);
    const r = await app.run(() => api.licenses.activate(token, needsNumber ? number : null), t('License activated. The course is now available.'));
    setBusy(false);
    if (r) {
      setToken('');
      setNumber('');
      app.bump();
      props.onActivated();
    }
  };

  if (props.courses.length === 0)
    return (
      <Card>
        <Empty icon={QrCode} title={t('No course imported')} hint={t('Import the course package (.pau) first; then activate its license here.')} action={<button className="btn primary" onClick={() => app.navigate('courses')}>{t('Go to My Courses')}</button>} />
      </Card>
    );
  return (
    <div className="grid cols-2">
      <Card title={<span>1. {t('Request a license (purchase)')}</span>} icon={ShoppingCart}>
        <div className="field mb">
          <label>{t('Course')}</label>
          <select className="select" value={courseId || ''} onChange={(e) => setCourseId(e.target.value)} data-testid="activate-course">
            {props.courses.map((c) => (
              <option key={c.courseId} value={c.courseId}>
                {c.title} (v{c.versionLabel}){c.authorized ? ' ✓' : ''}
              </option>
            ))}
          </select>
        </div>
        <PurchasePanel course={course} t={t} />
      </Card>
      <Card title={<span>2. {t('Activate the license you received')}</span>} icon={KeyRound}>
        <div className="field">
          <label>{t('License QR code')}</label>
          <TokenInput value={token} onChange={setToken} t={t} />
        </div>
        <div className="mt">
          <InspectionBox info={info} error={error} t={t} />
        </div>
        {needsNumber && (
          <div className="field mt">
            <label>{t('License number')}</label>
            <input
              className="input mono"
              placeholder="CP-XXXX-XXXX-XXXX-XXXX"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') activate();
              }}
              data-testid="license-number"
            />
            <div className="small muted" data-testid="older-license-note">
              {t('Older license: enter the license number you received.')}
            </div>
          </div>
        )}
        <button className="btn primary lg block mt" disabled={!canActivate} onClick={activate} data-testid="activate">
          {busy ? <Spinner /> : <BadgeCheck size={18} />} {t('Activate')}
        </button>
        {!busy && !canActivate && (
          <div className="small muted mt-sm">
            {!token
              ? t('Scan, open or paste the license QR code. It activates the course on this device.')
              : error || (info && info.problem)
              ? t('This license code cannot be used. See the message above.')
              : !info
              ? t('Checking the license QR code...')
              : needsNumber && !number.trim()
              ? t('Enter the license number to activate.')
              : ''}
          </div>
        )}
      </Card>
    </div>
  );
}

export function LicenseView() {
  const app = useApp();
  const t = app.t;
  const [tab, setTab] = useState<Tab>((app.params.tab as Tab) || 'status');
  const [licenses, reloadLicenses] = useLoad<LicenseInfo[]>(() => api.licenses.list(), [app.version], []);
  const [courses] = useLoad<CourseSummary[]>(() => api.library.list(), [app.version], []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [rebind, setRebind] = useState<LicenseInfo | null>(null);
  const [verifyToken, setVerifyToken] = useState('');
  const [verifyInfo, setVerifyInfo] = useState<Inspection | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const active = licenses.filter((l) => l.state === 'active');
  const blocked = licenses.filter((l) => !!l.serverStatus && (l.state === 'revoked' || l.state === 'deactivated'));
  const sel = licenses.find((l) => l.id === selectedId) || active[0] || licenses[0] || null;

  useEffect(() => {
    setQr(null);
    if (sel) api.licenses.tokenQr(sel.id).then(setQr).catch(() => undefined);
  }, [sel && sel.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setVerifyInfo(null);
    setVerifyError(null);
    if (!verifyToken) return;
    let alive = true;
    api.licenses
      .inspect(verifyToken)
      .then((i) => alive && setVerifyInfo(i))
      .catch((e) => alive && setVerifyError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [verifyToken]);

  const verify = async (l: LicenseInfo) => {
    const r = await app.run(() => api.licenses.verify(l.courseId));
    if (r) {
      app.notify(r.state === 'active' ? t('License verified: authorized for this device.') : t(r.stateReason), r.state === 'active' ? 'success' : 'error');
      reloadLicenses();
    }
  };

  const remove = async (l: LicenseInfo) => {
    const message = l.qrOnly
      ? t('Remove the license of "{title}" from this device? You need the license QR code to activate it again.', { title: l.courseTitle })
      : t('Remove the license of "{title}" from this device? You need the QR code and license number to activate it again.', { title: l.courseTitle });
    const ok = await app.confirm({ title: t('Deactivate license'), message, confirmText: t('Deactivate'), danger: true });
    if (ok && (await app.run(() => api.licenses.remove(l.id))) !== undefined) {
      app.bump();
      reloadLicenses();
    }
  };

  const permanent = active.length > 0 && active.every((l) => !l.expiresAt);
  const nextExpiry = active.filter((l) => l.expiresAt).map((l) => l.expiresAt as string).sort()[0];

  return (
    <div className="page" data-testid="license">
      <PageHeader icon={QrCode} title={t('License (QR)')} subtitle={t('Course authorization for this device')} />
      <Tabs
        tabs={[
          { id: 'status', label: t('License Status'), icon: ShieldCheck },
          { id: 'activate', label: t('Activate License'), icon: KeyRound },
          { id: 'verify', label: t('Verify (QR)'), icon: ScanLine },
          { id: 'mine', label: t('My Licenses'), icon: ListChecks },
          { id: 'about', label: t('About Licensing'), icon: Info }
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'status' && (
        <>
          {blocked.length > 0 && (
            <div className="alert error mb" data-testid="license-blocked">
              <ShieldOff size={18} />
              <div>
                {blocked.map((l) => (
                  <div key={l.id}>
                    <strong>{l.courseTitle}</strong>: {t(l.stateReason)}
                    {l.serverReason ? ' (' + l.serverReason + ')' : ''}
                  </div>
                ))}
                <div className="small">{t('The course cannot be opened and its assessments cannot be started. Contact the administrator.')}</div>
              </div>
            </div>
          )}
          <div className="grid cols-3 mb">
            <div className={'stat ' + (active.length ? 'green' : 'amber')}>
              <div className="stat-icon">{active.length ? <ShieldCheck size={28} /> : <XCircle size={28} />}</div>
              <div>
                <div className="stat-label">{t('License Status')}</div>
                <div className="stat-value" data-testid="license-status">
                  {active.length ? t('Authorized') : t('Not authorized')}
                </div>
              </div>
            </div>
            <div className="stat blue">
              <div className="stat-icon">
                <ListChecks size={28} />
              </div>
              <div>
                <div className="stat-label">{t('Licensed Courses')}</div>
                <div className="stat-value">{active.length}</div>
              </div>
            </div>
            <div className="stat purple">
              <div className="stat-icon">
                <InfinityIcon size={28} />
              </div>
              <div>
                <div className="stat-label">{t('License Validity')}</div>
                <div className="stat-value">{permanent ? t('Permanent') + ' ∞' : nextExpiry ? formatDate(nextExpiry) : '-'}</div>
              </div>
            </div>
          </div>
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 0.9fr)' }}>
            <Card
              title={t('License Information')}
              icon={KeyRound}
              actions={
                licenses.length > 1 && (
                  <select className="select" style={{ width: 200 }} value={sel ? sel.id : ''} onChange={(e) => setSelectedId(e.target.value)}>
                    {licenses.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.courseTitle}
                      </option>
                    ))}
                  </select>
                )
              }
            >
              {!sel ? (
                <Empty title={t('No license activated yet')} action={<button className="btn primary" onClick={() => setTab('activate')}>{t('Activate New License')}</button>} />
              ) : (
                <div className="kv wide">
                  <div>{t('Course')}</div>
                  <div>{sel.courseTitle}</div>
                  <div>{t('License Number')}</div>
                  <div className={sel.maskedNumber ? 'mono' : 'muted'}>{sel.maskedNumber || t('Not needed (QR code only)')}</div>
                  <div>{t('License ID')}</div>
                  <div className="mono small">{sel.id}</div>
                  <div>{t('License Type')}</div>
                  <div>{sel.type === 'machine_bound' ? t('Machine-bound') : t('Floating')}</div>
                  <div>{t('Bound Device')}</div>
                  <div>
                    {sel.bindId ? (
                      <>
                        <span className="mono">{sel.bindId}</span> {sel.boundToThisDevice && <span className="muted">({t('This Device')})</span>}
                      </>
                    ) : (
                      '-'
                    )}
                  </div>
                  <div>{t('Activation Date')}</div>
                  <div>{formatDateTime(sel.activatedAt)}</div>
                  <div>{t('Expiration')}</div>
                  <div>{sel.expiresAt ? formatDate(sel.expiresAt) : t('Permanent') + ' ∞'}</div>
                  <div>{t('Last verified')}</div>
                  <div>{formatDateTime(sel.lastVerifiedAt)}</div>
                  <div>{t('Status')}</div>
                  <div>
                    {stateBadge(sel, t)} {sel.state !== 'active' && <span className="small muted">{t(sel.stateReason)}</span>}
                  </div>
                  {sel.serverStatus && (
                    <>
                      <div>{t('Administrator status')}</div>
                      <div>
                        {t(SERVER_STATUS_LABEL[sel.serverStatus])} · {formatDateTime(sel.serverStatusAt)}
                        {sel.serverReason && <div className="small muted">{sel.serverReason}</div>}
                      </div>
                    </>
                  )}
                </div>
              )}
            </Card>
            <Card title={t('QR License')} icon={QrCode}>
              <div className="col" style={{ alignItems: 'center' }}>
                <div className="qr-box lg">{qr ? <img src={qr} alt="License QR" /> : sel ? <Spinner /> : <QrCode size={48} color="var(--slate-300)" />}</div>
                <div className="small muted center">
                  {!sel || sel.qrOnly
                    ? t('This QR code activates the course on its licensed device. Keep it private.')
                    : t('This older license also needs its license number to activate the course again.')}
                </div>
                <button className="btn primary" disabled={!sel} onClick={() => sel && verify(sel)} data-testid="scan-verify">
                  <ScanLine size={16} /> {t('Scan & Verify')}
                </button>
              </div>
            </Card>
            <Card title={t('License Actions')} icon={ShieldCheck}>
              <div className="col">
                <button className="action-btn" onClick={() => setTab('activate')}>
                  <KeyRound size={18} /> {t('Activate New License')}
                </button>
                <button className="action-btn" disabled={!sel} onClick={() => sel && setRebind(sel)}>
                  <Laptop size={18} /> {t('Rebind to This Device')}
                </button>
                <button className="action-btn" onClick={() => setTab('verify')}>
                  <ScanLine size={18} /> {t('Verify License (QR)')}
                </button>
                <button className="action-btn" onClick={() => setTab('activate')}>
                  <ShoppingCart size={18} /> {t('Buy a course license')}
                </button>
              </div>
            </Card>
          </div>
          <Card title={t('Licensed Courses')} icon={ListChecks} className="mt">
            <LicenseTable licenses={licenses} t={t} onVerify={verify} onRemove={remove} />
          </Card>
        </>
      )}
      {tab === 'activate' && <ActivatePanel courses={courses} initialCourseId={app.params.courseId || null} t={t} onActivated={() => setTab('status')} />}
      {tab === 'verify' && (
        <div className="grid cols-2">
          <Card title={t('Verify a license QR code')} icon={ScanLine}>
            <TokenInput value={verifyToken} onChange={setVerifyToken} t={t} />
            <div className="mt">
              <InspectionBox info={verifyInfo} error={verifyError} t={t} />
            </div>
          </Card>
          <Card title={t('Verify installed licenses')} icon={ShieldCheck}>
            {licenses.length === 0 ? (
              <Empty title={t('No license activated yet')} />
            ) : (
              licenses.map((l) => (
                <div key={l.id} className="row mb">
                  <span className="grow ellipsis">{l.courseTitle}</span>
                  {stateBadge(l, t)}
                  <button className="btn sm" onClick={() => verify(l)}>
                    <RefreshCw size={14} /> {t('Verify')}
                  </button>
                </div>
              ))
            )}
          </Card>
        </div>
      )}
      {tab === 'mine' && (
        <Card title={t('My Licenses')} icon={ListChecks}>
          <LicenseTable licenses={licenses} t={t} onVerify={verify} onRemove={remove} full />
        </Card>
      )}
      {tab === 'about' && (
        <Card title={t('About Licensing')} icon={Info}>
          <div className="about-text">
            <p>{t('Each course package is encrypted. To open a course on this computer you need a license for it, issued by your teacher or the course provider.')}</p>
            <ol>
              <li>{t('Import the course package (.pau) on the My Courses or Downloads page.')}</li>
              <li>{t('On Activate License, show the purchase QR code or send the request file. It contains only the course and this device ID.')}</li>
              <li>{t('You receive a license QR code (as an image or a license file).')}</li>
              <li>{t('Scan, open or paste the QR code and activate. No number needs to be typed. The license is verified (publisher signature, course version, this device and the validity date) before the course opens.')}</li>
              <li>{t('Older licenses were issued with a separate license number: the app asks for it only when such a QR code is read.')}</li>
            </ol>
            <p>{t('Licenses are checked again every time a course is opened. Licenses for another device, another course version, expired licenses or modified licenses are rejected.')}</p>
            <p>{t('Your device ID is derived from the Windows installation and reveals no hardware serial numbers.')}</p>
          </div>
        </Card>
      )}
      {rebind && (
        <Modal title={t('Rebind to This Device')} onClose={() => setRebind(null)} size="wide">
          <PurchasePanel course={courses.find((c) => c.courseId === rebind.courseId) || null} t={t} rebind={rebind} />
          <div className="alert info mt">{t('When you receive the new license for this device, activate it on the Activate License tab.')}</div>
        </Modal>
      )}
    </div>
  );
}

function LicenseTable(props: { licenses: LicenseInfo[]; t: Translate; onVerify: (l: LicenseInfo) => void; onRemove: (l: LicenseInfo) => void; full?: boolean }) {
  const t = props.t;
  if (props.licenses.length === 0) return <Empty title={t('No license activated yet')} />;
  return (
    <div className="table-wrap">
      <table className="table" data-testid="license-table">
        <thead>
          <tr>
            <th>{t('Course')}</th>
            <th>{t('License Number')}</th>
            <th>{t('Type')}</th>
            <th>{t('Device')}</th>
            <th>{t('Activated')}</th>
            <th>{t('Expires')}</th>
            <th>{t('Status')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {props.licenses.map((l) => (
            <tr key={l.id}>
              <td>
                <div className="row">
                  <CourseIcon title={l.courseTitle} hue={0} size={28} />
                  <span>{l.courseTitle}</span>
                </div>
              </td>
              <td className={l.maskedNumber ? 'mono small' : 'small muted'}>{l.maskedNumber || t('QR code only')}</td>
              <td>{l.type === 'machine_bound' ? t('Machine-bound') : t('Floating')}</td>
              <td className="mono small">{l.bindId ? l.bindId + (l.boundToThisDevice ? ' ✓' : '') : '-'}</td>
              <td>{formatDate(l.activatedAt)}</td>
              <td>{l.expiresAt ? formatDate(l.expiresAt) : t('Permanent')}</td>
              <td title={t(l.stateReason) + (l.serverReason ? ' (' + l.serverReason + ')' : '')}>{stateBadge(l, t)}</td>
              <td>
                <div className="row" style={{ gap: 4 }}>
                  <button className="btn sm" onClick={() => props.onVerify(l)}>
                    {t('Verify')}
                  </button>
                  {props.full && (
                    <button className="icon-btn danger" title={t('Deactivate')} onClick={() => props.onRemove(l)}>
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
