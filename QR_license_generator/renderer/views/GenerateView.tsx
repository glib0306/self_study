/**
 * Generate License: batches of license numbers with QR codes for a course
 * package, and licenses for purchase requests from Learning Browsers.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CalendarDays,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Hash,
  Image as ImageIcon,
  Info,
  Layers,
  Monitor,
  Printer,
  QrCode,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Tag,
  Database,
  Inbox
} from 'lucide-react';
import { CoursePackage, GenerateResult, IssuerStatus, LICENSE_KIND_LABELS, LicenseDetail, LicenseKind, PurchaseRequestInfo, Student } from '../../shared/generator';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { errorMessage, formatDate, localDateInDays } from '../lib/format';
import { Card, Check, CopyButton, PageHeader } from '../components/ui';

/** Local date in a number of days (expiry dates are local calendar days). */
const addDays = localDateInDays;

/** Example number for the preview: X shown as random-looking characters. */
function sample(format: string, prefix: string): string {
  const parts = format.split('-');
  const f = prefix && parts.length > 1 && parts[0].indexOf('X') < 0 ? [prefix.toUpperCase()].concat(parts.slice(1)).join('-') : format;
  return f.replace(/X/g, 'X');
}

export function GenerateView() {
  const app = useApp();
  const t = app.t;
  const s = app.settings;
  const [packages] = useLoad<CoursePackage[]>(() => api.packages.list(), [app.version], []);
  const [students] = useLoad<Student[]>(() => api.students.list(), [app.version], []);
  const [issuer] = useLoad<IssuerStatus | null>(() => api.keys.status(), [app.version], null);
  const usable = useMemo(() => packages.filter((p) => p.status === 'active' && p.hasKey), [packages]);
  const linked = !issuer || (!!issuer.certificate && issuer.certificate.state === 'valid');
  const [packageId, setPackageId] = useState('');
  const [kind, setKind] = useState<LicenseKind>('standard');
  const [quantityText, setQuantityText] = useState('100');
  const quantity = Math.floor(Number(quantityText));
  const quantityOk = Number.isInteger(quantity) && quantity >= 1 && quantity <= 10000;
  const [expires, setExpires] = useState(s.defaultValidityDays > 0);
  const [validUntil, setValidUntil] = useState(addDays(s.defaultValidityDays || 365));
  const [bind, setBind] = useState(s.defaultBindToDevice);
  const [prefix, setPrefix] = useState(s.defaultPrefix);
  const [format, setFormat] = useState(s.defaultFormat);
  const [more, setMore] = useState(false);
  const [studentId, setStudentId] = useState('');
  const [devices, setDevices] = useState('');
  const [buyer, setBuyer] = useState('');
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState(s.defaultCurrency);
  const [notes, setNotes] = useState('');
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [busy, setBusy] = useState(false);
  // Purchase request
  const [request, setRequest] = useState(app.params.request || '');
  const [info, setInfo] = useState<PurchaseRequestInfo | null>(null);
  const [requestError, setRequestError] = useState('');
  const [issued, setIssued] = useState<LicenseDetail | null>(null);

  useEffect(() => {
    if (!packageId && usable.length) setPackageId(app.params.packageId && usable.some((p) => p.id === app.params.packageId) ? (app.params.packageId as string) : usable[0].id);
  }, [usable, packageId, app.params.packageId]);

  useEffect(() => {
    if (kind === 'trial') {
      setExpires(true);
      setValidUntil(addDays(30));
    }
  }, [kind]);

  useEffect(() => {
    setInfo(null);
    setIssued(null);
    setRequestError('');
    if (!request.trim()) return;
    const h = setTimeout(() => {
      api.licenses
        .inspectRequest(request)
        .then(setInfo)
        .catch((e: unknown) => {
          // Say why (a device ID alone, an older unsigned request, a changed request...).
          setInfo(null);
          setRequestError(errorMessage(e));
        });
    }, 250);
    return () => clearTimeout(h);
  }, [request]);

  const pkg = usable.find((p) => p.id === packageId) || null;
  // Request codes contain no spaces: one per line (or separated by spaces, commas or semicolons).
  const requestList = devices.split(/[\s,;]+/).map((x) => x.trim()).filter((x) => x);

  const generate = async () => {
    if (!quantityOk) return app.notify(t('The quantity must be 1-10000.'), 'error');
    if (expires && !validUntil) return app.notify(t('Choose the expiration date, or clear "Set Expiration Date".'), 'error');
    setBusy(true);
    const r = await app.run(() =>
      api.licenses.generate({
        packageId,
        kind,
        quantity,
        validUntil: expires ? validUntil : null,
        bindToDevice: bind,
        requests: bind ? requestList : [],
        studentId: studentId || null,
        prefix,
        format,
        buyerName: buyer,
        price: price === '' ? null : Number(price),
        currency,
        notes
      })
    );
    setBusy(false);
    if (r) {
      setResult(r);
      app.bump();
    }
  };

  const loadRequest = async (kindOfSource: 'image' | 'file') => {
    const text = await app.run(() => (kindOfSource === 'image' ? api.licenses.readQrImage() : api.licenses.readRequestFile()));
    if (text) setRequest(text);
  };

  const fulfil = async () => {
    setBusy(true);
    const d = await app.run(
      async () => {
        const r = await api.licenses.fulfilRequest(request, { studentId: studentId || null, buyerName: buyer, price: price === '' ? undefined : Number(price), currency });
        return api.licenses.detail(r.id);
      },
      'License issued for the device.'
    );
    setBusy(false);
    if (d) {
      setIssued(d);
      app.bump();
    }
  };
  const print = async (list: string[]) => {
    const r = await app.run(() => api.licenses.print(list));
    if (r) app.notify(t('{n} license card(s) sent to the printer.', { n: r.count }) + (r.skipped ? ' ' + t('{n} skipped (no QR code yet, or not active).', { n: r.skipped }) : ''), r.skipped ? 'info' : 'success');
  };

  const previewNumber = result && result.preview ? result.preview.number : sample(format, prefix);
  const ids = result ? result.licenseIds : [];

  return (
    <div className="page" data-testid="generate">
      <PageHeader icon={QrCode} title={t('Generate License')} subtitle={t('Create license numbers and QR codes for course packages')} />
      {!linked ? (
        <div className="alert warn mb" data-testid="link-hint">
          <Info size={18} />
          <div className="grow">{t('Link this generator with the Problem Editor first (Settings > License); then import course packages with their .paukey files.')}</div>
          {app.can('settings') && (
            <button className="btn sm" onClick={() => app.navigate('settings', { tab: 'license' })}>
              {t('Open Settings')}
            </button>
          )}
        </div>
      ) : (
        usable.length === 0 && (
          <div className="alert warn mb">
            <Info size={18} />
            <div className="grow">{t('Import an active course package with its key file (.paukey) on the Courses (.pau) page first.')}</div>
            <button className="btn sm" onClick={() => app.navigate('courses')}>
              {t('Open Courses')}
            </button>
          </div>
        )
      )}
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.05fr) minmax(0, 1fr)' }}>
        <Card title={t('License Settings')} icon={Settings2}>
          <div className="form-grid">
            <label>
              <BookOpen size={18} /> {t('Course / Package')}
            </label>
            <select className="select" value={packageId} onChange={(e) => setPackageId(e.target.value)} data-testid="package">
              {usable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} (v{p.versionLabel})
                </option>
              ))}
            </select>
            <label>
              <ShieldCheck size={18} /> {t('License Type')}
            </label>
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value as LicenseKind)}>
              {(Object.keys(LICENSE_KIND_LABELS) as LicenseKind[]).map((k) => (
                <option key={k} value={k}>
                  {t(LICENSE_KIND_LABELS[k])}
                </option>
              ))}
            </select>
            <label>
              <Layers size={18} /> {t('Quantity')}
            </label>
            <input
              className={'input' + (quantityOk ? '' : ' invalid')}
              type="number"
              min={1}
              max={10000}
              value={quantityText}
              onChange={(e) => setQuantityText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !busy && packageId && generate()}
              title={t('The quantity must be 1-10000.')}
              data-testid="quantity"
            />
            <label>
              <CalendarDays size={18} /> {t('Validity Period')}
            </label>
            <div className="col" style={{ gap: 8 }}>
              <Check checked={expires} onChange={setExpires} label={t('Set Expiration Date')} />
              {expires && <input className="input" type="date" value={validUntil} min={addDays(0)} onChange={(e) => setValidUntil(e.target.value)} />}
            </div>
            <label>
              <Monitor size={18} /> {t('Device Binding')}
            </label>
            <div className="row" style={{ gap: 8 }}>
              <Check checked={bind} onChange={setBind} label={t('Bind to Device (Recommended)')} />
              <span title={t('A bound license works only on the Learning Explorer installation that sent the purchase request. Its QR code is created from that signed request.')}>
                <Info size={18} color="#2563eb" />
              </span>
            </div>
            <label>
              <Tag size={18} /> {t('License Prefix')}
            </label>
            <input className="input" value={prefix} maxLength={10} onChange={(e) => setPrefix(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
            <label>
              <Hash size={18} /> {t('Number Format')}
            </label>
            <input className="input mono" value={format} onChange={(e) => setFormat(e.target.value.toUpperCase())} title={t('X = random character (at least 8)')} />
          </div>
          <button className="link-btn mt" onClick={() => setMore(!more)}>
            {more ? t('Hide sales and device details') : t('Sales and device details (optional)')}
          </button>
          {more && (
            <div className="form-grid mt">
              <label>{t('Student')}</label>
              <select className="select" value={studentId} onChange={(e) => setStudentId(e.target.value)}>
                <option value="">{t('(none)')}</option>
                {students.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.studentNo} – {x.name}
                  </option>
                ))}
              </select>
              <label>{t('Purchase requests')}</label>
              <textarea
                className="textarea mono small"
                rows={3}
                disabled={!bind}
                placeholder={t('One purchase request code (SLSP-REQ2...) per line, one per license (optional). A device ID alone is not accepted.')}
                value={devices}
                onChange={(e) => setDevices(e.target.value)}
              />
              <label>{t('Buyer')}</label>
              <input className="input" value={buyer} onChange={(e) => setBuyer(e.target.value)} />
              <label>{t('Price')}</label>
              <div className="row" style={{ gap: 8 }}>
                <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} style={{ maxWidth: 160 }} />
                <input className="input" value={currency} maxLength={8} onChange={(e) => setCurrency(e.target.value.toUpperCase())} style={{ maxWidth: 100 }} />
              </div>
              <label>{t('Notes')}</label>
              <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          )}
        </Card>
        <div className="col" style={{ gap: 16 }}>
          <Card title={t('Preview')} icon={Eye}>
            <div className="preview">
              <div className="qr-box">
                {result && result.preview && result.preview.qrDataUrl ? (
                  <img src={result.preview.qrDataUrl} alt="QR" data-testid="preview-qr" />
                ) : (
                  <div className="qr-placeholder">
                    <QrCode size={64} />
                    <div className="small muted">{t(result ? 'The QR code is created when the license is bound to a device.' : 'Generate to create QR codes')}</div>
                  </div>
                )}
              </div>
              <div className="kv preview-kv">
                <div>
                  <BookOpen size={16} /> {t('Course')}:
                </div>
                <div>{pkg ? pkg.title : '-'}</div>
                <div>
                  <Tag size={16} /> {t('License No.')}:
                </div>
                <div className="mono">{previewNumber}</div>
                <div>
                  <ShieldCheck size={16} /> {t('Type')}:
                </div>
                <div>{t(LICENSE_KIND_LABELS[kind])}</div>
                <div>
                  <CalendarDays size={16} /> {t('Expires')}:
                </div>
                <div>{expires ? (validUntil ? formatDate(validUntil + 'T12:00:00') : '-') : t('Permanent')}</div>
                <div>
                  <Monitor size={16} /> {t('Device Bound')}:
                </div>
                <div>{t(bind ? 'Yes' : 'No (any device)')}</div>
              </div>
            </div>
          </Card>
          <Card title={t('Batch Result')} icon={Layers}>
            {result ? (
              <>
                <div className="alert success" data-testid="batch-result">
                  <CheckCircle2 size={20} /> {t('{n} license numbers generated successfully.', { n: result.generated })}
                </div>
                <div className="mini-stats">
                  <div>
                    <FileText size={22} />
                    <div>
                      <div className="small">{t('Generated')}</div>
                      <strong>{result.generated}</strong>
                    </div>
                  </div>
                  <div>
                    <QrCode size={22} />
                    <div>
                      <div className="small">{t('QR Codes')}</div>
                      <strong>{result.qrCodes}</strong>
                    </div>
                  </div>
                  <div>
                    <Database size={22} />
                    <div>
                      <div className="small">{t('Saved to')}</div>
                      <strong>{t('Local Database')}</strong>
                    </div>
                  </div>
                </div>
                {result.qrCodes > 0 && <div className="small muted mt">{t('Give the student the QR code: scanning it in Learning Explorer activates the license. No license number has to be typed.')}</div>}
                {result.qrCodes < result.generated && (
                  <div className="small muted mt">
                    {t('{n} license(s) wait for a device: bind them on Manage Licenses, or issue them from a purchase request.', { n: result.generated - result.qrCodes })}
                  </div>
                )}
              </>
            ) : (
              <div className="muted small">{t('No batch generated yet.')}</div>
            )}
          </Card>
        </div>
      </div>
      <div className="row action-bar">
        <button className="btn primary lg" style={{ minWidth: 300 }} disabled={busy || !packageId || !quantityOk} onClick={generate} data-testid="generate-btn">
          <QrCode size={20} /> {t(busy ? 'Generating...' : 'Generate License (QR)')}
        </button>
        <button className="btn lg" disabled={!ids.length} onClick={() => app.run(() => api.licenses.exportCsv(ids), 'Exported.')}>
          <Download size={20} /> {t('Export (CSV)')}
        </button>
        <button className="btn lg" disabled={!result || !result.qrCodes} onClick={() => print(ids)}>
          <Printer size={20} /> {t('Print QR Codes')}
        </button>
        <button
          className="btn lg"
          onClick={() => {
            setResult(null);
            setDevices('');
            setNotes('');
          }}
        >
          <RotateCcw size={20} /> {t('Clear')}
        </button>
      </div>

      <Card title={t('Purchase Request (QR)')} icon={Inbox} className="mt">
        <div className="muted small mb">
          {t('A student shows the purchase QR code from Learning Explorer (License (QR) > Buy a course license) or sends the request file. It contains the course, the device ID and the public keys of that installation, signed by it; the license is encrypted to those keys.')}
        </div>
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)' }}>
          <div className="col" style={{ gap: 8 }}>
            <textarea className="textarea mono small" rows={3} placeholder="SLSP-REQ2...." value={request} onChange={(e) => setRequest(e.target.value.trim())} data-testid="request" />
            {requestError && <div className="alert warn small">{t(requestError)}</div>}
            <div className="row wrap" style={{ gap: 8 }}>
              <button className="btn" onClick={() => loadRequest('image')}>
                <ImageIcon size={16} /> {t('Open QR image')}
              </button>
              <button className="btn" onClick={() => loadRequest('file')}>
                <FileText size={16} /> {t('Open request file')}
              </button>
              <button className="btn primary" disabled={!info || !info.packageKnown || !!issued || busy} onClick={fulfil} data-testid="fulfil">
                <CheckCircle2 size={16} /> {t('Issue License for this Device')}
              </button>
            </div>
            {info && (
              <div className={'alert ' + (info.packageKnown ? 'info' : 'warn') + ' small'}>
                <div>
                  <div>
                    <strong>{t('Device')}:</strong> <span className="mono">{info.deviceId}</span>
                  </div>
                  <div>
                    <strong>{t('Course')}:</strong> {info.packageTitle || info.courseTitle} {info.versionLabel ? 'v' + info.versionLabel : ''}
                  </div>
                  {info.rebindLicenseId && <div>{t('Request to move an existing license to this device.')}</div>}
                  {!info.packageKnown && (
                    <div>{t(info.otherVersion ? 'This course version is not imported here. Import the matching package.' : 'This course package is not imported here.')}</div>
                  )}
                </div>
              </div>
            )}
          </div>
          {issued && (
            <div className="issued" data-testid="issued">
              {issued.qrDataUrl && <img src={issued.qrDataUrl} alt="QR" />}
              <div>
                <div className="small muted">{t('License number (reference for records and support; the student does not type it)')}</div>
                <div className="mono big-number">
                  {issued.number} <CopyButton text={issued.number} title={t('Copy license number')} />
                </div>
                <div className="small">
                  {issued.courseTitle} · {issued.bindId}
                </div>
                <div className="row mt" style={{ gap: 8 }}>
                  <button className="btn" onClick={() => print([issued.id])}>
                    <Printer size={16} /> {t('Print')}
                  </button>
                  <button className="btn" onClick={() => app.run(() => api.licenses.pdf([issued.id]), 'PDF saved.')}>
                    <Download size={16} /> PDF
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
