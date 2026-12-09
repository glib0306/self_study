import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Database,
  FileArchive,
  FileCheck2,
  FolderOpen,
  FolderTree,
  HardDriveDownload,
  History,
  Info,
  KeyRound,
  Lock,
  Network,
  Package,
  PenLine,
  Settings2,
  ShieldCheck,
  Trash2,
  XCircle
} from 'lucide-react';
import { AuthorizationMode, Course, CourseNode, PackageRecord } from '../../shared/domain';
import { api, onEvent } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatBytes, formatDateTime } from '../lib/format';
import { CourseTree } from '../components/CourseTree';
import { Badge, Card, Check, CourseSelect, Empty, Modal, PageHeader } from '../components/ui';

interface Progress {
  step: number;
  label: string;
  percent: number;
  done: boolean;
}

type VerifyReport = NonNullable<Awaited<ReturnType<typeof api.packages.verifyFile>>>;

const STEPS = [
  { label: 'Collect', icon: Database },
  { label: 'Encrypt', icon: Lock },
  { label: 'Package', icon: FileArchive },
  { label: 'Verify', icon: ShieldCheck }
];

function bumpVersion(v: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  return m ? m[1] + '.' + m[2] + '.' + (Number(m[3]) + 1) : v;
}

export function PackagesView() {
  const app = useApp();
  const [courses, reloadCourses] = useLoad(() => api.courses.list(), [app.version], [] as Course[]);
  const [tree] = useLoad(() => api.courses.tree(), [app.version], [] as CourseNode[]);
  const [courseId, setCourseId] = useState<string | null>(app.params.courseId || app.courseId);
  const [packages, reloadPackages] = useLoad(() => (courseId ? api.packages.list(courseId) : Promise.resolve([] as PackageRecord[])), [courseId, app.version], [] as PackageRecord[]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [version, setVersion] = useState('1.0.0');
  const [authMode, setAuthMode] = useState<AuthorizationMode>(app.settings.defaultAuthMode);
  const [includeMaterials, setIncludeMaterials] = useState(true);
  const [includeCodeAndZip, setIncludeCodeAndZip] = useState(true);
  const [includeQuestions, setIncludeQuestions] = useState(true);
  const [compress, setCompress] = useState(app.settings.compression !== 'none');
  const [publish, setPublish] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [building, setBuilding] = useState(false);
  const [selectedPkg, setSelectedPkg] = useState<string | null>(app.params.packageId || null);
  const [report, setReport] = useState<VerifyReport | null>(null);

  useEffect(() => {
    if ((!courseId || !courses.some((c) => c.id === courseId)) && courses.length > 0) setCourseId(courses[0].id);
  }, [courses, courseId]);
  const course = courses.find((c) => c.id === courseId) || null;
  const courseTree = tree.filter((c) => c.id === courseId);
  const allSectionIds = useMemo(() => {
    const ids: string[] = [];
    courseTree.forEach((c) => c.chapters.forEach((ch) => ch.sections.forEach((s) => ids.push(s.id))));
    return ids;
  }, [courseTree]);

  // Select every section of a newly chosen course; take its next version label.
  useEffect(() => {
    setChecked(new Set(allSectionIds));
  }, [courseId, allSectionIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (course) setVersion(course.versionLabel);
  }, [course && course.id, course && course.versionLabel]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => onEvent<Progress>('build:progress', (p) => setProgress(p)), []);

  const options = {
    courseId,
    versionLabel: version,
    authMode,
    includeMaterials,
    includeCodeAndZip,
    includeQuestions,
    sectionIds: checked.size === allSectionIds.length ? null : Array.from(checked),
    compress,
    publish
  };
  const [estimate] = useLoad(
    () => (courseId && checked.size > 0 ? api.packages.estimate(options) : Promise.resolve(null)),
    [JSON.stringify(options), app.version],
    null as null | Awaited<ReturnType<typeof api.packages.estimate>>
  );
  const [publisher] = useLoad(() => api.packages.publisherKey(), [], null as null | { fingerprint: string | null; available: boolean });

  const versionTaken = packages.some((p) => p.versionLabel === version);
  const build = async () => {
    if (!courseId) return;
    if (versionTaken && !(await app.confirm({ title: 'Rebuild version', message: 'Version ' + version + ' exists as a draft. Replace it?', confirmText: 'Rebuild' }))) return;
    setBuilding(true);
    setProgress({ step: 1, label: 'Starting', percent: 0, done: false });
    const record = await app.run(() => api.packages.build(options));
    setBuilding(false);
    if (record) {
      app.notify('Package ' + record.fileName + ' built (' + formatBytes(record.size) + ')', 'success');
      setSelectedPkg(record.id);
      // Suggest the next version for the following build.
      if (course && record.versionLabel === course.versionLabel) await api.courses.update(course.id, { versionLabel: bumpVersion(record.versionLabel) }).catch(() => undefined);
      reloadPackages();
      reloadCourses();
      app.bump();
    } else setProgress(null);
  };

  const pkg = packages.find((p) => p.id === selectedPkg) || packages[0] || null;
  const verify = async (p: PackageRecord) => {
    const r = await app.run(() => api.packages.verify(p.id));
    if (r) {
      setReport(r);
      reloadPackages();
    }
  };
  const verifyFile = async () => {
    const r = await app.run(() => api.packages.verifyFile());
    if (r) setReport(r);
  };
  const setStatus = async (p: PackageRecord, status: 'draft' | 'published') => {
    if (await app.run(() => api.packages.setStatus(p.id, status), status === 'published' ? 'Package published' : 'Package set to draft')) reloadPackages();
  };
  const remove = async (p: PackageRecord) => {
    if (!(await app.confirm({ title: 'Delete package', message: 'Remove v' + p.versionLabel + ' from the history and delete ' + p.fileName + '?', confirmText: 'Delete', danger: true }))) return;
    if (await app.run(() => api.packages.remove(p.id, true).then(() => true), 'Package deleted')) reloadPackages();
  };
  const saved = (msg: string) => (file: string | null | undefined | void) => file && app.notify(msg + ' ' + file, 'success');

  const stepState = (i: number) => {
    if (!progress) return '';
    if (progress.done || progress.step > i + 1) return 'done';
    if (progress.step === i + 1) return 'active';
    return '';
  };

  return (
    <div className="page">
      <PageHeader
        icon={Package}
        title="Package & Export"
        subtitle="Build encrypted .pau course packages for the Learning Browser and distribute them"
        actions={
          <>
            <button className="btn" onClick={verifyFile}>
              <FileCheck2 size={17} /> Verify .pau File
            </button>
            <button className="btn accent" onClick={build} disabled={building || !courseId || checked.size === 0 || !version} title={!version ? 'Enter a package version' : undefined}>
              <Package size={17} /> {building ? 'Building…' : 'Build .pau'}
            </button>
          </>
        }
      />
      <div className="split" style={{ gridTemplateColumns: '280px minmax(0, 1fr) 330px' }}>
        <Card title="Select Content" icon={FolderTree} style={{ padding: '14px 10px' }}>
          <CourseSelect
            courses={courses}
            value={courseId}
            onChange={(id) => {
              setCourseId(id);
              app.setCourseId(id);
              setProgress(null);
            }}
            style={{ marginBottom: 10 }}
          />
          {courseTree.length > 0 && allSectionIds.length > 0 ? (
            <>
              <div className="row small mb" style={{ padding: '0 6px' }}>
                <span className="grow muted">
                  {checked.size} of {allSectionIds.length} sections
                </span>
                <button className="btn sm ghost" onClick={() => setChecked(new Set(allSectionIds))}>
                  All
                </button>
                <button className="btn sm ghost" onClick={() => setChecked(new Set())}>
                  None
                </button>
              </div>
              <div style={{ maxHeight: 'calc(100vh - 300px)', overflow: 'auto' }}>
                <CourseTree
                  tree={courseTree}
                  selected={null}
                  onSelect={() => undefined}
                  onChanged={() => undefined}
                  checkable
                  checked={checked}
                  onCheck={(ids, v) => {
                    const next = new Set(checked);
                    ids.forEach((id) => (v ? next.add(id) : next.delete(id)));
                    setChecked(next);
                  }}
                />
              </div>
            </>
          ) : (
            <Empty title="Nothing to package" hint="The course needs at least one section." />
          )}
        </Card>

        <div className="col" style={{ gap: 16, minWidth: 0 }}>
          <Card title="Package Configuration" icon={Settings2}>
            <div className="grid cols-2" style={{ gap: 14 }}>
              <div className="field">
                <label>Package version</label>
                <input className="input" value={version} onChange={(e) => setVersion(e.target.value.trim())} placeholder="1.0.0" />
                {versionTaken && <div className="small" style={{ color: '#b45309' }}>This version exists; building replaces the draft.</div>}
              </div>
              <div className="field">
                <label>Output file</label>
                <input className="input" readOnly value={course ? course.title.replace(/[<>:"/\\|?*]/g, '_').trim().replace(/\s+/g, '_') + '_v' + version + '.pau' : ''} />
              </div>
            </div>
            <div className="section-label mt">Include</div>
            <div className="grid cols-2">
              <Check checked label="Section documents (always)" onChange={() => undefined} disabled />
              <Check checked={includeMaterials} onChange={setIncludeMaterials} label="Media materials (pictures, video, audio)" />
              <Check checked={includeCodeAndZip} onChange={setIncludeCodeAndZip} label="Code examples and ZIP attachments" />
              <Check checked={includeQuestions} onChange={setIncludeQuestions} label="Questions and assessments" />
            </div>
            <div className="section-label mt">Security & output</div>
            <div className="grid cols-2" style={{ gap: 10 }}>
              <label className={'radio-card' + (authMode === 'qr_offline' ? ' active' : '')}>
                <input type="radio" checked={authMode === 'qr_offline'} onChange={() => setAuthMode('qr_offline')} />
                <div>
                  <b>QR code (offline)</b>
                  <div className="muted small">Unlocked by QR license codes generated in Licensing.</div>
                </div>
              </label>
              <label className={'radio-card' + (authMode === 'license_server' ? ' active' : '')}>
                <input type="radio" checked={authMode === 'license_server'} onChange={() => setAuthMode('license_server')} />
                <div>
                  <b>License server</b>
                  <div className="muted small">Also writes a key escrow file for the license server.</div>
                </div>
              </label>
            </div>
            <div className="row wrap mt">
              <Check checked={compress} onChange={setCompress} label="Compress content" />
              <Check checked={publish} onChange={setPublish} label="Mark as published (version becomes final)" />
            </div>
            <div className="alert info small mt">
              <Lock size={16} />
              <div>Content is encrypted with AES-256-GCM using a new key for each package, and the package is signed (ECDSA P-256) so the Learning Browser can detect tampering.</div>
            </div>
          </Card>

          <Card title="Build Process" icon={PenLine}>
            <div className="build-steps">
              {STEPS.map((s, i) => {
                const Icon = s.icon;
                const st = stepState(i);
                return (
                  <React.Fragment key={s.label}>
                    {i > 0 && <ArrowRight className="build-arrow" size={26} />}
                    <div className={'build-step ' + st}>
                      <div className="bubble">
                        <Icon size={28} />
                        {st === 'done' && (
                          <span className="tick">
                            <CheckCircle2 size={14} />
                          </span>
                        )}
                      </div>
                      {i + 1}. {s.label}
                    </div>
                  </React.Fragment>
                );
              })}
            </div>
            <div className="progress mt">
              <div style={{ width: (progress ? progress.percent : 0) + '%', background: progress && progress.done ? 'var(--green-600)' : undefined }} />
            </div>
            <div className="row small mt">
              <span className="grow muted">{progress ? progress.label : 'Ready to build.'}</span>
              <b>{progress ? progress.percent + '%' : ''}</b>
            </div>
          </Card>

          <Card title="Version History" icon={History}>
            {packages.length === 0 ? (
              <Empty title="No packages for this course yet" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Version</th>
                      <th>Status</th>
                      <th>Size</th>
                      <th>Security</th>
                      <th>Built</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {packages.map((p) => (
                      <tr key={p.id} className={'clickable' + (pkg && pkg.id === p.id ? ' selected' : '')} onClick={() => setSelectedPkg(p.id)}>
                        <td>
                          <b>v{p.versionLabel}</b>
                          <div className="muted small ellipsis" style={{ maxWidth: 200 }}>
                            {p.fileName}
                          </div>
                        </td>
                        <td>
                          <Badge color={p.status === 'published' ? 'green' : 'gray'}>{p.status === 'published' ? 'Published' : 'Draft'}</Badge>
                        </td>
                        <td>{formatBytes(p.size)}</td>
                        <td>
                          {p.verified ? (
                            <Badge color="green">
                              <ShieldCheck size={13} /> Verified
                            </Badge>
                          ) : (
                            <Badge color="amber">Not verified</Badge>
                          )}
                        </td>
                        <td className="muted small">
                          {formatDateTime(p.builtAt)}
                          <div>{p.builtBy}</div>
                        </td>
                        <td className="right" onClick={(e) => e.stopPropagation()}>
                          <button className="icon-btn" title="Verify" onClick={() => verify(p)}>
                            <FileCheck2 size={16} />
                          </button>
                          <button className="icon-btn" title="Show in folder" onClick={() => app.run(() => api.packages.openFolder(p.id))}>
                            <FolderOpen size={16} />
                          </button>
                          <button className="icon-btn danger" title="Delete" onClick={() => remove(p)}>
                            <Trash2 size={16} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>

        <div className="col" style={{ gap: 16 }}>
          <Card title="Package Information" icon={Info}>
            {estimate ? (
              <>
                <div className="grid cols-3" style={{ gap: 8 }}>
                  {[
                    ['Chapters', estimate.counts.chapters, '#dbeafe'],
                    ['Sections', estimate.counts.sections, '#dcfce7'],
                    ['Materials', estimate.counts.materials, '#fef3c7'],
                    ['Questions', estimate.counts.questions, '#ede9fe'],
                    ['Exams', estimate.counts.assessments, '#fce7f3'],
                    ['Files', estimate.counts.assets, '#ccfbf1']
                  ].map(([l, v, bg]) => (
                    <div key={l as string} className="mini-stat" style={{ background: bg as string, padding: 8 }}>
                      <div className="v" style={{ fontSize: 21 }}>
                        {v}
                      </div>
                      <div className="l">{l}</div>
                    </div>
                  ))}
                </div>
                <div className="kv mt">
                  <div>Course</div>
                  <div>{course ? course.title : ''}</div>
                  <div>Version</div>
                  <div>v{version}</div>
                  <div>Est. size</div>
                  <div>≈ {formatBytes(estimate.estimatedBytes)}</div>
                  <div>Encryption</div>
                  <div>AES-256-GCM</div>
                  <div>Signature</div>
                  <div className="mono small">{publisher && publisher.fingerprint ? publisher.fingerprint.slice(0, 23) + '…' : 'created on first build'}</div>
                </div>
                {estimate.invalidQuestions.length > 0 && (
                  <div className="alert warn small mt">
                    <XCircle size={16} />
                    <div>
                      {estimate.invalidQuestions.length} question(s) are incomplete and must be fixed first:
                      {estimate.invalidQuestions.slice(0, 4).map((q) => (
                        <div key={q.id}>
                          • {q.title}: {q.errors[0]}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="muted small">Select sections to package.</div>
            )}
          </Card>
          <Card title="Export & Distribution" icon={HardDriveDownload}>
            {pkg ? (
              <>
                <div className="muted small mb">
                  Selected: <b>v{pkg.versionLabel}</b> · {pkg.fileName}
                </div>
                <div className="grid cols-2" style={{ gap: 10 }}>
                  <button className="tile purple" onClick={() => app.run(() => api.packages.saveCopy(pkg.id)).then(saved('Saved to'))}>
                    <HardDriveDownload size={26} /> Save .pau As
                  </button>
                  <button className="tile blue" onClick={() => app.run(() => api.packages.distribute(pkg.id)).then(saved('Copied to'))}>
                    <Network size={26} /> Distribute (LAN)
                  </button>
                  <button className="tile green" onClick={() => app.run(() => api.packages.openFolder(pkg.id))}>
                    <FolderOpen size={26} /> Open Folder
                  </button>
                  {pkg.status === 'published' ? (
                    <button className="tile amber" onClick={() => setStatus(pkg, 'draft')}>
                      <PenLine size={26} /> Set to Draft
                    </button>
                  ) : (
                    <button className="tile amber" onClick={() => setStatus(pkg, 'published')}>
                      <CheckCircle2 size={26} /> Publish
                    </button>
                  )}
                  {app.can('licenses') && (
                    <button className="tile pink" onClick={() => app.navigate('licensing', { courseId, packageId: pkg.id })}>
                      <KeyRound size={26} /> Licenses
                    </button>
                  )}
                  <button className="tile blue" onClick={() => app.run(() => api.packages.exportPublisherKey()).then(saved('Public key saved to'))}>
                    <ShieldCheck size={26} /> Publisher Key
                  </button>
                </div>
              </>
            ) : (
              <div className="muted small">Build a package to export or distribute it.</div>
            )}
          </Card>
        </div>
      </div>
      {report && <VerifyDialog report={report} onClose={() => setReport(null)} />}
    </div>
  );
}

export function VerifyDialog(props: { report: VerifyReport; onClose: () => void }) {
  const r = props.report;
  return (
    <Modal
      title="Package verification"
      onClose={props.onClose}
      size="wide"
      footer={
        <button className="btn primary" onClick={props.onClose}>
          Close
        </button>
      }
    >
      <div className={'result-banner mb alert ' + (r.ok ? 'ok' : 'error')}>
        {r.ok ? <CheckCircle2 size={22} /> : <XCircle size={22} />}
        {r.ok ? 'The package is intact and correctly signed.' : 'The package failed verification.'}
      </div>
      <div className="kv mb">
        <div>File</div>
        <div>{r.fileName}</div>
        <div>Size</div>
        <div>{formatBytes(r.sizeBytes)}</div>
        <div>Course</div>
        <div>
          {r.courseTitle} {r.versionLabel ? 'v' + r.versionLabel : ''}
        </div>
        <div>Created</div>
        <div>{formatDateTime(r.createdAt)}</div>
      </div>
      <table className="table">
        <tbody>
          {r.checks.map((c, i) => (
            <tr key={i}>
              <td style={{ width: 30 }}>{c.ok ? <CheckCircle2 size={18} color="#16a34a" /> : <XCircle size={18} color="#dc2626" />}</td>
              <td>
                <b>{c.label}</b>
                {c.detail && <div className="muted small">{c.detail}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}
