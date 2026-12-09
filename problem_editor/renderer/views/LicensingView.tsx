import React, { useEffect, useState } from 'react';
import {
  Ban,
  CalendarClock,
  CheckCircle2,
  Copy,
  DollarSign,
  Download,
  FileSpreadsheet,
  KeyRound,
  Link2,
  QrCode,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
  Zap
} from 'lucide-react';
import { Course, LICENSE_STATUS_LABELS, License, LicenseStatus, LicenseType, PackageRecord } from '../../shared/domain';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatDate, formatDateTime } from '../lib/format';
import { BarChart } from '../components/charts';
import { Badge, Card, CourseSelect, Empty, Modal, PageHeader, Pagination, StatCard } from '../components/ui';

const STATUS_BADGE: Record<LicenseStatus, 'gray' | 'amber' | 'green' | 'red'> = { unbound: 'gray', inactive: 'amber', activated: 'green', revoked: 'red' };
const PAGE_SIZE = 10;

export function LicensingView() {
  const app = useApp();
  const [courses] = useLoad(() => api.courses.list(), [app.version], [] as Course[]);
  const [courseId, setCourseId] = useState<string>(app.params.courseId || '');
  const [packages] = useLoad(() => api.packages.list(courseId || undefined), [courseId, app.version], [] as PackageRecord[]);
  const [tick, setTick] = useState(0);
  const [stats] = useLoad(() => api.licenses.stats(courseId || undefined), [courseId, tick], null as null | Awaited<ReturnType<typeof api.licenses.stats>>);
  const [status, setStatus] = useState<LicenseStatus | ''>('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const filter = { courseId: courseId || null, status: status || null, search, page, pageSize: PAGE_SIZE };
  const [list] = useLoad(() => api.licenses.list(filter), [JSON.stringify(filter), tick], { items: [] as License[], total: 0 });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = list.items.find((l) => l.id === selectedId) || null;
  const [qr] = useLoad(() => (selectedId ? api.licenses.qr(selectedId) : Promise.resolve(null)), [selectedId, tick], null as null | { text: string; dataUrl: string; licenseNumber: string; needsNumber: boolean });
  const [tab, setTab] = useState<'licenses' | 'sales' | 'validate'>('licenses');
  const [editingSale, setEditingSale] = useState<License | null>(null);
  const refresh = () => setTick((t) => t + 1);
  useEffect(() => setPage(1), [courseId, status, search]);
  // After deleting the last license of the last page, show the previous page instead of "No licenses".
  useEffect(() => {
    const pages = Math.max(1, Math.ceil(list.total / PAGE_SIZE));
    if (page > pages) setPage(pages);
  }, [list.total]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if ((!selectedId || !list.items.some((l) => l.id === selectedId)) && list.items.length > 0) setSelectedId(list.items[0].id);
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps

  // Generator form
  const [packageId, setPackageId] = useState(app.params.packageId || '');
  const [licenseType, setLicenseType] = useState<LicenseType>('machine_bound');
  const [quantity, setQuantity] = useState(1);
  const [prefix, setPrefix] = useState(app.settings.licensePrefix);
  const [validityDays, setValidityDays] = useState(app.settings.defaultValidityDays);
  // Purchase request codes (SLSP-REQ2...) for machine-bound licenses, one per license.
  const [bindIds, setBindIds] = useState('');
  const [buyerName, setBuyerName] = useState('');
  const [buyerContact, setBuyerContact] = useState('');
  const [price, setPrice] = useState(0);
  const [currency, setCurrency] = useState('USD');
  useEffect(() => {
    if (!packages.some((p) => p.id === packageId)) setPackageId(packages.length ? packages[0].id : '');
  }, [packages, packageId]);
  const bindList = bindIds
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => s);
  useEffect(() => {
    if (licenseType === 'machine_bound' && bindList.length > 0) setQuantity(bindList.length);
  }, [bindIds, licenseType]); // eslint-disable-line react-hooks/exhaustive-deps

  const [generating, setGenerating] = useState(false);
  const generate = async () => {
    // Guard against a double click issuing (and recording as sold) the licenses twice.
    if (generating) return;
    setGenerating(true);
    const created = await app.run(() =>
      api.licenses.generate({ packageId, licenseType, quantity, prefix, validityDays, requests: licenseType === 'machine_bound' ? bindList : [], buyerName, buyerContact, price, currency, notes: '' })
    );
    setGenerating(false);
    if (created && created.length) {
      app.notify(created.length + ' license(s) generated. Students activate them by scanning the QR code only.', 'success');
      setSelectedId(created[0].id);
      setBindIds('');
      setStatus('');
      setSearch('');
      setPage(1);
      setTab('licenses');
      refresh();
    }
  };
  const importIds = async () => {
    const codes = await app.run(() => api.licenses.importRequests());
    if (codes) {
      setLicenseType('machine_bound');
      setBindIds(codes.join('\n'));
      app.notify(codes.length + ' purchase request(s) loaded', 'success');
    }
  };
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    if ((await app.run(fn, msg)) !== undefined) refresh();
  };
  const bind = async (l: License) => {
    const code = await app.prompt({
      title: 'Bind to machine',
      label: 'Purchase request code (SLSP-REQ2...) from Learning Explorer > License (QR) on the student machine. A machine identifier alone is not accepted.',
      initial: '',
      confirmText: 'Bind'
    });
    if (code) act(() => api.licenses.bind(l.id, code.trim()), 'License bound. Give the student the new QR code; it works only on the machine that made the request.');
  };
  const extend = async (l: License) => {
    const v = await app.prompt({ title: 'Validity', label: 'Valid until (YYYY-MM-DD), or "permanent"', initial: l.validUntil ? l.validUntil.slice(0, 10) : 'permanent', confirmText: 'Save' });
    if (v === null) return;
    act(() => api.licenses.extend(l.id, /^perm/i.test(v) ? null : v + 'T23:59:59Z'), 'Validity updated. The QR code was reissued; give the student the new QR code.');
  };
  const revoke = async (l: License) => {
    if (await app.confirm({ title: 'Revoke license', message: 'Revoke ' + l.licenseNumber + '? The Learning Browser rejects it at the next check.', confirmText: 'Revoke', danger: true }))
      act(() => api.licenses.revoke(l.id), 'License revoked');
  };
  const remove = async (l: License) => {
    if (await app.confirm({ title: 'Delete license', message: 'Delete ' + l.licenseNumber + ' from the records?', confirmText: 'Delete', danger: true })) {
      if (await app.run(() => api.licenses.remove(l.id).then(() => true), 'License deleted')) {
        setSelectedId(null);
        refresh();
      }
    }
  };
  const copy = (text: string, what: string) => {
    navigator.clipboard.writeText(text).then(
      () => app.notify(what + ' copied', 'success'),
      () => app.notify('Copy failed', 'error')
    );
  };

  return (
    <div className="page">
      <PageHeader
        icon={QrCode}
        title="Licensing (QR)"
        subtitle="Generate QR license codes for course packages, bind them to machines and track sales"
        actions={
          <>
            <CourseSelect courses={courses} value={courseId} onChange={setCourseId} allowAll style={{ width: 230 }} />
            <button className="btn" onClick={() => app.run(() => api.licenses.exportList({ courseId: courseId || null, status: status || null, search })).then((f) => f && app.notify('Exported to ' + f, 'success'))}>
              <FileSpreadsheet size={17} /> Export Excel
            </button>
          </>
        }
      />
      <div className="grid cols-5 mb">
        <StatCard icon={KeyRound} label="Total Licenses" value={stats ? stats.total : '–'} color="blue" />
        <StatCard icon={CheckCircle2} label="Activated" value={stats ? stats.activated : '–'} color="green" />
        <StatCard icon={CalendarClock} label="Not Activated" value={stats ? stats.inactive + stats.unbound : '–'} color="amber" />
        <StatCard icon={Ban} label="Revoked" value={stats ? stats.revoked : '–'} color="pink" />
        <StatCard icon={DollarSign} label="Revenue" value={stats ? stats.revenue.toLocaleString() : '–'} color="purple" />
      </div>
      <div className="split" style={{ gridTemplateColumns: '320px minmax(0, 1fr) 290px' }}>
        <Card title="Generate Licenses" icon={Sparkles}>
          {packages.length === 0 ? (
            <Empty title="No packages" hint="Build a .pau package first; licenses unlock a specific package." action={app.can('packages') && <button className="btn" onClick={() => app.navigate('packages')}>Package & Export</button>} />
          ) : (
            <div className="col" style={{ gap: 12 }}>
              <div className="field">
                <label>Course package</label>
                <select className="select" value={packageId} onChange={(e) => setPackageId(e.target.value)}>
                  {packages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.courseTitle} v{p.versionLabel} {p.status === 'draft' ? '(draft)' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>License type</label>
                <div className="grid cols-2" style={{ gap: 8 }}>
                  <label className={'radio-card' + (licenseType === 'machine_bound' ? ' active' : '')} style={{ padding: 10 }}>
                    <input type="radio" checked={licenseType === 'machine_bound'} onChange={() => setLicenseType('machine_bound')} />
                    <div className="small">
                      <b>Machine-bound</b>
                      <div className="muted">One device</div>
                    </div>
                  </label>
                  <label className={'radio-card' + (licenseType === 'floating' ? ' active' : '')} style={{ padding: 10 }}>
                    <input type="radio" checked={licenseType === 'floating'} onChange={() => setLicenseType('floating')} />
                    <div className="small">
                      <b>Floating</b>
                      <div className="muted">Any machine</div>
                    </div>
                  </label>
                </div>
              </div>
              <div className="grid cols-3" style={{ gap: 8 }}>
                <div className="field">
                  <label>Quantity</label>
                  <input className="input" type="number" min={1} max={1000} value={quantity} disabled={licenseType === 'machine_bound' && bindList.length > 0} onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))} />
                </div>
                <div className="field">
                  <label>Prefix</label>
                  <input className="input" value={prefix} maxLength={6} onChange={(e) => setPrefix(e.target.value.toUpperCase())} />
                </div>
                <div className="field">
                  <label>Days (0=∞)</label>
                  <input className="input" type="number" min={0} value={validityDays} onChange={(e) => setValidityDays(Math.max(0, Number(e.target.value) || 0))} />
                </div>
              </div>
              {licenseType === 'machine_bound' && (
                <div className="field">
                  <label className="row">
                    <span className="grow">Purchase requests (optional, one per license)</span>
                    <button className="btn sm ghost" onClick={importIds}>
                      <Upload size={14} /> Import
                    </button>
                  </label>
                  <textarea className="textarea mono" rows={3} style={{ minHeight: 60 }} placeholder={'SLSP-REQ2....\nSLSP-REQ2....'} value={bindIds} onChange={(e) => setBindIds(e.target.value)} />
                  <div className="muted small">Paste or import the students' request codes (Learning Explorer &gt; License (QR)). Each license is encrypted to the machine that made the request. Leave empty to bind later.</div>
                </div>
              )}
              <div className="grid cols-2" style={{ gap: 8 }}>
                <div className="field">
                  <label>Buyer</label>
                  <input className="input" value={buyerName} onChange={(e) => setBuyerName(e.target.value)} />
                </div>
                <div className="field">
                  <label>Contact</label>
                  <input className="input" value={buyerContact} onChange={(e) => setBuyerContact(e.target.value)} />
                </div>
                <div className="field">
                  <label>Price per license</label>
                  <input className="input" type="number" min={0} value={price} onChange={(e) => setPrice(Math.max(0, Number(e.target.value) || 0))} />
                </div>
                <div className="field">
                  <label>Currency</label>
                  <input className="input" maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
                </div>
              </div>
              <button className="btn primary lg" disabled={!packageId || generating} onClick={generate}>
                <QrCode size={18} /> {generating ? 'Generating…' : 'Generate ' + (quantity > 1 ? quantity + ' Licenses' : 'License')}
              </button>
            </div>
          )}
        </Card>

        <Card>
          <div className="underline-tabs">
            <button className={'tab' + (tab === 'licenses' ? ' active' : '')} onClick={() => setTab('licenses')}>
              License List
            </button>
            <button className={'tab' + (tab === 'sales' ? ' active' : '')} onClick={() => setTab('sales')}>
              Sales History
            </button>
            <button className={'tab' + (tab === 'validate' ? ' active' : '')} onClick={() => setTab('validate')}>
              Validate QR
            </button>
          </div>
          {tab === 'licenses' && (
            <>
              <div className="row mb">
                <div className="search grow">
                  <Search size={16} />
                  <input className="input" placeholder="Search license number, machine ID or buyer..." value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
                <select className="select" style={{ width: 150 }} value={status} onChange={(e) => setStatus(e.target.value as LicenseStatus | '')}>
                  <option value="">All statuses</option>
                  {(Object.keys(LICENSE_STATUS_LABELS) as LicenseStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {LICENSE_STATUS_LABELS[s]}
                    </option>
                  ))}
                </select>
              </div>
              {list.items.length === 0 ? (
                <Empty icon={KeyRound} title="No licenses" hint="Generated licenses appear here." />
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>License number / course</th>
                        <th>Type</th>
                        <th>Machine</th>
                        <th>Status</th>
                        <th>Valid until</th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.items.map((l) => (
                        <tr key={l.id} className={'clickable' + (l.id === selectedId ? ' selected' : '')} onClick={() => setSelectedId(l.id)}>
                          <td className="mono small" style={{ whiteSpace: 'nowrap' }}>
                            {l.licenseNumber}
                            <div className="muted" style={{ fontFamily: 'var(--font)' }}>
                              {l.courseTitle} v{l.packageVersion}
                            </div>
                          </td>
                          <td className="small">{l.licenseType === 'machine_bound' ? 'Machine' : 'Floating'}</td>
                          <td className="mono small" style={{ whiteSpace: 'nowrap' }}>{l.bindId || '—'}</td>
                          <td>
                            <Badge color={STATUS_BADGE[l.status]}>{LICENSE_STATUS_LABELS[l.status]}</Badge>
                          </td>
                          <td className="small" style={{ whiteSpace: 'nowrap' }}>{l.validUntil ? formatDate(l.validUntil) : 'Permanent'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="muted small mt">{list.total} license(s)</div>
              <Pagination page={page} total={list.total} pageSize={PAGE_SIZE} onPage={setPage} />
            </>
          )}
          {tab === 'sales' && <SalesTab />}
          {tab === 'validate' && <ValidateTab />}
        </Card>

        <Card title="License QR Code" icon={QrCode}>
          {!selected ? (
            <Empty title="No license selected" hint="Select a license to see its QR code." />
          ) : (
            <div className="col" style={{ gap: 12, alignItems: 'stretch' }}>
              <div className="row" style={{ justifyContent: 'center' }}>
                <div className="qr-box" style={{ width: 200, height: 200 }}>
                  {qr && selected.status !== 'revoked' ? <img src={qr.dataUrl} alt="License QR code" /> : <Ban size={40} color="#dc2626" />}
                </div>
              </div>
              <div style={{ textAlign: 'center' }}>
                <div className="muted small">
                  {qr && qr.needsNumber
                    ? 'License number (older license: the student types it once; rebind or change validity to make it QR-only)'
                    : 'License number (reference only; the QR code alone activates the course)'}
                </div>
                <div className="row" style={{ justifyContent: 'center', marginTop: 4 }}>
                  <span className="highlight-number">{selected.licenseNumber}</span>
                  <button className="icon-btn" title="Copy number" onClick={() => copy(selected.licenseNumber, 'License number')}>
                    <Copy size={15} />
                  </button>
                </div>
              </div>
              <div className="kv">
                <div>Status</div>
                <div>
                  <Badge color={STATUS_BADGE[selected.status]}>{LICENSE_STATUS_LABELS[selected.status]}</Badge>
                </div>
                <div>Course</div>
                <div>
                  {selected.courseTitle} v{selected.packageVersion}
                </div>
                <div>Machine</div>
                <div className="mono small">{selected.bindId || (selected.licenseType === 'floating' ? 'Floating' : 'Not bound')}</div>
                <div>Valid until</div>
                <div>{selected.validUntil ? formatDate(selected.validUntil) : 'Permanent'}</div>
                <div>Buyer</div>
                <div>{selected.buyerName || '—'}</div>
                <div>Price</div>
                <div>
                  {selected.price} {selected.currency}
                </div>
                <div>Created</div>
                <div>{formatDateTime(selected.createdAt)}</div>
                {selected.activatedAt && (
                  <>
                    <div>Activated</div>
                    <div>{formatDateTime(selected.activatedAt)}</div>
                  </>
                )}
              </div>
              {selected.status !== 'revoked' && (
                <div className="grid cols-2" style={{ gap: 8 }}>
                  <button className="btn sm primary" onClick={() => app.run(() => api.licenses.saveQr(selected.id)).then((f) => f && app.notify('QR saved to ' + f, 'success'))}>
                    <Download size={14} /> Save QR
                  </button>
                  <button className="btn sm" onClick={() => qr && copy(qr.text, 'QR content')}>
                    <Copy size={14} /> Copy QR text
                  </button>
                  {selected.licenseType === 'machine_bound' && (
                    <button className="btn sm" onClick={() => bind(selected)}>
                      <Link2 size={14} /> {selected.bindId ? 'Rebind' : 'Bind'}
                    </button>
                  )}
                  {selected.status !== 'activated' && selected.status !== 'unbound' && (
                    <button className="btn sm success" onClick={() => act(() => api.licenses.activate(selected.id), 'Marked as activated')}>
                      <Zap size={14} /> Activated
                    </button>
                  )}
                  <button className="btn sm" onClick={() => extend(selected)}>
                    <CalendarClock size={14} /> Validity
                  </button>
                  <button className="btn sm" onClick={() => setEditingSale(selected)}>
                    <DollarSign size={14} /> Sale info
                  </button>
                  <button className="btn sm danger" onClick={() => revoke(selected)}>
                    <Ban size={14} /> Revoke
                  </button>
                </div>
              )}
              <button className="btn sm ghost" onClick={() => remove(selected)}>
                <Trash2 size={14} /> Delete record
              </button>
            </div>
          )}
        </Card>
      </div>
      {editingSale && (
        <SaleDialog
          license={editingSale}
          onClose={() => setEditingSale(null)}
          onSaved={() => {
            setEditingSale(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function SalesTab() {
  const [sales] = useLoad(() => api.licenses.sales(), [], null as null | Awaited<ReturnType<typeof api.licenses.sales>>);
  if (!sales) return null;
  if (sales.byMonth.length === 0) return <Empty title="No sales yet" />;
  return (
    <div className="col" style={{ gap: 16 }}>
      <div>
        <div className="section-label">Licenses per month</div>
        <BarChart data={sales.byMonth.map((m) => ({ label: m.month, value: m.count }))} height={180} />
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>Course</th>
            <th className="right">Licenses</th>
            <th className="right">Revenue</th>
          </tr>
        </thead>
        <tbody>
          {sales.byCourse.map((c) => (
            <tr key={c.courseTitle}>
              <td>{c.courseTitle}</td>
              <td className="right">{c.count}</td>
              <td className="right">{c.revenue.toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="table">
        <thead>
          <tr>
            <th>Month</th>
            <th className="right">Licenses</th>
            <th className="right">Revenue</th>
          </tr>
        </thead>
        <tbody>
          {sales.byMonth
            .slice()
            .reverse()
            .map((m) => (
              <tr key={m.month}>
                <td>{m.month}</td>
                <td className="right">{m.count}</td>
                <td className="right">{m.revenue.toLocaleString()}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

function ValidateTab() {
  const app = useApp();
  const [text, setText] = useState('');
  const [number, setNumber] = useState('');
  const [machine, setMachine] = useState('');
  const [result, setResult] = useState<null | Awaited<ReturnType<typeof api.licenses.validate>>>(null);
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="alert info small">
        <ShieldCheck size={16} />
        <div>
          Check a QR code the way the Learning Browser does: signature, status, validity, machine binding and whether the QR code unlocks the content key. The license
          number is only needed for older licenses that were issued before QR-only activation.
        </div>
      </div>
      <div className="field">
        <label>QR content (SLSP1....)</label>
        <textarea className="textarea mono small" rows={3} value={text} onChange={(e) => setText(e.target.value.trim())} />
      </div>
      <div className="grid cols-2" style={{ gap: 10 }}>
        <div className="field">
          <label>License number (optional, older licenses only)</label>
          <input className="input mono" value={number} onChange={(e) => setNumber(e.target.value)} />
        </div>
        <div className="field">
          <label>Machine identifier (optional)</label>
          <input className="input mono" value={machine} onChange={(e) => setMachine(e.target.value)} />
        </div>
      </div>
      <div>
        <button className="btn primary" disabled={text.length < 10} onClick={() => app.run(() => api.licenses.validate(text, number.trim() || null, machine)).then((r) => r && setResult(r))}>
          <ShieldCheck size={16} /> Validate
        </button>
      </div>
      {result && (
        <div>
          <div className={'result-banner alert mb ' + (result.valid ? 'ok' : 'error')}>
            {result.valid ? <CheckCircle2 size={20} /> : <XCircle size={20} />} {result.valid ? 'Valid license' : 'Not valid'}
          </div>
          {result.checks.map((c, i) => (
            <div key={i} className="row small" style={{ padding: '4px 0' }}>
              {c.ok ? <CheckCircle2 size={16} color="#16a34a" /> : <XCircle size={16} color="#dc2626" />}
              <b style={{ width: 230 }}>{c.label}</b>
              <span className="muted">{c.detail}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SaleDialog(props: { license: License; onClose: () => void; onSaved: () => void }) {
  const app = useApp();
  const l = props.license;
  const [buyerName, setBuyerName] = useState(l.buyerName);
  const [buyerContact, setBuyerContact] = useState(l.buyerContact);
  const [price, setPrice] = useState(l.price);
  const [currency, setCurrency] = useState(l.currency);
  const [notes, setNotes] = useState(l.notes);
  const save = async () => {
    if (await app.run(() => api.licenses.updateSale(l.id, { buyerName, buyerContact, price, currency, notes }), 'Saved')) props.onSaved();
  };
  return (
    <Modal
      title={'Sale information · ' + l.licenseNumber}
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
        <label>Buyer</label>
        <input className="input" value={buyerName} onChange={(e) => setBuyerName(e.target.value)} />
        <label>Contact</label>
        <input className="input" value={buyerContact} onChange={(e) => setBuyerContact(e.target.value)} />
        <label>Price</label>
        <input className="input" type="number" min={0} value={price} onChange={(e) => setPrice(Math.max(0, Number(e.target.value) || 0))} />
        <label>Currency</label>
        <input className="input" maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
        <label>Notes</label>
        <textarea className="textarea" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
    </Modal>
  );
}
