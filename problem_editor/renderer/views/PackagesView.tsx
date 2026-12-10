import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Database,
  FileArchive,
  FolderTree,
  Info,
  Lock,
  Package,
  PenLine,
  Settings2,
  ShieldCheck,
  XCircle
} from 'lucide-react';
import { AuthorizationMode, Course, CourseNode, PackageRecord } from '../../shared/domain';
import { api, onEvent } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatBytes } from '../lib/format';
import { CourseTree } from '../components/CourseTree';
import { Card, Check, CourseSelect, Empty, PageHeader } from '../components/ui';

interface Progress {
  step: number;
  label: string;
  percent: number;
  done: boolean;
}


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
  // The .pau itself carries its content key for the QR License Number Generator (header.escrow).
  const authMode: AuthorizationMode = 'license_server';
  const [includeMaterials, setIncludeMaterials] = useState(true);
  const [includeCodeAndZip, setIncludeCodeAndZip] = useState(true);
  const [includeQuestions, setIncludeQuestions] = useState(true);
  const [compress, setCompress] = useState(app.settings.compression !== 'none');
  const [publish, setPublish] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [building, setBuilding] = useState(false);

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
      // Hand the finished .pau to the user right away: choose where to save it.
      await app.run(() => api.packages.saveCopy(record.id)).then(saved('Saved to'));
      // Suggest the next version for the following build.
      if (course && record.versionLabel === course.versionLabel) await api.courses.update(course.id, { versionLabel: bumpVersion(record.versionLabel) }).catch(() => undefined);
      reloadPackages();
      reloadCourses();
      app.bump();
    } else setProgress(null);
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
        subtitle="Build encrypted .pau course packages for Learning Explorer"
        actions={
          <>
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
        </div>
      </div>
    </div>
  );
}

