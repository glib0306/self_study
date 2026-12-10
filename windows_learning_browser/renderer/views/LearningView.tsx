/**
 * Course content viewer (SRS 6.4, 9): chapter/section navigation, learning
 * materials (documents, code, media, attachments), practice questions and notes.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  BookMarked,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleDot,
  Code2,
  Download,
  FileText,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  StickyNote,
  Paperclip,
  Play,
  Save,
  Sparkles,
  Trash2,
  XCircle,
  HelpCircle
} from 'lucide-react';
import { CourseOutline, CourseSummary, NoteRecord, PracticeOutcome, SectionView } from '../../shared/browser';
import { CodeBody, MediaBody, AttachmentBody, assetUrl, Question } from '../../shared/domain';
import { api } from '../lib/api';
import { Translate, useApp, useLoad } from '../lib/app';
import { errorMessage, formatBytes, formatDateTime } from '../lib/format';
import { canRun, runCode, RunOutcome } from '../lib/runCode';
import { CodeBlock, docHasContent, DocView } from '../components/DocView';
import { emptyResponse, isAnswered, PlayerResponse, QuestionPlayer } from '../components/QuestionPlayer';
import { Badge, Card, CourseIcon, Empty, ProgressBar, Spinner, Tabs } from '../components/ui';

type Tab = 'content' | 'code' | 'media' | 'practice' | 'notes';

function CodeMaterial(props: { title: string; body: CodeBody; t: Translate }) {
  const [out, setOut] = useState<RunOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const b = props.body;
  const run = async () => {
    setBusy(true);
    try {
      setOut(await runCode(b.language, b.source));
    } catch (e) {
      setOut({ stdout: '', stderr: errorMessage(e), exitCode: 1, timedOut: false, truncated: false, durationMs: 0 });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mb">
      <div className="material-title">
        <Code2 size={16} /> {props.title}
      </div>
      <CodeBlock
        code={b.source}
        language={b.language}
        lineNumbers={b.style.lineNumbers}
        theme={b.style.theme}
        fontSize={b.style.fontSize}
        caption={b.caption}
        actions={
          b.runnable && canRun(b.language) ? (
            <button className="run-btn" onClick={run} disabled={busy}>
              {busy ? <Spinner /> : <Play size={13} />} {props.t('Run')}
            </button>
          ) : null
        }
      />
      {out && (
        <div className="code-output-box">
          {out.html != null ? (
            <iframe title="HTML output" sandbox="allow-scripts" srcDoc={out.html} style={{ width: '100%', height: 260, border: 0, background: '#fff' }} />
          ) : (
            <>
              {out.stdout && <pre>{out.stdout}</pre>}
              {out.stderr && <pre className="err">{out.stderr}</pre>}
              {!out.stdout && !out.stderr && <pre className="muted">{props.t('(no output)')}</pre>}
              <div className="small muted">
                {out.timedOut ? props.t('Stopped: time limit exceeded') : props.t('Exit code') + ' ' + out.exitCode} · {out.durationMs} ms
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function MediaMaterial(props: { title: string; body: MediaBody; asset?: SectionView['assets'][string]; t: Translate }) {
  const b = props.body;
  if (!b.assetId) return null;
  const mime = props.asset ? props.asset.mimeType : '';
  const src = assetUrl(b.assetId);
  let el: React.ReactNode;
  if (mime.indexOf('video/') === 0) el = <video src={src} controls loop={b.loop} autoPlay={b.autoplay} muted={b.autoplay} controlsList="nodownload" />;
  else if (mime.indexOf('audio/') === 0) el = <audio src={src} controls loop={b.loop} controlsList="nodownload" />;
  else el = <img src={src} alt={b.caption || props.title} draggable={false} />;
  return (
    <figure className="media-material">
      <div className="material-title">
        <ImageIcon size={16} /> {props.title}
      </div>
      {el}
      {b.caption && <figcaption>{b.caption}</figcaption>}
    </figure>
  );
}

function AttachmentMaterial(props: { title: string; body: AttachmentBody; asset?: SectionView['assets'][string]; t: Translate }) {
  const app = useApp();
  const b = props.body;
  if (!b.assetId) return null;
  return (
    <div className="attachment-row">
      <Paperclip size={20} />
      <div className="grow">
        <div style={{ fontWeight: 600 }}>{props.title}</div>
        <div className="small muted">
          {props.asset ? props.asset.fileName + ' · ' + formatBytes(props.asset.size) : ''} {b.description ? ' · ' + b.description : ''}
        </div>
      </div>
      <button className="btn sm" onClick={() => app.run(() => api.library.saveAttachment(b.assetId as string)).then((p) => p && app.notify(props.t('Saved to {path}', { path: p }), 'success'))}>
        <Download size={14} /> {props.t('Save')}
      </button>
    </div>
  );
}

function PracticeItem(props: { courseId: string; q: SectionView['questions'][number]; hint?: SectionView['practiceHints'][string]; index: number; t: Translate; fontScale: number; onChecked: (scoreDelta: number) => void }) {
  const app = useApp();
  const t = props.t;
  const [response, setResponse] = useState<PlayerResponse>(() => emptyResponse(props.q));
  const [outcome, setOutcome] = useState<PracticeOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    const r = await app.run(() => api.learn.practiceCheck(props.courseId, props.q.id, response));
    setBusy(false);
    if (r) {
      setOutcome(r);
      props.onChecked(r.scoreDelta);
    }
  };
  return (
    <div className="practice-item" data-question={props.q.id}>
      <div className="row mb">
        <span className="q-number">{props.index + 1}</span>
        <div className="grow" style={{ fontWeight: 700 }}>
          {props.q.title}
        </div>
        {props.hint && props.hint.recommended && (
          <Badge color="green">
            <span data-testid="practice-recommended">{t('Recommended next')}</span>
          </Badge>
        )}
        {props.hint && !props.hint.mastered && (
          <span className={'fit-chip fit-' + props.hint.fit} title={t('Chosen for you from the answers on this device. Your learning score is not affected.')} data-fit={props.hint.fit}>
            {t(props.hint.fit === 'easy' ? 'Easy for you' : props.hint.fit === 'hard' ? 'Challenging' : 'Just right')}
          </span>
        )}
        {props.hint && props.hint.mastered && <span className="fit-chip fit-done">{t('Mastered')}</span>}
        <Badge color="purple">{t(props.q.type.replace('_', ' ').replace(/\b\w/g, (m) => m.toUpperCase()))}</Badge>
        <span className="small muted">{t('{n} points', { n: props.q.weight })}</span>
      </div>
      <QuestionPlayer question={props.q} full={outcome ? (outcome.revealed as Question | null) : null} response={response} onResponse={setResponse} t={t} fontScale={props.fontScale} />
      <div className="row mt">
        {!outcome ? (
          <button className="btn primary" disabled={busy || !isAnswered(response)} onClick={check} data-testid="practice-check">
            <CheckCircle2 size={16} /> {t('Check answer')}
          </button>
        ) : (
          <>
            <div className={'result-banner ' + (outcome.correct ? 'ok' : 'bad')}>
              {outcome.correct ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
              {outcome.correct ? t('Correct') : t('Not fully correct')} — {outcome.earned} / {outcome.weight} {t('points')}
              {outcome.scoreDelta !== 0 && <span className="score-delta">{(outcome.scoreDelta > 0 ? '+' : '') + outcome.scoreDelta} {t('learning score')}</span>}
            </div>
            <button
              className="btn"
              onClick={() => {
                setOutcome(null);
                setResponse(emptyResponse(props.q));
              }}
            >
              {t('Try again')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function NotesPanel(props: { courseId: string; sectionId: string; t: Translate }) {
  const app = useApp();
  const t = props.t;
  const [notes, reload] = useLoad<NoteRecord[]>(() => api.learn.notes(props.courseId, props.sectionId), [props.sectionId], []);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const add = async () => {
    if (!text.trim()) return;
    if ((await app.run(() => api.learn.addNote(props.courseId, props.sectionId, text), t('Note saved.'))) !== undefined) {
      setText('');
      reload();
    }
  };
  const remove = async (n: NoteRecord) => {
    if (!(await app.confirm({ title: t('Delete note'), message: t('Delete this note? This cannot be undone.'), confirmText: t('Delete'), danger: true }))) return;
    if ((await app.run(() => api.learn.deleteNote(n.id))) !== undefined) reload();
  };
  return (
    <div>
      <textarea
        className="textarea"
        rows={4}
        placeholder={t('Write a note about this section...')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.ctrlKey) {
            e.preventDefault();
            add();
          }
        }}
        title={t('Ctrl+Enter saves the note')}
        data-testid="note-text"
      />
      <div className="row mt mb">
        <button
          className="btn primary"
          disabled={!text.trim()}
          onClick={add}
          data-testid="note-add"
        >
          <Save size={16} /> {t('Save note')}
        </button>
      </div>
      {notes.length === 0 ? (
        <Empty icon={StickyNote} title={t('No notes for this section yet')} />
      ) : (
        notes.map((n) => (
          <div key={n.id} className="note-card">
            {editing === n.id ? (
              <>
                <textarea className="textarea" rows={3} value={editText} onChange={(e) => setEditText(e.target.value)} />
                <div className="row mt">
                  <button
                    className="btn sm primary"
                    disabled={!editText.trim()}
                    onClick={async () => {
                      // Keeps the editor open (and the text) when saving fails.
                      if ((await app.run(() => api.learn.updateNote(n.id, editText))) === undefined) return;
                      setEditing(null);
                      reload();
                    }}
                  >
                    {t('Save')}
                  </button>
                  <button className="btn sm" onClick={() => setEditing(null)}>
                    {t('Cancel')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div style={{ whiteSpace: 'pre-wrap' }}>{n.text}</div>
                <div className="row small muted mt-sm">
                  <span className="grow">{formatDateTime(n.updatedAt)}</span>
                  <button
                    className="link-btn"
                    onClick={() => {
                      setEditing(n.id);
                      setEditText(n.text);
                    }}
                  >
                    {t('Edit')}
                  </button>
                  <button className="icon-btn danger" title={t('Delete')} onClick={() => remove(n)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </>
            )}
          </div>
        ))
      )}
    </div>
  );
}

function StatusIcon(props: { status: string }) {
  if (props.status === 'completed') return <CheckCircle2 size={16} className="st-done" />;
  if (props.status === 'in_progress') return <CircleDot size={16} className="st-progress" />;
  return <Circle size={16} className="st-none" />;
}

function CoursePicker() {
  const app = useApp();
  const t = app.t;
  const [courses] = useLoad<CourseSummary[]>(() => api.library.list(), [], []);
  const usable = courses.filter((c) => c.authorized);
  return (
    <div className="page">
      <div className="page-header">
        <BookOpen size={40} className="page-icon" />
        <div>
          <h1>{t('Learning')}</h1>
          <div className="subtitle">{t('Choose a course to study')}</div>
        </div>
      </div>
      {usable.length === 0 ? (
        <Card>
          <Empty title={t('No authorized course')} hint={t('Import a course and activate its license first.')} action={<button className="btn primary" onClick={() => app.navigate('courses')}>{t('Go to My Courses')}</button>} />
        </Card>
      ) : (
        <div className="course-grid">
          {usable.map((c) => (
            <div key={c.courseId} className="course-card" onClick={() => app.navigate('learning', { courseId: c.courseId, sectionId: c.lastSectionId })}>
              <CourseIcon title={c.title} hue={c.hue} size={56} />
              <div className="course-card-body">
                <div className="course-card-title">{c.title}</div>
                <ProgressBar value={c.progressPercent} label />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function LearningView() {
  const app = useApp();
  const [courseId, setCourseId] = useState<string | null>(app.params.courseId || null);
  const [resolved, setResolved] = useState(!!app.params.courseId);

  useEffect(() => {
    if (app.params.courseId) {
      setCourseId(app.params.courseId);
      setResolved(true);
      return;
    }
    if (!app.settings.rememberLastCourse) {
      setResolved(true);
      return;
    }
    api.library
      .list()
      .then((list) => {
        const last = list.filter((c) => c.authorized && c.lastAccessedAt).sort((a, b) => String(b.lastAccessedAt).localeCompare(String(a.lastAccessedAt)))[0];
        if (last) setCourseId(last.courseId);
      })
      .catch(() => undefined)
      .then(() => setResolved(true));
  }, [app.params.courseId, app.settings.rememberLastCourse]);

  if (!resolved) return <div className="page" />;
  if (!courseId) return <CoursePicker />;
  return <Reader key={courseId} courseId={courseId} initialSectionId={app.params.sectionId || null} initialTab={(app.params.tab as Tab) || 'content'} />;
}

function Reader(props: { courseId: string; initialSectionId: string | null; initialTab: Tab }) {
  const app = useApp();
  const t = app.t;
  const [outline, setOutline] = useState<CourseOutline | null>(null);
  const [sectionId, setSectionId] = useState<string | null>(props.initialSectionId);
  const [view, setView] = useState<SectionView | null>(null);
  const [tab, setTab] = useState<Tab>(props.initialTab);
  const [side, setSide] = useState<'outline' | 'resources'>('outline');
  const [fontScale, setFontScale] = useState(app.settings.fontScale);
  const [full, setFull] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const saveTimer = useRef<number | null>(null);
  /** Section the student asked for last; answers for sections left meanwhile are ignored. */
  const wanted = useRef<string | null>(props.initialSectionId);
  const [completing, setCompleting] = useState(false);

  useEffect(() => {
    api.learn
      .outline(props.courseId)
      .then((o) => {
        setOutline(o);
        // A section remembered from an older course version may no longer exist: fall back to the last or first section.
        const exists = (id: string | null) => !!id && o.chapters.some((c) => c.sections.some((s) => s.id === id));
        if (!exists(sectionId)) {
          const first = o.chapters.length && o.chapters[0].sections.length ? o.chapters[0].sections[0].id : null;
          setSectionId(exists(o.lastSectionId) ? o.lastSectionId : first);
        }
      })
      .catch((e) => setError(errorMessage(e)));
  }, [props.courseId]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadSection = (id: string, restoreScroll = true) => {
    wanted.current = id;
    return api.learn
      .section(props.courseId, id)
      .then(async (v) => {
        if (wanted.current !== id) return;
        setError(null);
        setView(v);
        if (!restoreScroll) return;
        const pos = await api.learn.scroll(id).catch(() => 0);
        requestAnimationFrame(() => {
          const el = scrollRef.current;
          if (el) el.scrollTop = pos * Math.max(0, el.scrollHeight - el.clientHeight);
        });
      })
      .catch((e) => {
        if (wanted.current === id) setError(errorMessage(e));
      });
  };

  useEffect(() => {
    if (sectionId) loadSection(sectionId);
  }, [sectionId]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshOutline = () => api.learn.outline(props.courseId).then(setOutline).catch(() => undefined);

  const go = (id: string | null) => {
    if (!id) return;
    setSectionId(id);
    setTab('content');
  };

  const complete = async () => {
    if (!view || completing) return;
    setCompleting(true);
    const r = await app.run(() => api.learn.complete(props.courseId, view.sectionId));
    setCompleting(false);
    if (!r) return;
    if (r.scoreDelta) app.notify(t('Section completed: +{n} learning score', { n: r.scoreDelta }), 'success');
    await refreshOutline();
    if (view.nextSectionId) go(view.nextSectionId);
    else loadSection(view.sectionId);
    app.bump();
  };

  const onScroll = () => {
    // Only the reading position of the text is remembered, not of the other tabs.
    if (!view || !scrollRef.current || tab !== 'content') return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    const el = scrollRef.current;
    const id = view.sectionId;
    saveTimer.current = window.setTimeout(() => {
      const max = el.scrollHeight - el.clientHeight;
      api.learn.saveScroll(id, max > 0 ? el.scrollTop / max : 0).catch(() => undefined);
    }, 600);
  };

  const flat = useMemo(() => (outline ? outline.chapters.reduce((all, c) => all.concat(c.sections.map((s) => ({ id: s.id, title: s.title, chapter: c.title }))), [] as Array<{ id: string; title: string; chapter: string }>) : []), [outline]);
  const codeMaterials = view ? view.materials.filter((m) => m.body.kind === 'code') : [];
  const mediaMaterials = view ? view.materials.filter((m) => m.body.kind === 'media' || m.body.kind === 'attachment') : [];

  if (error)
    return (
      <div className="page">
        <div className="alert error" data-testid="learning-error">
          {t(error)}
        </div>
        <div className="row mt">
          <button className="btn" onClick={() => app.navigate('courses')}>
            <ArrowLeft size={16} /> {t('Back to My Courses')}
          </button>
          <button className="btn primary" onClick={() => app.navigate('license', { courseId: props.courseId, tab: 'activate' })}>
            {t('License (QR)')}
          </button>
        </div>
      </div>
    );
  if (!outline) return <div className="page"><Spinner /></div>;
  if (flat.length === 0)
    return (
      <div className="page">
        <Empty title={t('This course has no sections.')} />
      </div>
    );

  const tabs: Array<{ id: Tab; label: string; icon: typeof FileText }> = [
    { id: 'content', label: t('Content'), icon: FileText },
    { id: 'code', label: t('Code') + (codeMaterials.length ? ' (' + codeMaterials.length + ')' : ''), icon: Code2 },
    { id: 'media', label: t('Media') + (mediaMaterials.length ? ' (' + mediaMaterials.length + ')' : ''), icon: ImageIcon },
    { id: 'practice', label: t('Practice') + (view && view.questions.length ? ' (' + view.questions.length + ')' : ''), icon: Sparkles },
    { id: 'notes', label: t('Notes'), icon: StickyNote }
  ];

  return (
    <div className={'reader' + (full ? ' full' : '')} data-testid="reader">
      <div className="reader-main">
        <div className="reader-top">
          <button className="icon-btn" onClick={() => app.navigate('courses', { courseId: props.courseId })} title={t('Back')}>
            <ArrowLeft size={20} />
          </button>
          <div className="breadcrumb">
            <span>{outline.title}</span>
            <ChevronRight size={14} />
            <span>{view ? view.chapterTitle : ''}</span>
            <ChevronRight size={14} />
            <strong>{view ? view.title : ''}</strong>
          </div>
          <div className="reader-tools">
            <button className="tool-btn" onClick={() => setFontScale((f) => Math.max(70, f - 10))} title={t('Smaller text')}>
              A-
            </button>
            <button className="tool-btn" onClick={() => setFontScale(app.settings.fontScale)} title={t('Default size')}>
              A
            </button>
            <button className="tool-btn" onClick={() => setFontScale((f) => Math.min(200, f + 10))} title={t('Larger text')}>
              A+
            </button>
            <button
              className={'tool-btn' + (view && view.bookmarked ? ' on' : '')}
              title={t('Bookmark')}
              onClick={async () => {
                if (!view) return;
                const b = await app.run(() => api.learn.toggleBookmark(props.courseId, view.sectionId), view.bookmarked ? t('Bookmark removed.') : t('Bookmark added.'));
                if (b !== undefined) setView((cur) => (cur && cur.sectionId === view.sectionId ? Object.assign({}, cur, { bookmarked: b }) : cur));
              }}
              data-testid="bookmark"
            >
              {view && view.bookmarked ? <BookMarked size={17} /> : <Bookmark size={17} />}
            </button>
            <button className="tool-btn" title={t('Full screen')} onClick={() => setFull((f) => !f)}>
              {full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
            </button>
          </div>
        </div>
        <Tabs tabs={tabs} value={tab} onChange={setTab} />
        <div className="reader-scroll" ref={scrollRef} onScroll={onScroll}>
          {!view ? (
            <Spinner />
          ) : tab === 'content' ? (
            <div className="reader-page">
              {!startsWithTitle(view.doc, view.title) && <h1 className="section-title">{view.title}</h1>}
              {docHasContent(view.doc) ? <DocView doc={view.doc} fontScale={fontScale} /> : <Empty icon={FileText} title={t('This section has no text. See its materials and practice.')} />}
            </div>
          ) : tab === 'code' ? (
            <div className="reader-page">{codeMaterials.length === 0 ? <Empty icon={Code2} title={t('No code examples in this section')} /> : codeMaterials.map((m) => <CodeMaterial key={m.id} title={m.title} body={m.body as CodeBody} t={t} />)}</div>
          ) : tab === 'media' ? (
            <div className="reader-page">
              {mediaMaterials.length === 0 ? (
                <Empty icon={ImageIcon} title={t('No media in this section')} />
              ) : (
                mediaMaterials.map((m) =>
                  m.body.kind === 'media' ? (
                    <MediaMaterial key={m.id} title={m.title} body={m.body} asset={m.body.assetId ? view.assets[m.body.assetId] : undefined} t={t} />
                  ) : (
                    <AttachmentMaterial key={m.id} title={m.title} body={m.body as AttachmentBody} asset={(m.body as AttachmentBody).assetId ? view.assets[(m.body as AttachmentBody).assetId as string] : undefined} t={t} />
                  )
                )
              )}
            </div>
          ) : tab === 'practice' ? (
            <div className="reader-page">
              {view.questions.length === 0 ? (
                <Empty icon={Sparkles} title={t('No practice questions in this section')} />
              ) : (
                view.questions.map((q, i) => (
                  <PracticeItem key={q.id} courseId={props.courseId} q={q} hint={view.practiceHints ? view.practiceHints[q.id] : undefined} index={i} t={t} fontScale={fontScale} onChecked={(delta) => {
                      // Refreshes the progress card without jumping the scroll position.
                      loadSection(view.sectionId, false);
                      if (delta) app.bump();
                    }} />
                ))
              )}
            </div>
          ) : (
            <div className="reader-page">
              <NotesPanel courseId={props.courseId} sectionId={view.sectionId} t={t} />
            </div>
          )}
        </div>
        <div className="reader-foot">
          <button className="btn" disabled={!view || !view.prevSectionId} onClick={() => view && go(view.prevSectionId)}>
            <ChevronLeft size={16} /> {t('Previous')}
          </button>
          <div className="grow" />
          <select className="select page-select" value={sectionId || ''} onChange={(e) => go(e.target.value)} data-testid="page-select">
            {flat.map((s, i) => (
              <option key={s.id} value={s.id}>
                {t('Page {i} / {n}', { i: i + 1, n: flat.length })} — {s.title}
              </option>
            ))}
          </select>
          <div className="grow" />
          {view && view.status !== 'completed' ? (
            <button className="btn success" onClick={complete} disabled={completing} data-testid="complete">
              {completing ? <Spinner /> : <CheckCircle2 size={16} />} {t('Mark as completed')}
            </button>
          ) : (
            <Badge color="green">
              <CheckCircle2 size={14} /> {t('Completed')}
            </Badge>
          )}
          <button className="btn primary" disabled={!view || !view.nextSectionId} onClick={() => view && go(view.nextSectionId)} data-testid="next">
            {t('Next')} <ChevronRight size={16} />
          </button>
        </div>
      </div>
      <aside className="reader-side">
        <div className="card">
          <Tabs
            className="pill-tabs mb"
            tabs={[
              { id: 'outline', label: t('Course Outline') },
              { id: 'resources', label: t('Resources') }
            ]}
            value={side}
            onChange={setSide}
          />
          {side === 'outline' ? (
            <div className="outline">
              {outline.chapters.map((c, ci) => (
                <div key={c.id} className="outline-chapter">
                  <div className="outline-chapter-title">
                    {t('Chapter {n}', { n: ci + 1 })}: {c.title}
                  </div>
                  {c.sections.map((s) => (
                    <button key={s.id} className={'outline-row' + (s.id === sectionId ? ' active' : '')} onClick={() => go(s.id)}>
                      <StatusIcon status={s.status} />
                      <span className="grow ellipsis">{s.title}</span>
                      {s.questionCount > 0 && (
                        <span className="small muted outline-q" title={t('{n} questions', { n: s.questionCount })}>
                          <HelpCircle size={12} /> {s.questionCount}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          ) : view ? (
            <div className="col">
              {view.materials.length === 0 && <div className="muted small">{t('No resources in this section')}</div>}
              {view.materials.map((m) => (
                <button key={m.id} className="resource-row" onClick={() => setTab(m.body.kind === 'code' ? 'code' : 'media')}>
                  {m.body.kind === 'code' ? <Code2 size={16} /> : m.body.kind === 'media' ? <ImageIcon size={16} /> : <Paperclip size={16} />}
                  <span className="grow ellipsis">{m.title}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        {view && (
          <Card title={t('Learning Progress')}>
            <div className="small muted mb">{view.chapterTitle}</div>
            <ProgressBar value={view.chapterPercent} label height={10} />
            <div className="kv-line mt">
              <span>{t('Sections completed')}</span>
              <strong>
                {view.chapterSectionsCompleted} / {view.chapterSectionCount}
              </strong>
            </div>
            <div className="kv-line">
              <span>{t('Practices completed')}</span>
              <strong>
                {view.practicesCompleted} / {view.practiceCount}
              </strong>
            </div>
            <div className="kv-line">
              <span>{t('Assessment score')}</span>
              <strong>{view.assessmentPercent == null ? '-' : view.assessmentPercent + '%'}</strong>
            </div>
          </Card>
        )}
      </aside>
    </div>
  );
}

/** True when the section text already begins with a heading that repeats the section title. */
function startsWithTitle(doc: unknown, title: string): boolean {
  const first = doc && typeof doc === 'object' && Array.isArray((doc as { content?: unknown[] }).content) ? ((doc as { content: unknown[] }).content[0] as { type?: string; content?: Array<{ text?: string }> } | undefined) : undefined;
  if (!first || first.type !== 'heading' || !Array.isArray(first.content)) return false;
  return first.content.map((n) => n.text || '').join('').trim().toLowerCase() === title.trim().toLowerCase();
}
