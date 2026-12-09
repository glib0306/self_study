/**
 * Examination interface (SRS 6.4, 9): available assessments, timed attempts
 * with a question navigator and autosave, results and answer review.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Eye,
  Flag,
  History,
  ListChecks,
  PlayCircle,
  Send,
  Timer,
  Trophy,
  XCircle
} from 'lucide-react';
import { AssessmentSummary, ExamAttemptView, ExamResultView, ExamReview, StudentQuestion } from '../../shared/browser';
import { QUESTION_TYPES, Question } from '../../shared/domain';
import { api } from '../lib/api';
import { Translate, useApp, useLoad } from '../lib/app';
import { errorMessage, formatDateTime, formatDuration, round1 } from '../lib/format';
import { emptyResponse, isAnswered, PlayerResponse, QuestionPlayer } from '../components/QuestionPlayer';
import { Badge, Card, CourseIcon, Empty, PageHeader, ProgressBar, Spinner, Tabs } from '../components/ui';
import { courseHueOf } from './shared';

type Tab = 'take' | 'results' | 'history';

export function typeLabel(t: Translate, type: string): string {
  const found = QUESTION_TYPES.find((x) => x.type === type);
  return t(found ? found.label : type);
}

function AssessmentList(props: { onStart: (a: AssessmentSummary) => void }) {
  const app = useApp();
  const t = app.t;
  const [items, , loading] = useLoad<AssessmentSummary[]>(() => api.exams.list(null), [app.version], []);
  if (loading && items.length === 0) return <Spinner />;
  if (items.length === 0)
    return (
      <Card>
        <Empty icon={ClipboardCheck} title={t('No assessments available')} hint={t('Assessments appear here for courses you are licensed for.')} />
      </Card>
    );
  return (
    <div className="assessment-grid">
      {items.map((a) => (
        <div key={a.assessment.id} className="assessment-card" data-assessment={a.assessment.id}>
          <div className="row">
            <CourseIcon title={a.courseTitle} hue={courseHueOf(a.courseId)} size={46} />
            <div className="grow">
              <div style={{ fontWeight: 700 }}>{a.assessment.title}</div>
              <div className="small muted ellipsis">
                {a.courseTitle}
                {a.chapterTitle ? ' · ' + a.chapterTitle : ''}
              </div>
            </div>
            {a.bestPercent != null && <Badge color={a.bestPercent >= (100 * a.assessment.passingScore) / Math.max(1, a.assessment.totalScore) ? 'green' : 'amber'}>{t('Best')} {round1(a.bestPercent)}%</Badge>}
          </div>
          <div className="exam-facts">
            <div>
              <ListChecks size={15} /> {t('{n} questions', { n: a.questionCount })}
            </div>
            <div>
              <Award size={15} /> {t('Total {n}', { n: a.assessment.totalScore })}
            </div>
            <div>
              <Clock size={15} /> {a.assessment.durationMinutes > 0 ? t('{n} min', { n: a.assessment.durationMinutes }) : t('No time limit')}
            </div>
            <div>
              <Trophy size={15} /> {t('Pass {n}', { n: a.assessment.passingScore })}
            </div>
          </div>
          <div className="row">
            <span className="small muted grow">{t('Attempts')}: {a.attempts}</span>
            <button className={'btn ' + (a.inProgressAttemptId ? 'accent' : 'primary')} onClick={() => props.onStart(a)} data-testid="start-exam">
              <PlayCircle size={16} /> {a.inProgressAttemptId ? t('Resume') : a.attempts ? t('Retake') : t('Start')}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function ResultSummary(props: { r: ExamResultView; t: Translate; onReview: () => void; onBack: () => void }) {
  const r = props.r;
  const t = props.t;
  return (
    <div className="result-page" data-testid="exam-result">
      <div className={'result-hero ' + (r.passed ? 'pass' : 'fail')}>
        {r.passed ? <Trophy size={44} /> : <XCircle size={44} />}
        <div>
          <div className="result-title">{r.passed ? t('Congratulations, you passed!') : t('Not passed this time')}</div>
          <div>
            {r.assessmentTitle} · {r.courseTitle}
          </div>
          {r.autoSubmitted && <div className="small">{t('Time was up, so the assessment was submitted automatically.')}</div>}
        </div>
        <div className="result-score">
          <div className="big" data-testid="result-score">
            {round1(r.score)}
            <span>/ {r.totalScore}</span>
          </div>
          <div>{round1(r.percent)}%</div>
        </div>
      </div>
      <div className="grid cols-4 mt">
        <div className="mini-stat card">
          <div className="v">
            {r.correctCount}/{r.questionCount}
          </div>
          <div className="l">{t('Correct answers')}</div>
        </div>
        <div className="mini-stat card">
          <div className="v">{r.passingScore}</div>
          <div className="l">{t('Passing score')}</div>
        </div>
        <div className="mini-stat card">
          <div className="v">{formatDuration(r.durationSeconds)}</div>
          <div className="l">{t('Time used')}</div>
        </div>
        <div className="mini-stat card">
          <div className="v" style={{ color: r.scoreDelta >= 0 ? 'var(--green-600)' : 'var(--red-600)' }}>{(r.scoreDelta > 0 ? '+' : '') + r.scoreDelta}</div>
          <div className="l">{t('Learning score change')}</div>
        </div>
      </div>
      {r.byCategory.length > 0 && (
        <Card title={t('Results by ability category')} className="mt">
          {r.byCategory.map((c) => (
            <div key={c.name} className="row mb">
              <span style={{ width: 200 }}>{t(c.name)}</span>
              <div className="grow">
                <ProgressBar value={c.percent} label color={c.percent >= 80 ? '#16a34a' : c.percent < 50 ? '#dc2626' : '#2563eb'} />
              </div>
            </div>
          ))}
          {(r.strongAreas.length > 0 || r.weakAreas.length > 0) && (
            <div className="small mt">
              {r.strongAreas.length > 0 && (
                <div>
                  <strong>{t('Strong areas')}:</strong> {r.strongAreas.map((x) => t(x)).join(', ')}
                </div>
              )}
              {r.weakAreas.length > 0 && (
                <div>
                  <strong>{t('Weak areas')}:</strong> {r.weakAreas.map((x) => t(x)).join(', ')}
                </div>
              )}
              {r.sectionsToReview.length > 0 && (
                <div>
                  <strong>{t('Sections to review')}:</strong> {r.sectionsToReview.join(', ')}
                </div>
              )}
            </div>
          )}
        </Card>
      )}
      <div className="row mt">
        <button className="btn" onClick={props.onBack}>
          <ChevronLeft size={16} /> {t('Back to assessments')}
        </button>
        <button className="btn primary" onClick={props.onReview} data-testid="review">
          <Eye size={16} /> {t('Review answers')}
        </button>
      </div>
    </div>
  );
}

function ReviewList(props: { attemptId: string; t: Translate; onBack: () => void }) {
  const t = props.t;
  const [review] = useLoad<ExamReview | null>(() => api.exams.review(props.attemptId), [props.attemptId], null);
  if (!review) return <Spinner />;
  return (
    <div data-testid="exam-review">
      <div className="row mb">
        <button className="btn" onClick={props.onBack}>
          <ChevronLeft size={16} /> {t('Back')}
        </button>
        <h3 className="grow">
          {review.assessmentTitle} — {round1(review.score)} / {review.totalScore}
        </h3>
      </div>
      {review.items.map((it, i) => {
        const q = it.question as Question;
        const sq: StudentQuestion = { id: q.id, type: q.type, title: q.title, description: q.description, content: q.content, weight: q.weight, categoryName: null, difficulty: q.difficulty, spec: q.spec };
        const resp = (it.response as PlayerResponse) || emptyResponse(sq);
        return (
          <div key={q.id} className="card mb">
            <div className="row mb">
              <span className={'q-number ' + (it.correct ? 'ok' : 'bad')}>{i + 1}</span>
              <strong className="grow">{q.title}</strong>
              <Badge color={it.correct ? 'green' : it.fraction > 0 ? 'amber' : 'red'}>
                {it.earned} / {q.weight}
              </Badge>
            </div>
            <QuestionPlayer question={sq} full={q} response={resp} onResponse={() => undefined} t={t} />
          </div>
        );
      })}
    </div>
  );
}

function ExamRunner(props: { attemptId: string; onFinished: (r: ExamResultView) => void }) {
  const app = useApp();
  const t = app.t;
  const [view, setView] = useState<ExamAttemptView | null>(null);
  const [responses, setResponses] = useState<Record<string, PlayerResponse>>({});
  const [flagged, setFlagged] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [skew, setSkew] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const dirty = useRef(false);
  const latest = useRef({ responses, flagged, index });
  latest.current = { responses, flagged, index };

  useEffect(() => {
    api.exams
      .view(props.attemptId)
      .then(async (v) => {
        if (v.status === 'submitted') {
          props.onFinished(await api.exams.result(v.attemptId));
          return;
        }
        setSkew(new Date(v.serverNow).getTime() - Date.now());
        const r: Record<string, PlayerResponse> = {};
        v.questions.forEach((q) => (r[q.id] = (v.responses[q.id] as PlayerResponse) || emptyResponse(q)));
        setResponses(r);
        setFlagged(v.flagged);
        setIndex(Math.min(v.currentIndex, v.questions.length - 1));
        setView(v);
      })
      .catch((e) => app.notify(errorMessage(e), 'error'));
  }, [props.attemptId]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useCallback(async () => {
    if (!dirty.current) return true;
    dirty.current = false;
    const l = latest.current;
    const answered: Record<string, PlayerResponse> = {};
    Object.keys(l.responses).forEach((k) => {
      if (isAnswered(l.responses[k])) answered[k] = l.responses[k];
    });
    try {
      return await api.exams.save(props.attemptId, answered, l.flagged, l.index);
    } catch (e) {
      dirty.current = true;
      return true;
    }
  }, [props.attemptId]);

  // Autosave every few seconds and when leaving.
  useEffect(() => {
    const timer = window.setInterval(() => {
      save().then((stillOpen) => {
        if (!stillOpen) api.exams.result(props.attemptId).then(props.onFinished).catch(() => undefined);
      });
    }, 3000);
    return () => {
      window.clearInterval(timer);
      save();
    };
  }, [save, props.attemptId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Saves shortly after every change too, so closing the window loses at most a moment of work.
  useEffect(() => {
    if (!dirty.current) return;
    const timer = window.setTimeout(() => {
      save();
    }, 800);
    return () => window.clearTimeout(timer);
  }, [responses, flagged, index, save]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    app.setNavigationGuard(async () => {
      await save();
      return app.confirm({ title: t('Leave the assessment?'), message: t('Your answers are saved and you can resume later, but the timer keeps running.'), confirmText: t('Leave') });
    });
    return () => app.setNavigationGuard(null);
  }, [save]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = useCallback(
    async (auto: boolean) => {
      if (!view || submitting) return;
      if (!auto) {
        const unanswered = view.questions.filter((q) => !isAnswered(latest.current.responses[q.id])).length;
        const ok = await app.confirm({
          title: t('Submit assessment?'),
          message: (unanswered ? t('{n} question(s) are not answered.', { n: unanswered }) + '\n' : '') + t('You cannot change your answers after submitting.'),
          confirmText: t('Submit Assessment')
        });
        if (!ok) return;
      }
      setSubmitting(true);
      const answered: Record<string, PlayerResponse> = {};
      Object.keys(latest.current.responses).forEach((k) => {
        if (isAnswered(latest.current.responses[k])) answered[k] = latest.current.responses[k];
      });
      const r = await app.run(() => api.exams.submit(view.attemptId, answered));
      setSubmitting(false);
      if (r) {
        app.setNavigationGuard(null);
        app.bump();
        props.onFinished(r);
      }
    },
    [view, submitting] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const remaining = view && view.deadlineAt ? Math.floor((new Date(view.deadlineAt).getTime() - (now + skew)) / 1000) : null;
  useEffect(() => {
    if (remaining !== null && remaining <= 0 && !submitting) submit(true);
  }, [remaining !== null && remaining <= 0]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!view) return <Spinner />;
  if (view.questions.length === 0)
    return (
      <Card>
        <Empty icon={ClipboardCheck} title={t('This assessment has no questions in the installed course version.')} action={<button className="btn primary" onClick={() => submit(false)} disabled={submitting}>{t('Submit Assessment')}</button>} />
      </Card>
    );
  const q = view.questions[index];
  const answeredCount = view.questions.filter((x) => isAnswered(responses[x.id])).length;
  const setResponse = (r: PlayerResponse) => {
    dirty.current = true;
    setResponses(Object.assign({}, responses, { [q.id]: r }));
  };
  const goTo = (i: number) => {
    dirty.current = true;
    setIndex(Math.max(0, Math.min(view.questions.length - 1, i)));
  };
  const isFlagged = flagged.indexOf(q.id) >= 0;
  return (
    <div data-testid="exam-runner">
      <div className="exam-header">
        <CourseIcon title={view.courseTitle} hue={courseHueOf(view.courseId)} size={64} />
        <div className="grow">
          <div className="small muted">
            {view.courseTitle}
            {view.chapterTitle ? ' · ' + view.chapterTitle : ''}
          </div>
          <div className="exam-title">{view.assessmentTitle}</div>
        </div>
        <div className="exam-stat">
          <span>{t('Questions')}</span>
          <strong>{view.questions.length}</strong>
        </div>
        <div className="exam-stat">
          <span>{t('Total Score')}</span>
          <strong>{view.totalScore}</strong>
        </div>
        <div className="exam-stat">
          <span>{t('Time Limit')}</span>
          <strong>{view.durationMinutes > 0 ? t('{n} min', { n: view.durationMinutes }) : '∞'}</strong>
        </div>
        <div className={'exam-stat timer' + (remaining !== null && remaining < 60 ? ' urgent' : '')}>
          <span>
            <Timer size={13} /> {t('Time Remaining')}
          </span>
          <strong data-testid="time-remaining">{remaining === null ? '--:--' : formatDuration(remaining)}</strong>
        </div>
        <button className="btn primary lg" onClick={() => submit(false)} disabled={submitting} data-testid="submit-exam">
          {submitting ? <Spinner /> : <Send size={16} />} {t('Submit Assessment')}
        </button>
      </div>
      <div className="split" style={{ gridTemplateColumns: 'minmax(0, 1fr) 300px' }}>
        <div className="card question-card">
          <div className="row mb">
            <div className="q-head">{t('Question {i} of {n}', { i: index + 1, n: view.questions.length })}</div>
            <Badge color="blue">{t('Score: {n} points', { n: q.weight })}</Badge>
            <Badge color="purple">{typeLabel(t, q.type)}</Badge>
            {q.categoryName && <Badge color="gray">{t(q.categoryName)}</Badge>}
            <div className="grow" />
            <button
              className={'tool-btn' + (isFlagged ? ' on flag' : '')}
              title={t('Flag for review')}
              onClick={() => {
                dirty.current = true;
                setFlagged(isFlagged ? flagged.filter((x) => x !== q.id) : flagged.concat([q.id]));
              }}
            >
              <Flag size={16} />
            </button>
          </div>
          <h3 className="mb">{q.title}</h3>
          <QuestionPlayer key={q.id} question={q} response={responses[q.id]} onResponse={setResponse} t={t} />
          <div className="row mt exam-nav">
            <button className="btn" disabled={index === 0} onClick={() => goTo(index - 1)}>
              <ChevronLeft size={16} /> {t('Previous')}
            </button>
            <div className="grow" />
            {index < view.questions.length - 1 ? (
              <button className="btn primary" onClick={() => goTo(index + 1)} data-testid="exam-next">
                {t('Next')} <ChevronRight size={16} />
              </button>
            ) : (
              <button className="btn primary" onClick={() => submit(false)} disabled={submitting}>
                <Send size={16} /> {t('Submit Assessment')}
              </button>
            )}
          </div>
        </div>
        <div className="col">
          <Card title={t('Question Navigator')}>
            <div className="navigator">
              {view.questions.map((x, i) => {
                const answered = isAnswered(responses[x.id]);
                const fl = flagged.indexOf(x.id) >= 0;
                return (
                  <button key={x.id} className={'nav-cell' + (i === index ? ' current' : '') + (answered ? ' answered' : '') + (fl ? ' flagged' : '')} onClick={() => goTo(i)}>
                    {i + 1}
                    {answered && <CheckCircle2 size={11} className="nav-check" />}
                  </button>
                );
              })}
            </div>
            <div className="legend-inline small mt">
              <span>
                <i className="lg answered" /> {t('Answered')}
              </span>
              <span>
                <i className="lg current" /> {t('Current')}
              </span>
              <span>
                <i className="lg flagged" /> {t('Flagged')}
              </span>
            </div>
          </Card>
          <Card title={t('Progress')}>
            <ProgressBar value={(100 * answeredCount) / view.questions.length} label height={10} />
            <div className="small muted mt-sm">{t('{a} of {n} answered', { a: answeredCount, n: view.questions.length })}</div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function ResultsList(props: { history: ExamResultView[]; onOpen: (r: ExamResultView) => void; t: Translate; table?: boolean }) {
  const t = props.t;
  if (props.history.length === 0)
    return (
      <Card>
        <Empty icon={Award} title={t('No results yet')} hint={t('Take an assessment to see your results here.')} />
      </Card>
    );
  if (props.table)
    return (
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('Date')}</th>
              <th>{t('Course')}</th>
              <th>{t('Assessment')}</th>
              <th>{t('Score')}</th>
              <th>{t('Percent')}</th>
              <th>{t('Time used')}</th>
              <th>{t('Result')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {props.history.map((h) => (
              <tr key={h.attemptId}>
                <td>{formatDateTime(h.submittedAt)}</td>
                <td>{h.courseTitle}</td>
                <td>{h.assessmentTitle}</td>
                <td>
                  {round1(h.score)} / {h.totalScore}
                </td>
                <td>{round1(h.percent)}%</td>
                <td>{formatDuration(h.durationSeconds)}</td>
                <td>{h.passed ? <Badge color="green">{t('Passed')}</Badge> : <Badge color="red">{t('Not passed')}</Badge>}</td>
                <td>
                  <button className="btn sm" onClick={() => props.onOpen(h)}>
                    {t('Details')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <div className="assessment-grid">
      {props.history.map((h) => (
        <div key={h.attemptId} className="assessment-card clickable" onClick={() => props.onOpen(h)}>
          <div className="row">
            <div className={'score-circle ' + (h.passed ? 'pass' : 'fail')}>{Math.round(h.percent)}%</div>
            <div className="grow">
              <div style={{ fontWeight: 700 }}>{h.assessmentTitle}</div>
              <div className="small muted">{h.courseTitle}</div>
              <div className="small muted">{formatDateTime(h.submittedAt)}</div>
            </div>
            {h.passed ? <Badge color="green">{t('Passed')}</Badge> : <Badge color="red">{t('Not passed')}</Badge>}
          </div>
          <div className="row small">
            <span className="grow">
              {t('Score')}: <strong>{round1(h.score)}</strong> / {h.totalScore}
            </span>
            <span>
              {h.correctCount}/{h.questionCount} {t('correct')}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function AssessmentsView() {
  const app = useApp();
  const t = app.t;
  const [tab, setTab] = useState<Tab>((app.params.tab as Tab) || 'take');
  const [attemptId, setAttemptId] = useState<string | null>(app.params.attemptId || null);
  const [result, setResult] = useState<ExamResultView | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [history, reloadHistory] = useLoad<ExamResultView[]>(() => api.exams.history(), [app.version], []);

  const start = async (a: AssessmentSummary) => {
    if (!a.inProgressAttemptId) {
      const ok = await app.confirm({
        title: t('Start assessment'),
        message:
          a.assessment.title +
          '\n\n' +
          t('{n} questions', { n: a.questionCount }) +
          ' · ' +
          (a.assessment.durationMinutes > 0 ? t('{n} min', { n: a.assessment.durationMinutes }) : t('No time limit')) +
          '\n' +
          (a.assessment.durationMinutes > 0 ? t('The timer starts now and keeps running even if you leave. When the time is up, the assessment is submitted automatically.') : ''),
        confirmText: t('Start')
      });
      if (!ok) return;
    }
    const v = await app.run(() => api.exams.start(a.courseId, a.assessment.id));
    if (v) {
      setResult(null);
      setReviewId(null);
      setAttemptId(v.attemptId);
    }
  };

  const finished = (r: ExamResultView) => {
    setAttemptId(null);
    setResult(r);
    reloadHistory();
  };

  let body: React.ReactNode;
  if (reviewId) body = <ReviewList attemptId={reviewId} t={t} onBack={() => setReviewId(null)} />;
  else if (attemptId) body = <ExamRunner key={attemptId} attemptId={attemptId} onFinished={finished} />;
  else if (result) body = <ResultSummary r={result} t={t} onReview={() => setReviewId(result.attemptId)} onBack={() => setResult(null)} />;
  else if (tab === 'take') body = <AssessmentList onStart={start} />;
  else body = <ResultsList history={history} t={t} table={tab === 'history'} onOpen={(r) => setResult(r)} />;

  return (
    <div className="page" data-testid="assessments">
      <PageHeader icon={ClipboardCheck} title={t('Assessments')} subtitle={t('Take examinations and review your results')} />
      {!attemptId && (
        <Tabs
          tabs={[
            { id: 'take', label: t('Take Assessment'), icon: PlayCircle },
            { id: 'results', label: t('My Results'), icon: Award },
            { id: 'history', label: t('Assessment History'), icon: History }
          ]}
          value={tab}
          onChange={(x) => {
            setTab(x);
            setResult(null);
            setReviewId(null);
          }}
        />
      )}
      {body}
    </div>
  );
}
