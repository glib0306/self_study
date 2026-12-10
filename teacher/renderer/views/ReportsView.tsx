import React, { useState } from 'react';
import { Award, BarChart3, BookOpen, FileDown, FileSpreadsheet, LineChart as LineIcon, PieChart, Printer, ShieldAlert, Target, Trash2, TrendingUp, Trophy, Upload, Users } from 'lucide-react';
import { Option, ReportData } from '../../shared/domain';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatDate } from '../lib/format';
import { BarChart, DonutChart, Legend, LineChart, PALETTE } from '../components/charts';
import { Badge, Card, Empty, PageHeader, StatCard } from '../components/ui';

type Tab = 'overview' | 'students' | 'exams' | 'questions' | 'usage';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'students', label: 'Student Performance' },
  { id: 'exams', label: 'Exam Analysis' },
  { id: 'questions', label: 'Question Analysis' },
  { id: 'usage', label: 'Course Usage' }
];

function pctBadge(v: number) {
  return <Badge color={v >= 80 ? 'green' : v >= 50 ? 'amber' : 'red'}>{Math.round(v)}%</Badge>;
}

export function ReportsView() {
  const app = useApp();
  const [tab, setTab] = useState<Tab>('overview');
  const [courseId, setCourseId] = useState('');
  const [assessmentId, setAssessmentId] = useState('');
  const [periodDays, setPeriodDays] = useState(30);
  const [tick, setTick] = useState(0);
  const [courses] = useLoad(() => api.reports.courses(), [tick], [] as Option[]);
  const [assessments] = useLoad(() => api.reports.assessments(courseId || null), [courseId, tick], [] as Option[]);
  const [stored] = useLoad(() => api.reports.count(), [tick], 0);
  const [cracked] = useLoad(() => api.reports.crackedDevices(), [tick], [] as Awaited<ReturnType<typeof api.reports.crackedDevices>>);
  const filter = { courseId: courseId || null, assessmentId: assessmentId || null, periodDays };
  const [data] = useLoad(() => api.reports.generate(filter), [JSON.stringify(filter), tick], null as ReportData | null);

  const importResults = async () => {
    const n = await app.run(() => api.reports.importResults());
    if (n != null) {
      app.notify(n + ' examination result(s) imported', 'success');
      setTick((t) => t + 1);
      const c = await api.reports.crackedDevices().catch(() => []);
      if (c.length) app.notify(c.length + ' device(s) reported a cracked Learning Explorer', 'error');
    }
  };

  const clearResults = async () => {
    const ok = await app.confirm({ title: 'Delete all results', message: 'Delete all ' + stored + ' imported examination results from this computer? The students keep their own copies; you can import their files again.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    const n = await app.run(() => api.reports.clearResults());
    if (n != null) {
      app.notify(n + ' result(s) deleted', 'success');
      setCourseId('');
      setAssessmentId('');
      setTick((t) => t + 1);
    }
  };

  const trendOf = (t: { delta: number | null }) => (t.delta == null ? null : Math.round(t.delta * 10) / 10);

  return (
    <div className="page">
      <PageHeader
        icon={LineIcon}
        title="Reports"
        subtitle={`${stored} examination result(s) imported from the students' Learning Explorers`}
        actions={
          <>
            <button className="btn" onClick={importResults} data-testid="import-results">
              <Upload size={17} /> Import Results
            </button>
            <button className="btn" onClick={clearResults} disabled={stored === 0}>
              <Trash2 size={17} /> Clear
            </button>
            <button className="btn" onClick={() => app.run(() => api.reports.exportPdf()).then((f) => f && app.notify('PDF saved to ' + f, 'success'))}>
              <FileDown size={17} /> PDF
            </button>
            <button className="btn" onClick={() => app.run(() => api.reports.exportExcel(filter)).then((f) => f && app.notify('Excel saved to ' + f, 'success'))}>
              <FileSpreadsheet size={17} /> Excel
            </button>
            <button className="btn primary" onClick={() => app.run(() => api.reports.print())}>
              <Printer size={17} /> Print
            </button>
          </>
        }
      />
      {cracked.length > 0 && (
        <div className="alert error mb" data-testid="cracked-devices">
          <ShieldAlert size={20} />
          <div className="grow">
            <b>Cracked Learning Explorer reported</b>
            <div className="small">These devices opened courses without a real license. Their study history was reset and learning is locked until you give them an unlock code from the QR License Number Generator (Score Codes page).</div>
            {cracked.map((d) => (
              <div key={d.machineId} className="row mt-sm" style={{ alignItems: 'flex-start', gap: 10 }}>
                <div className="grow small">
                  <b className="mono">{d.machineId}</b> · {d.detectedAt ? formatDate(d.detectedAt) : ''} · {d.students.length ? 'Students: ' + d.students.join(', ') : ''}
                  {d.reasons.map((r, i) => (
                    <div key={i}>• {r}</div>
                  ))}
                </div>
                <button className="btn sm" onClick={() => app.run(() => api.reports.dismissCrackedDevice(d.machineId)).then(() => setTick((t) => t + 1))}>
                  Dismiss
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="card mb no-print" style={{ padding: '10px 14px' }}>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <div className="tabs" style={{ marginBottom: 0, flexWrap: 'nowrap', gap: 2 }}>
            {TABS.map((t) => (
              <button key={t.id} className={'tab' + (tab === t.id ? ' active' : '')} style={{ padding: '8px 11px', fontSize: 13.5, whiteSpace: 'nowrap' }} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          <span className="grow" />
          <select className="select" style={{ width: 180 }} value={courseId} onChange={(e) => { setCourseId(e.target.value); setAssessmentId(''); }}>
            <option value="">All courses</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <select className="select" style={{ width: 160 }} value={assessmentId} onChange={(e) => setAssessmentId(e.target.value)} disabled={!courseId}>
            <option value="">All assessments</option>
            {assessments.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
          <select className="select" style={{ width: 130 }} value={periodDays} onChange={(e) => setPeriodDays(Number(e.target.value))}>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
            <option value={365}>Last year</option>
            <option value={0}>All time</option>
          </select>
        </div>
      </div>

      {!data ? null : !data.hasData ? (
        <Card>
          <Empty
            icon={BarChart3}
            title="No examination results for this selection"
            hint="Students export their results in the Learning Explorer (Windows: Results > Export for teacher; Android: Results > Share result file). Import those .result files here."
            action={
              <button className="btn primary" onClick={importResults}>
                <Upload size={16} /> Import Results
              </button>
            }
          />
        </Card>
      ) : (
        <>
          <div className="grid cols-4 mb">
            <StatCard icon={Users} label="Students" value={data.students.value} color="blue" trend={trendOf(data.students)} />
            <StatCard icon={BookOpen} label="Exams Taken" value={data.examsTaken.value} color="green" trend={trendOf(data.examsTaken)} />
            <StatCard icon={Target} label="Average Score" value={Math.round(data.averageScore.value) + '%'} color="amber" trend={trendOf(data.averageScore)} trendSuffix=" pt" />
            <StatCard icon={Award} label="Pass Rate" value={Math.round(data.passRate.value) + '%'} color="purple" trend={trendOf(data.passRate)} trendSuffix=" pt" />
          </div>

          {tab === 'overview' && (
            <>
              <div className="split mb" style={{ gridTemplateColumns: '1.3fr 1fr' }}>
                <Card title="Score Distribution" icon={BarChart3}>
                  <BarChart data={data.distribution.map((d) => ({ label: d.label, value: d.count }))} height={220} colors={['#ef4444', '#f97316', '#f59e0b', '#3b82f6', '#22c55e', '#14b8a6']} xLabel="Score range (%)" />
                  <div className="row small mt muted">
                    <span>
                      Highest <b style={{ color: 'var(--green-600)' }}>{Math.round(data.highest)}%</b>
                    </span>
                    <span>
                      Lowest <b style={{ color: 'var(--red-600)' }}>{Math.round(data.lowest)}%</b>
                    </span>
                  </div>
                </Card>
                <Card title="Performance by Category" icon={PieChart}>
                  {data.categories.length === 0 ? (
                    <div className="muted small">No category data.</div>
                  ) : (
                    <div className="row" style={{ gap: 20 }}>
                      <DonutChart data={data.categories.map((c, i) => ({ label: c.name, value: c.share, color: PALETTE[i % PALETTE.length] }))} size={160} centerValue={Math.round(data.averageScore.value) + '%'} centerLabel="average" />
                      <Legend data={data.categories.map((c, i) => ({ label: c.name, value: Math.round(c.average) + '%', color: PALETTE[i % PALETTE.length] }))} />
                    </div>
                  )}
                </Card>
              </div>
              <div className="split" style={{ gridTemplateColumns: '1.3fr 1fr' }}>
                <Card title="Learning Activity" icon={TrendingUp}>
                  <LineChart data={data.usage.map((u) => ({ label: u.date.slice(5), value: u.count }))} height={200} />
                </Card>
                <Card title="Strengths & Weaknesses" icon={Trophy}>
                  <div className="section-label" style={{ marginTop: 0 }}>
                    Strong areas
                  </div>
                  {data.strongAreas.length ? data.strongAreas.map((s) => <span key={s} className="badge green" style={{ margin: '0 6px 6px 0' }}>{s}</span>) : <div className="muted small">None yet</div>}
                  <div className="section-label">Areas needing attention</div>
                  {data.weakAreas.length ? data.weakAreas.map((s) => <span key={s} className="badge red" style={{ margin: '0 6px 6px 0' }}>{s}</span>) : <div className="muted small">None</div>}
                  <div className="section-label">Top courses</div>
                  {data.topCourses.slice(0, 5).map((c) => (
                    <div key={c.title} className="row small" style={{ padding: '3px 0' }}>
                      <span className="grow ellipsis">{c.title}</span>
                      <span className="muted">{c.exams} exams</span>
                      {pctBadge(c.average)}
                    </div>
                  ))}
                </Card>
              </div>
            </>
          )}

          {tab === 'students' && (
            <Card title="Student Performance" icon={Users}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>ID</th>
                    <th className="right">Exams</th>
                    <th className="right">Average</th>
                    <th className="right">Best</th>
                    <th className="right">Pass rate</th>
                    <th>Last exam</th>
                  </tr>
                </thead>
                <tbody>
                  {data.studentRows.map((s) => (
                    <tr key={s.studentId}>
                      <td style={{ fontWeight: 600 }}>{s.name}</td>
                      <td className="mono small">{s.studentId}</td>
                      <td className="right">{s.exams}</td>
                      <td className="right">{pctBadge(s.average)}</td>
                      <td className="right">{Math.round(s.best)}%</td>
                      <td className="right">{Math.round(s.passRate)}%</td>
                      <td className="small muted">{formatDate(s.last)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          {tab === 'exams' && (
            <Card title="Exam Analysis" icon={BarChart3}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Assessment</th>
                    <th className="right">Attempts</th>
                    <th className="right">Average</th>
                    <th className="right">Pass rate</th>
                    <th>Hardest question</th>
                  </tr>
                </thead>
                <tbody>
                  {data.examAnalysis.map((e) => (
                    <tr key={e.assessmentTitle}>
                      <td style={{ fontWeight: 600 }}>{e.assessmentTitle}</td>
                      <td className="right">{e.attempts}</td>
                      <td className="right">{pctBadge(e.average)}</td>
                      <td className="right">{Math.round(e.passRate)}%</td>
                      <td className="small">{e.hardestQuestion || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          {tab === 'questions' && (
            <Card title="Question Analysis" icon={Target}>
              {data.questionAnalysis.length === 0 ? (
                <div className="muted small">The imported results contain no per-question data.</div>
              ) : (
                <>
                {data.questionAnalysis.some((q) => q.title === q.questionId) && (
                  <div className="muted small" style={{ marginBottom: 8 }}>
                    Some results were exported by an older Learning Explorer and do not name their questions. Ask the student to export the results again and import the new .result file: the question text and correct answers are then filled in.
                  </div>
                )}
                <table className="table">
                  <thead>
                    <tr>
                      <th>Question</th>
                      <th>Correct answer</th>
                      <th className="right">Correct / attempts</th>
                      <th style={{ width: '28%' }}>Correct rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.questionAnalysis.map((q) => (
                      <tr key={q.questionId} data-testid="question-row">
                        <td>
                          <div>{q.title === q.questionId ? 'Question ' + q.questionId.slice(0, 8) : q.title}</div>
                          {q.assessment && <div className="muted small">{q.assessment}</div>}
                        </td>
                        <td className="small" style={{ color: '#15803d' }}>
                          {q.answer || <span className="muted">{q.title === q.questionId ? 'Not in this result file' : '—'}</span>}
                        </td>
                        <td className="right">
                          {q.correct} / {q.attempts}
                        </td>
                        <td>
                          <div className="row">
                            <div className="progress grow">
                              <div style={{ width: q.correctRate + '%', background: q.correctRate >= 80 ? '#22c55e' : q.correctRate >= 50 ? '#f59e0b' : '#ef4444' }} />
                            </div>
                            <span className="small" style={{ width: 40 }}>
                              {Math.round(q.correctRate)}%
                            </span>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </>
              )}
            </Card>
          )}

          {tab === 'usage' && (
            <div className="split" style={{ gridTemplateColumns: '1.4fr 1fr' }}>
              <Card title="Exams per Day" icon={TrendingUp}>
                <BarChart data={data.usage.map((u) => ({ label: u.date.slice(5), value: u.count }))} height={240} />
              </Card>
              <Card title="Courses" icon={BookOpen}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Course</th>
                      <th className="right">Exams</th>
                      <th className="right">Average</th>
                      <th className="right">Pass</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topCourses.map((c) => (
                      <tr key={c.title}>
                        <td>{c.title}</td>
                        <td className="right">{c.exams}</td>
                        <td className="right">{pctBadge(c.average)}</td>
                        <td className="right">{Math.round(c.passRate)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
