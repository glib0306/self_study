/**
 * Content Editor (SRS 3): course tree on the left, the section document and its
 * learning materials in the middle (tabs Document / Code / Formula / Table /
 * Media / ZIP) and the section properties on the right.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Code2,
  Eye,
  FileArchive,
  FileText,
  FolderTree,
  History,
  Image as ImageIcon,
  Info,
  Package,
  Paperclip,
  Play,
  Plus,
  RotateCcw,
  Save,
  SaveAll,
  ShieldCheck,
  Sigma,
  Table as TableIcon,
  Trash2,
  XCircle
, LucideIcon } from 'lucide-react';
import {
  AttachmentBody,
  CODE_LANGUAGES,
  CODE_LANGUAGE_LABELS,
  CodeBody,
  CodeLanguage,
  Course,
  CourseNode,
  Material,
  MediaBody,
  RichDoc,
  RichNode,
  Section,
  SectionRevision,
  assetUrl
} from '../../shared/domain';
import { api } from '../lib/api';
import { onBeforeLeave, useApp, useLoad } from '../lib/app';
import { errorMessage, formatBytes, formatDateTime, relativeTime } from '../lib/format';
import { RunOutcome, canRun, runCode } from '../lib/runCode';
import { AssetPicker } from '../components/AssetPicker';
import { CourseTree, TreeSel, locate } from '../components/CourseTree';
import { CodeEditor } from '../components/editor/CodeEditor';
import { FORMULA_SNIPPETS } from '../components/editor/FormulaDialog';
import { RichEditor, RichEditorHandle } from '../components/editor/RichEditor';
import { renderLatex } from '../components/editor/extensions';
import { Badge, Card, Check, CommitInput, CourseSelect, Empty, Modal, PageHeader, TagInput } from '../components/ui';

type Tab = 'document' | 'code' | 'formula' | 'table' | 'media' | 'zip';

const TABS: Array<{ id: Tab; label: string; icon: LucideIcon }> = [
  { id: 'document', label: 'Document', icon: FileText },
  { id: 'code', label: 'Code', icon: Code2 },
  { id: 'formula', label: 'Formula', icon: Sigma },
  { id: 'table', label: 'Table', icon: TableIcon },
  { id: 'media', label: 'Media', icon: ImageIcon },
  { id: 'zip', label: 'ZIP', icon: FileArchive }
];

function textOf(node: RichNode): string {
  if (node.text) return node.text;
  return (node.content || []).map(textOf).join(' ');
}

function wordCount(doc: RichDoc): number {
  const t = textOf(doc).trim();
  return t ? t.split(/\s+/).length : 0;
}

/** Collects pending saves and runs them after a pause or on demand. */
function useSaveQueue(delay: number, onError: (e: unknown) => void) {
  const pending = useRef(new Map<string, () => Promise<unknown>>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [count, setCount] = useState(0);
  const [failed, setFailed] = useState(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const mounted = useRef(true);
  const runOne = useCallback(async (key: string) => {
    const fn = pending.current.get(key);
    const t = timers.current.get(key);
    if (t) clearTimeout(t);
    timers.current.delete(key);
    pending.current.delete(key);
    if (mounted.current) setCount(pending.current.size);
    if (!fn) return;
    try {
      await fn();
      if (mounted.current) setFailed(false);
    } catch (e) {
      // Autosave failures used to be swallowed while the page said "All changes saved".
      if (mounted.current) setFailed(true);
      errorRef.current(e);
    }
  }, []);
  const schedule = useCallback(
    (key: string, fn: () => Promise<unknown>) => {
      pending.current.set(key, fn);
      const old = timers.current.get(key);
      if (old) clearTimeout(old);
      timers.current.set(key, setTimeout(() => runOne(key), delay));
      setCount(pending.current.size);
    },
    [delay, runOne]
  );
  /** Forgets a pending save (e.g. the item was deleted). */
  const drop = useCallback((key: string) => {
    const t = timers.current.get(key);
    if (t) clearTimeout(t);
    timers.current.delete(key);
    pending.current.delete(key);
    setCount(pending.current.size);
  }, []);
  const flush = useCallback(async () => {
    const keys = Array.from(pending.current.keys());
    for (const k of keys) await runOne(k);
  }, [runOne]);
  useEffect(() => {
    // Sign-out waits for pending saves; closing or reloading the window sends them right away
    // (the IPC request is issued synchronously, so it reaches the main process before the window goes).
    const unregister = onBeforeLeave(flush);
    const sendNow = () => {
      timers.current.forEach((t) => clearTimeout(t));
      timers.current.clear();
      pending.current.forEach((fn) => fn().catch((e) => errorRef.current(e)));
      pending.current.clear();
    };
    window.addEventListener('beforeunload', sendNow);
    return () => {
      mounted.current = false;
      unregister();
      window.removeEventListener('beforeunload', sendNow);
      // Save whatever is pending when the page is left.
      sendNow();
    };
  }, [flush]);
  return { schedule, flush, drop, pendingCount: count, failed };
}

export function ContentEditorView() {
  const app = useApp();
  const [courses] = useLoad(() => api.courses.list(), [app.version], [] as Course[]);
  const [tree, reloadTree] = useLoad(() => api.courses.tree(), [app.version], [] as CourseNode[]);
  const [courseId, setCourseId] = useState<string | null>(app.params.courseId || app.courseId);
  const [selected, setSelected] = useState<TreeSel | null>(app.params.sectionId ? { kind: 'section', id: app.params.sectionId } : null);
  const [section, setSection] = useState<Section | null>(null);
  const [docKey, setDocKey] = useState('');
  const [materials, setMaterials] = useState<Material[]>([]);
  const [revisions, setRevisions] = useState<SectionRevision[]>([]);
  const [tab, setTab] = useState<Tab>('document');
  const [preview, setPreview] = useState(false);
  const editorRef = useRef<RichEditorHandle>(null);
  const saves = useSaveQueue(1500, (e) => app.notify('Autosave failed: ' + errorMessage(e), 'error'));
  // Latest materials, for patches that arrive before React re-renders.
  const materialsRef = useRef(materials);
  materialsRef.current = materials;

  // Default to the first course.
  useEffect(() => {
    if ((!courseId || !courses.some((c) => c.id === courseId)) && courses.length > 0) setCourseId(courses[0].id);
  }, [courses, courseId]);

  const courseTree = tree.filter((c) => c.id === courseId);

  // Open the first section when nothing is selected, so the editor is ready to use.
  useEffect(() => {
    if (selected || courseTree.length === 0) return;
    for (const ch of courseTree[0].chapters)
      if (ch.sections.length > 0) {
        setSelected({ kind: 'section', id: ch.sections[0].id });
        return;
      }
  }, [selected, courseTree.length ? courseTree[0] : null]); // eslint-disable-line react-hooks/exhaustive-deps
  const where = section ? locate(tree, section.id) : null;
  const chapter = where && where.chapterId && courseTree.length ? courseTree[0].chapters.find((ch) => ch.id === where.chapterId) || null : null;
  const sectionNode = chapter && section ? chapter.sections.find((s) => s.id === section.id) : null;

  // Keep the editor in step with changes made in the course tree (rename, delete, materials).
  useEffect(() => {
    if (tree.length === 0 || !selected || (selected.kind !== 'section' && selected.kind !== 'material')) return;
    const found = locate(tree, selected.id);
    if (!found.sectionId) {
      // The selected section (or material) was deleted: drop its pending save and select something else.
      if (selected.kind === 'section') saves.drop('doc:' + selected.id);
      else saves.drop('mat:' + selected.id);
      setSelected(selected.kind === 'material' && section && locate(tree, section.id).sectionId ? { kind: 'section', id: section.id } : null);
      return;
    }
    if (!section || !sectionNode) return;
    if (sectionNode.title !== section.title) setSection((cur) => (cur && cur.id === sectionNode.id ? Object.assign({}, cur, { title: sectionNode.title }) : cur));
    const treeIds = sectionNode.materials.map((m) => m.id).join(',');
    if (treeIds !== materials.map((m) => m.id).join(',')) {
      const id = sectionNode.id;
      api.materials
        .list(id)
        .then((list) => setMaterials((cur) => (section && section.id === id ? list.map((m) => cur.find((x) => x.id === m.id) || m) : cur)))
        .catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree]);

  // Load the selected section (materials select their section and the matching tab).
  const sectionIdToLoad =
    selected && selected.kind === 'section'
      ? selected.id
      : selected && selected.kind === 'material'
      ? (() => {
          for (const c of tree) for (const ch of c.chapters) for (const s of ch.sections) if (s.materials.some((m) => m.id === selected.id)) return s.id;
          return null;
        })()
      : null;

  useEffect(() => {
    if (!sectionIdToLoad) {
      setSection(null);
      return;
    }
    if (section && section.id === sectionIdToLoad) return;
    let alive = true;
    (async () => {
      await saves.flush();
      const [s, m, r] = await Promise.all([api.sections.get(sectionIdToLoad), api.materials.list(sectionIdToLoad), api.sections.revisions(sectionIdToLoad)]);
      if (!alive) return;
      setSection(s);
      setDocKey(s.id + ':' + Date.now());
      setMaterials(m);
      setRevisions(r);
      api.settings.setLastSession('content', courseId, s.id).catch(() => undefined);
    })().catch((e) => app.notify(String(e && e.message ? e.message : e), 'error'));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sectionIdToLoad]);

  useEffect(() => {
    if (selected && selected.kind === 'material') {
      const m = materials.find((x) => x.id === selected.id);
      if (m) setTab(m.kind === 'code' ? 'code' : m.kind === 'media' ? 'media' : 'zip');
    }
  }, [selected, materials]);

  const changeCourse = async (id: string) => {
    await saves.flush();
    setCourseId(id);
    app.setCourseId(id);
    setSelected(null);
  };

  /* ---------------- section document ---------------- */
  const onDocChange = (doc: RichDoc) => {
    if (!section) return;
    const id = section.id;
    // Functional updates: a title/tag save finishing later must not put back an older document.
    setSection((cur) => (cur && cur.id === id ? Object.assign({}, cur, { doc }) : cur));
    saves.schedule('doc:' + id, () => api.sections.update(id, { doc }));
  };
  const updateSection = async (patch: Partial<Pick<Section, 'title' | 'tags'>>) => {
    if (!section) return;
    const id = section.id;
    const s = await app.run(() => api.sections.update(id, patch));
    if (s) {
      setSection((cur) => (cur && cur.id === id ? Object.assign({}, cur, { title: s.title, tags: s.tags, updatedAt: s.updatedAt }) : cur));
      if (patch.title !== undefined) reloadTree();
    }
  };
  const save = async (withRevision: boolean) => {
    if (!section) return;
    await saves.flush();
    const s = section;
    await app.run(async () => {
      await api.sections.update(s.id, { doc: s.doc });
      if (withRevision) {
        await api.sections.saveRevision(s.id);
        setRevisions(await api.sections.revisions(s.id));
      }
      await api.app.save();
    }, withRevision ? 'Saved. A version was added to the history.' : 'Saved');
  };
  const saveAll = async () => {
    await saves.flush();
    await app.run(() => api.app.save(), 'All changes saved');
    reloadTree();
  };
  const restore = async (r: SectionRevision) => {
    if (!section) return;
    if (!(await app.confirm({ title: 'Restore version', message: 'Replace the current document with the version saved ' + formatDateTime(r.savedAt) + '?\nSave a version first if you want to keep the current text.', confirmText: 'Restore' }))) return;
    await saves.flush();
    const s = await app.run(() => api.sections.restoreRevision(r.id), 'Version restored');
    if (s) {
      setSection(s);
      setDocKey(s.id + ':' + Date.now());
      reloadTree();
    }
  };

  /* ---------------- materials ---------------- */
  const patchMaterial = (m: Material, patch: { title?: string; body?: Material['body'] }) => {
    // Merge into the latest copy and always save title and body together: a body edit made
    // within the autosave delay used to replace a pending title save, so the rename was lost.
    const latest = materialsRef.current.find((x) => x.id === m.id) || m;
    const next = Object.assign({}, latest, patch);
    materialsRef.current = materialsRef.current.map((x) => (x.id === m.id ? next : x));
    setMaterials((all) => all.map((x) => (x.id === m.id ? next : x)));
    saves.schedule('mat:' + m.id, () => api.materials.update(m.id, { title: next.title, body: next.body }));
    if (patch.title !== undefined) saves.schedule('tree', async () => reloadTree());
  };
  const addMaterial = async (kind: 'code' | 'media' | 'attachment', title: string) => {
    if (!section) return null;
    const m = await app.run(() => api.materials.create(section.id, kind, title));
    if (m) {
      setMaterials((all) => all.concat([m]));
      setSelected({ kind: 'material', id: m.id });
      reloadTree();
    }
    return m || null;
  };
  const linkAsset = async (assetId: string) => {
    if (!section) return;
    const m = await app.run(() => api.media.linkToSection(assetId, section.id), 'Added to the section');
    if (m) {
      setMaterials((all) => all.concat([m]));
      setSelected({ kind: 'material', id: m.id });
      reloadTree();
    }
  };
  const removeMaterial = async (m: Material) => {
    if (!(await app.confirm({ title: 'Remove material', message: 'Remove "' + m.title + '" from this section? The file stays in the media library.', confirmText: 'Remove', danger: true }))) return;
    saves.drop('mat:' + m.id);
    if (await app.run(() => api.materials.remove(m.id).then(() => true))) {
      setMaterials((all) => all.filter((x) => x.id !== m.id));
      reloadTree();
    }
  };

  const insertIntoDocument = (fn: (h: RichEditorHandle) => void) => {
    setTab('document');
    setTimeout(() => editorRef.current && fn(editorRef.current), 30);
  };

  const course = courses.find((c) => c.id === courseId) || null;

  return (
    <div className="page">
      <PageHeader
        icon={FileText}
        title="Content Editor"
        subtitle="Write section documents with text, code, formulas, tables and media; attach learning materials"
        actions={
          <>
            <button className="btn" onClick={() => setPreview(true)} disabled={!section}>
              <Eye size={17} /> Preview
            </button>
            <button className="btn" onClick={() => save(true)} disabled={!section}>
              <Save size={17} /> Save
            </button>
            <button className="btn primary" onClick={saveAll}>
              <SaveAll size={17} /> Save All
            </button>
            {app.can('packages') && (
              <button
                className="btn accent"
                disabled={!courseId}
                onClick={async () => {
                  await saves.flush();
                  app.navigate('packages', { courseId });
                }}
              >
                <Package size={17} /> Export to .pau
              </button>
            )}
          </>
        }
      />
      <div className="split" style={{ gridTemplateColumns: '270px minmax(0, 1fr) 300px' }}>
        {/* ---------------- left: course structure ---------------- */}
        <Card title="Course Structure" icon={FolderTree} style={{ padding: '14px 10px' }}>
          <CourseSelect courses={courses} value={courseId} onChange={changeCourse} style={{ marginBottom: 10 }} />
          {courseTree.length === 0 ? (
            <Empty title="No course" hint="Create a course in Courses first." />
          ) : (
            <div style={{ maxHeight: 'calc(100vh - 260px)', overflow: 'auto' }}>
              <CourseTree
                tree={courseTree}
                selected={selected}
                onSelect={async (sel) => {
                  if (sel.kind === 'course') {
                    setSelected(sel);
                    return;
                  }
                  setSelected(sel);
                }}
                onChanged={() => {
                  reloadTree();
                  app.bump();
                }}
                editable
                showMaterials
              />
            </div>
          )}
        </Card>

        {/* ---------------- center: editor ---------------- */}
        <div className="col" style={{ gap: 12, minWidth: 0 }}>
          {!section ? (
            <Card>
              <Empty
                icon={FileText}
                title={courseTree.length && courseTree[0].chapters.length === 0 ? 'This course has no chapters yet' : 'Select a section'}
                hint="Use the + buttons in the course structure to add chapters and sections, then select a section to edit its document."
              />
            </Card>
          ) : (
            <>
              <div className="card" style={{ padding: '6px 10px' }}>
                <div className="tabs" style={{ marginBottom: 0 }}>
                  {TABS.map((t) => {
                    const Icon = t.icon;
                    const n = t.id === 'code' ? materials.filter((m) => m.kind === 'code').length : t.id === 'media' ? materials.filter((m) => m.kind === 'media').length : t.id === 'zip' ? materials.filter((m) => m.kind === 'attachment').length : 0;
                    return (
                      <button key={t.id} className={'tab' + (tab === t.id ? ' active' : '')} onClick={() => setTab(t.id)}>
                        <Icon size={17} /> {t.label}
                        {n > 0 && <span className="badge blue" style={{ padding: '0 7px' }}>{n}</span>}
                      </button>
                    );
                  })}
                  <span style={{ marginLeft: 'auto', alignSelf: 'center' }} className="muted small">
                    {saves.pendingCount > 0 ? 'Saving…' : saves.failed ? <span style={{ color: 'var(--red-600)' }}>Not saved – see the error message</span> : 'All changes saved'}
                  </span>
                </div>
              </div>
              <div style={{ display: tab === 'document' ? 'block' : 'none' }}>
                <div className="muted small" style={{ margin: '0 0 6px 4px' }}>
                  {course ? course.title : ''} › {chapter ? chapter.title : ''} › <b>{section.title}</b>
                </div>
                <RichEditor ref={editorRef} value={section.doc} onChange={onDocChange} docKey={docKey} placeholder="Write the section content..." minHeight={480} />
              </div>
              {tab === 'code' && (
                <CodeTab
                  materials={materials.filter((m) => m.kind === 'code')}
                  selectedId={selected && selected.kind === 'material' ? selected.id : null}
                  onSelect={(id) => setSelected({ kind: 'material', id })}
                  onAdd={() => addMaterial('code', 'Code example ' + (materials.filter((m) => m.kind === 'code').length + 1))}
                  onPatch={patchMaterial}
                  onRemove={removeMaterial}
                  onInsert={(b) => insertIntoDocument((h) => h.insertCode(b.language, b.source))}
                />
              )}
              {tab === 'formula' && <FormulaTab onInsert={(latex, block) => insertIntoDocument((h) => h.insertFormula(latex, block))} />}
              {tab === 'table' && <TableTab onInsert={(r, c, header) => insertIntoDocument((h) => h.insertTable(r, c, header))} />}
              {tab === 'media' && (
                <MediaTab
                  materials={materials.filter((m) => m.kind === 'media')}
                  onLink={linkAsset}
                  onPatch={patchMaterial}
                  onRemove={removeMaterial}
                  onInsertImage={(assetId, alt) => insertIntoDocument((h) => h.insertImage(assetId, alt))}
                />
              )}
              {tab === 'zip' && <ZipTab materials={materials.filter((m) => m.kind === 'attachment')} onLink={linkAsset} onPatch={patchMaterial} onRemove={removeMaterial} />}
            </>
          )}
        </div>

        {/* ---------------- right: properties ---------------- */}
        <div className="col" style={{ gap: 16 }}>
          {section ? (
            <>
              <Card title="Content Properties" icon={Info}>
                <div className="col" style={{ gap: 12 }}>
                  <div className="field">
                    <label>Title</label>
                    <CommitInput value={section.title} onCommit={(title) => title.trim() && updateSection({ title })} />
                  </div>
                  <div className="field">
                    <label>Type</label>
                    <input className="input" value="Section document" readOnly />
                  </div>
                  <div className="field">
                    <label>Tags</label>
                    <TagInput tags={section.tags} onChange={(tags) => updateSection({ tags })} />
                  </div>
                </div>
                <div className="section-label mt">Section information</div>
                <div className="kv">
                  <div>Chapter</div>
                  <div>{chapter ? chapter.title : '—'}</div>
                  <div>Words</div>
                  <div>{wordCount(section.doc)}</div>
                  <div>Materials</div>
                  <div>{materials.length}</div>
                  <div>Questions</div>
                  <div>
                    {sectionNode ? sectionNode.questionCount : 0}{' '}
                    {app.can('questions') && (
                      <a href="#" onClick={(e) => { e.preventDefault(); app.navigate('questions', { courseId, sectionId: section.id }); }}>
                        open
                      </a>
                    )}
                  </div>
                  <div>Modified</div>
                  <div>{relativeTime(section.updatedAt)}</div>
                </div>
              </Card>
              <Card title="Attachments & Resources" icon={Paperclip}>
                {materials.length === 0 ? (
                  <div className="muted small">No materials yet. Add code, media or ZIP files with the tabs.</div>
                ) : (
                  <div className="col" style={{ gap: 4 }}>
                    {materials.map((m) => {
                      const Icon = m.kind === 'code' ? Code2 : m.kind === 'media' ? ImageIcon : FileArchive;
                      return (
                        <div key={m.id} className={'tree-row' + (selected && selected.id === m.id ? ' selected' : '')} onClick={() => setSelected({ kind: 'material', id: m.id })}>
                          <Icon size={16} className="file-icon" />
                          <span className="label">{m.title}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
              <Card
                title="Version History"
                icon={History}
                actions={
                  <button className="btn sm" onClick={() => save(true)}>
                    Save version
                  </button>
                }
              >
                {revisions.length === 0 ? (
                  <div className="muted small">No saved versions. Press Save to add one.</div>
                ) : (
                  <div className="col" style={{ gap: 2, maxHeight: 260, overflow: 'auto' }}>
                    {revisions.map((r, i) => (
                      <div key={r.id} className="row" style={{ padding: '6px 2px', borderBottom: '1px solid var(--border)' }}>
                        <div className="grow">
                          <div style={{ fontWeight: 600, fontSize: 13 }}>
                            Version {revisions.length - i} {i === 0 && <Badge color="green">Latest</Badge>}
                          </div>
                          <div className="muted small">
                            {formatDateTime(r.savedAt)} · {r.savedBy} · {formatBytes(r.sizeBytes)}
                          </div>
                        </div>
                        <button className="icon-btn" title="Restore this version" onClick={() => restore(r)}>
                          <RotateCcw size={16} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </>
          ) : (
            <Card title="Content Properties" icon={Info}>
              <div className="muted small">Select a section to see its properties.</div>
            </Card>
          )}
        </div>
      </div>
      {preview && section && (
        <Modal title={'Preview: ' + section.title} size="xwide" onClose={() => setPreview(false)}>
          <div className="muted small mb">This is how the section document appears to students in the Learning Browser.</div>
          <div className="editor-frame">
            <RichEditor value={section.doc} onChange={() => undefined} docKey={'preview:' + docKey} editable={false} />
          </div>
          {materials.length > 0 && (
            <>
              <div className="section-label mt">Learning materials</div>
              <div className="col">
                {materials.map((m) => (
                  <div key={m.id} className="row">
                    <Badge color={m.kind === 'code' ? 'blue' : m.kind === 'media' ? 'purple' : 'amber'}>{m.kind === 'attachment' ? 'ZIP / file' : m.kind}</Badge> {m.title}
                  </div>
                ))}
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}

/* ====================================================================== */
/* Code tab (SRS 3.5)                                                       */
/* ====================================================================== */

function CodeTab(props: {
  materials: Material[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onPatch: (m: Material, patch: { title?: string; body?: Material['body'] }) => void;
  onRemove: (m: Material) => void;
  onInsert: (b: CodeBody) => void;
}) {
  const current = props.materials.find((m) => m.id === props.selectedId) || props.materials[0] || null;
  const [output, setOutput] = useState<RunOutcome | null>(null);
  const [running, setRunning] = useState(false);
  const [stdin, setStdin] = useState('');
  useEffect(() => setOutput(null), [current && current.id]);
  if (!current)
    return (
      <Card>
        <Empty
          icon={Code2}
          title="No code examples in this section"
          hint="Code examples are shown with syntax highlighting; Python, JavaScript, Java and HTML can be run by students."
          action={
            <button className="btn primary" onClick={props.onAdd}>
              <Plus size={16} /> Add code example
            </button>
          }
        />
      </Card>
    );
  const body = current.body as CodeBody;
  const setBody = (patch: Partial<CodeBody>) => props.onPatch(current, { body: Object.assign({}, body, patch) });
  const run = async () => {
    setRunning(true);
    try {
      setOutput(await runCode(body.language, body.source, stdin));
    } catch (e) {
      setOutput({ stdout: '', stderr: e instanceof Error ? e.message : String(e), exitCode: null, timedOut: false, truncated: false, durationMs: 0 });
    } finally {
      setRunning(false);
    }
  };
  return (
    <Card>
      <div className="row wrap mb">
        <select className="select" style={{ width: 220 }} value={current.id} onChange={(e) => props.onSelect(e.target.value)}>
          {props.materials.map((m) => (
            <option key={m.id} value={m.id}>
              {m.title}
            </option>
          ))}
        </select>
        <button className="btn sm" onClick={props.onAdd}>
          <Plus size={15} /> New
        </button>
        <span className="grow" />
        <button className="btn sm" onClick={() => props.onInsert(body)}>
          Insert into document
        </button>
        <button className="icon-btn danger" title="Remove" onClick={() => props.onRemove(current)}>
          <Trash2 size={17} />
        </button>
      </div>
      <div className="grid cols-4 mb" style={{ gap: 10 }}>
        <div className="field">
          <label>Title</label>
          <CommitInput value={current.title} onCommit={(title) => title.trim() && props.onPatch(current, { title })} />
        </div>
        <div className="field">
          <label>Language</label>
          <select className="select" value={body.language} onChange={(e) => setBody({ language: e.target.value as CodeLanguage, runnable: canRun(e.target.value) && body.runnable })}>
            {CODE_LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {CODE_LANGUAGE_LABELS[l]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Theme</label>
          <select className="select" value={body.style.theme} onChange={(e) => setBody({ style: Object.assign({}, body.style, { theme: e.target.value as 'light' | 'dark' }) })}>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </div>
        <div className="field">
          <label>Font size</label>
          <select className="select" value={body.style.fontSize} onChange={(e) => setBody({ style: Object.assign({}, body.style, { fontSize: Number(e.target.value) }) })}>
            {[12, 13, 14, 15, 16, 18, 20].map((s) => (
              <option key={s} value={s}>
                {s}px
              </option>
            ))}
          </select>
        </div>
      </div>
      <CodeEditor key={current.id} value={body.source} language={body.language} style={body.style} onChange={(source) => setBody({ source })} height={340} />
      <div className="row wrap mt">
        <Check checked={body.style.lineNumbers} onChange={(v) => setBody({ style: Object.assign({}, body.style, { lineNumbers: v }) })} label="Line numbers" />
        <Check checked={body.runnable} disabled={!canRun(body.language)} onChange={(v) => setBody({ runnable: v })} label="Students may run this code" />
        <span className="grow" />
        {canRun(body.language) && (
          <button className="btn primary" onClick={run} disabled={running}>
            <Play size={16} /> {running ? 'Running…' : 'Run'}
          </button>
        )}
      </div>
      <div className="field mt">
        <label>Caption</label>
        <CommitInput value={body.caption} placeholder="Explain what the example shows" onCommit={(caption) => setBody({ caption })} />
      </div>
      {(body.language === 'python' || body.language === 'java') && (
        <div className="field mt">
          <label>Program input (stdin, for testing)</label>
          <textarea className="textarea" rows={2} style={{ minHeight: 50 }} value={stdin} onChange={(e) => setStdin(e.target.value)} />
        </div>
      )}
      {output && (
        <div className="mt">
          <div className="section-label">
            Output {output.durationMs ? '(' + output.durationMs + ' ms)' : ''} {output.timedOut && <Badge color="red">Timed out</Badge>}
          </div>
          {output.html !== undefined ? (
            <iframe title="HTML output" sandbox="allow-scripts" srcDoc={output.html} style={{ width: '100%', height: 260, border: '1px solid var(--border)', borderRadius: 10, background: '#fff' }} />
          ) : (
            <div className="code-output" style={{ borderRadius: 10, color: '#e2e8f0' }}>
              {output.stdout}
              {output.stderr && <span className="err">{output.stderr}</span>}
              {!output.stdout && !output.stderr && <span className="muted">(no output, exit code {String(output.exitCode)})</span>}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

/* ====================================================================== */
/* Formula tab (SRS 3.3)                                                    */
/* ====================================================================== */

function FormulaTab(props: { onInsert: (latex: string, block: boolean) => void }) {
  const [latex, setLatex] = useState('x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}');
  const [block, setBlock] = useState(true);
  const previewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (previewRef.current) renderLatex(latex, previewRef.current, block);
  }, [latex, block]);
  const insertSnippet = (s: string) => setLatex((v) => (v ? v + ' ' : '') + s);
  return (
    <Card title="Formula Editor" icon={Sigma}>
      <div className="section-label">Templates</div>
      <div className="row wrap mb" style={{ gap: 6 }}>
        {FORMULA_SNIPPETS.map((s) => (
          <button key={s.label} className="btn sm" onClick={() => insertSnippet(s.latex)} title={s.latex}>
            {s.label}
          </button>
        ))}
      </div>
      <div className="field">
        <label>LaTeX</label>
        <textarea className="textarea mono" rows={4} value={latex} onChange={(e) => setLatex(e.target.value)} spellCheck={false} />
      </div>
      <div className="section-label mt">Preview</div>
      <div className="preview-box" style={{ background: 'var(--blue-50)', minHeight: 110, padding: 16, fontSize: 18 }}>
        <div ref={previewRef} />
      </div>
      <div className="row mt">
        <Check checked={block} onChange={setBlock} label="Display as a separate block (centered)" />
        <span className="grow" />
        <button className="btn primary" disabled={!latex.trim()} onClick={() => props.onInsert(latex.trim(), block)}>
          <Plus size={16} /> Insert into document
        </button>
      </div>
      <div className="muted small mt">Double-click a formula in the document to edit it later.</div>
    </Card>
  );
}

/* ====================================================================== */
/* Table tab (SRS 3.3)                                                      */
/* ====================================================================== */

function TableTab(props: { onInsert: (rows: number, cols: number, header: boolean) => void }) {
  const [rows, setRows] = useState(3);
  const [cols, setCols] = useState(3);
  const [hover, setHover] = useState<[number, number] | null>(null);
  const [header, setHeader] = useState(true);
  return (
    <Card title="Insert Table" icon={TableIcon}>
      <div className="split" style={{ gridTemplateColumns: 'auto 1fr', gap: 28 }}>
        <div>
          <div className="section-label">Pick a size</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(10, 22px)', gap: 3 }} onMouseLeave={() => setHover(null)}>
            {Array.from({ length: 80 }).map((_, i) => {
              const r = Math.floor(i / 10) + 1;
              const c = (i % 10) + 1;
              const [hr, hc] = hover || [rows, cols];
              const on = r <= hr && c <= hc;
              return (
                <div
                  key={i}
                  onMouseEnter={() => setHover([r, c])}
                  onClick={() => {
                    setRows(r);
                    setCols(c);
                  }}
                  style={{ width: 22, height: 22, borderRadius: 4, cursor: 'pointer', border: '1px solid var(--slate-300)', background: on ? 'var(--blue-100)' : 'var(--card)' }}
                />
              );
            })}
          </div>
          <div className="muted small mt">{(hover || [rows, cols]).join(' × ')}</div>
        </div>
        <div className="col" style={{ gap: 12, maxWidth: 360 }}>
          <div className="grid cols-2" style={{ gap: 10 }}>
            <div className="field">
              <label>Rows</label>
              <input className="input" type="number" min={1} max={50} value={rows} onChange={(e) => setRows(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} />
            </div>
            <div className="field">
              <label>Columns</label>
              <input className="input" type="number" min={1} max={20} value={cols} onChange={(e) => setCols(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} />
            </div>
          </div>
          <Check checked={header} onChange={setHeader} label="First row is a header" />
          <button className="btn primary" onClick={() => props.onInsert(rows, cols, header)}>
            <Plus size={16} /> Insert {rows} × {cols} table
          </button>
          <div className="alert info small">
            <Info size={16} />
            <div>Inside the document, use the table buttons of the toolbar to add or delete rows and columns, merge cells or toggle the header. Drag column borders to resize.</div>
          </div>
        </div>
      </div>
    </Card>
  );
}

/* ====================================================================== */
/* Media tab (SRS 3.4: pictures, animations, video, audio)                  */
/* ====================================================================== */

function MediaTab(props: {
  materials: Material[];
  onLink: (assetId: string) => void;
  onPatch: (m: Material, patch: { title?: string; body?: Material['body'] }) => void;
  onRemove: (m: Material) => void;
  onInsertImage: (assetId: string, alt: string) => void;
}) {
  const [picker, setPicker] = useState(false);
  const [assets] = useLoad(() => api.media.list({}), [props.materials.length], [] as Awaited<ReturnType<typeof api.media.list>>);
  const byId = new Map(assets.map((a) => [a.id, a]));
  return (
    <Card
      title="Media"
      icon={ImageIcon}
      actions={
        <button className="btn sm primary" onClick={() => setPicker(true)}>
          <Plus size={15} /> Add media
        </button>
      }
    >
      {props.materials.length === 0 ? (
        <Empty icon={ImageIcon} title="No media in this section" hint="Add pictures, animations (GIF/WebP), video or audio from the media library or upload new files." />
      ) : (
        <div className="grid cols-2">
          {props.materials.map((m) => {
            const body = m.body as MediaBody;
            const asset = body.assetId ? byId.get(body.assetId) : undefined;
            const src = body.assetId ? assetUrl(body.assetId) : '';
            return (
              <div key={m.id} className="card" style={{ padding: 12 }}>
                <div className="preview-box mb">
                  {!asset ? (
                    <span className="muted">File missing</span>
                  ) : asset.kind === 'audio' ? (
                    <audio src={src} controls style={{ width: '90%' }} />
                  ) : asset.kind === 'video' || asset.mimeType.indexOf('video/') === 0 ? (
                    <video src={src} controls loop={body.loop} />
                  ) : (
                    <img src={src} alt={m.title} />
                  )}
                </div>
                <div className="field">
                  <label>Title</label>
                  <CommitInput value={m.title} onCommit={(title) => title.trim() && props.onPatch(m, { title })} />
                </div>
                <div className="field mt">
                  <label>Caption</label>
                  <CommitInput value={body.caption} onCommit={(caption) => props.onPatch(m, { body: Object.assign({}, body, { caption }) })} />
                </div>
                <div className="row wrap mt">
                  {asset && asset.kind !== 'image' && (
                    <>
                      <Check checked={body.loop} onChange={(loop) => props.onPatch(m, { body: Object.assign({}, body, { loop }) })} label="Loop" />
                      <Check checked={body.autoplay} onChange={(autoplay) => props.onPatch(m, { body: Object.assign({}, body, { autoplay }) })} label="Autoplay" />
                    </>
                  )}
                  <span className="grow" />
                  {asset && (asset.kind === 'image' || (asset.kind === 'animation' && asset.mimeType.indexOf('image/') === 0)) && (
                    <button className="btn sm" onClick={() => props.onInsertImage(asset.id, m.title)}>
                      Insert into document
                    </button>
                  )}
                  <button className="icon-btn danger" title="Remove" onClick={() => props.onRemove(m)}>
                    <Trash2 size={16} />
                  </button>
                </div>
                {asset && <div className="muted small mt">{asset.fileName} · {formatBytes(asset.size)}{asset.width ? ' · ' + asset.width + '×' + asset.height : ''}</div>}
              </div>
            );
          })}
        </div>
      )}
      {picker && <AssetPicker kinds={['image', 'animation', 'video', 'audio']} title="Add media" onPick={(a) => props.onLink(a.id)} onClose={() => setPicker(false)} />}
    </Card>
  );
}

/* ====================================================================== */
/* ZIP tab (SRS 3.6)                                                        */
/* ====================================================================== */

function ZipTab(props: {
  materials: Material[];
  onLink: (assetId: string) => void;
  onPatch: (m: Material, patch: { title?: string; body?: Material['body'] }) => void;
  onRemove: (m: Material) => void;
}) {
  const app = useApp();
  const [picker, setPicker] = useState(false);
  const validate = async (m: Material) => {
    const body = m.body as AttachmentBody;
    if (!body.assetId) return;
    const v = await app.run(() => api.media.validateZip(body.assetId as string));
    if (v) {
      props.onPatch(m, { body: Object.assign({}, body, { validation: v }) });
      app.notify(v.valid ? 'The archive is valid.' : 'The archive has problems: ' + v.errors[0], v.valid ? 'success' : 'error');
    }
  };
  return (
    <Card
      title="ZIP Attachments"
      icon={FileArchive}
      actions={
        <button className="btn sm primary" onClick={() => setPicker(true)}>
          <Plus size={15} /> Add file
        </button>
      }
    >
      {props.materials.length === 0 ? (
        <Empty icon={FileArchive} title="No attachments" hint="Attach ZIP archives (project files, data sets) or documents. Archives are checked for integrity and unsafe paths." />
      ) : (
        <div className="col" style={{ gap: 12 }}>
          {props.materials.map((m) => {
            const body = m.body as AttachmentBody;
            const v = body.validation;
            return (
              <div key={m.id} className="card" style={{ padding: 12 }}>
                <div className="row">
                  <FileArchive size={30} color="#f59e0b" />
                  <div className="grow">
                    <CommitInput value={m.title} onCommit={(title) => title.trim() && props.onPatch(m, { title })} />
                  </div>
                  {v ? v.valid ? <Badge color="green"><CheckCircle2 size={13} /> Valid</Badge> : <Badge color="red"><XCircle size={13} /> Invalid</Badge> : <Badge color="gray">Not checked</Badge>}
                  <button className="btn sm" onClick={() => validate(m)}>
                    <ShieldCheck size={15} /> Validate
                  </button>
                  <button className="icon-btn danger" title="Remove" onClick={() => props.onRemove(m)}>
                    <Trash2 size={16} />
                  </button>
                </div>
                <div className="field mt">
                  <label>Description for students</label>
                  <CommitInput value={body.description} onCommit={(description) => props.onPatch(m, { body: Object.assign({}, body, { description }) })} />
                </div>
                {v && (
                  <div className="mt">
                    <div className="muted small">
                      {v.fileName} · {formatBytes(v.fileSize)} · {v.entryCount} entries · {formatBytes(v.totalUncompressedSize)} unpacked · checked {formatDateTime(v.validatedAt)}
                    </div>
                    {v.errors.map((e) => (
                      <div key={e} className="alert error small mt">{e}</div>
                    ))}
                    {v.warnings.map((w) => (
                      <div key={w} className="alert warn small mt">{w}</div>
                    ))}
                    {v.entries.length > 0 && (
                      <div className="table-wrap mt" style={{ maxHeight: 200 }}>
                        <table className="table">
                          <thead>
                            <tr>
                              <th>Entry</th>
                              <th className="right">Size</th>
                            </tr>
                          </thead>
                          <tbody>
                            {v.entries.map((e) => (
                              <tr key={e.name}>
                                <td className="mono small">{e.name}</td>
                                <td className="right small">{e.isDirectory ? '—' : formatBytes(e.size)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {picker && <AssetPicker kinds={['zip', 'document', 'other']} title="Add attachment" onPick={(a) => props.onLink(a.id)} onClose={() => setPicker(false)} />}
    </Card>
  );
}
