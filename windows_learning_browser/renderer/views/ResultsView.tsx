/**
 * Results & reports (SRS 4.5, 6.3, 9): learning score, ability analysis,
 * score trend, course performance, summary report and exports.
 */
import React, { useState } from 'react';
import { Award, BarChart3, BookOpenCheck, CheckCircle2, ClipboardList, FileDown, FileJson, FileSpreadsheet, Lightbulb, Printer, Radar, Star, Target, TrendingUp } from 'lucide-react';
import { ResultsOverview } from '../../shared/browser';
import { api } from '../lib/api';
import { Translate, useApp, useLoad } from '../lib/app';
import { formatDateTime, round1 } from '../lib/format';
import { LineChart, RadarChart } from '../components/charts';
import { Badge, Card, CourseIcon, Empty, PageHeader, ProgressBar, Spinner, Tabs } from '../components/ui';

type Tab = 'overview' | 'report' | 'ability' | 'courses' | 'history';

function SummaryReport(props: { o: ResultsOverview; t: Translate }) {
  const o = props.o;
  const t = props.t;
  return (
    <ul className="summary-list">
      <li>
        <TrendingUp size={16} />
        <span>
          {o.scoreChange >= 0
            ? t('Your learning score increased by {n} points, from {a} to {b}.', { n: o.scoreChange, a: o.initialScore, b: o.currentScore })
            : t('Your learning score decreased by {n} points, from {a} to {b}.', { n: -o.scoreChange, a: o.initialScore, b: o.currentScore })}
        </span>
      </li>
      {o.summary.strongest && (
        <li>
          <Star size={16} />
          <span>{t('Your strongest area is {x}.', { x: t(o.summary.strongest) })}</span>
        </li>
      )}
      {o.summary.weakest && o.summary.weakest !== o.summary.strongest && (
        <li>
          <Target size={16} />
          <span>{t('Your weakest area is {x}.', { x: t(o.summary.weakest) })}</span>
        </li>
      )}
      <li>
        <Lightbulb size={16} />
        <span>{t(o.summary.recommendation)}</span>
      </li>
    </ul>
  );
}

function CourseTable(props: { o: ResultsOverview; t: Translate }) {
  const t = props.t;
  if (props.o.coursePerformance.length === 0) return <Empty title={t('No courses yet')} />;
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('Course')}</th>
          <th style={{ width: '35%' }}>{t('Progress')}</th>
          <th>{t('Assessments')}</th>
          <th>{t('Average score')}</th>
        </tr>
      </thead>
      <tbody>
        {props.o.coursePerformance.map((c) => (
          <tr key={c.courseId}>
            <td>
              <div className="row">
                <CourseIcon title={c.title} hue={c.hue} size={30} />
                <span className="ellipsis">{c.title}</span>
              </div>
            </td>
            <td>
              <ProgressBar value={c.progressPercent} label />
            </td>
            <td>{c.assessments}</td>
            <td>{c.averagePercent == null ? '-' : round1(c.averagePercent) + '%'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ResultsView() {
  const app = useApp();
  const t = app.t;
  const [tab, setTab] = useState<Tab>('overview');
  const [o] = useLoad<ResultsOverview | null>(() => api.results.overview(), [app.version], null);

  const exportAction = (fn: () => Promise<string | null>, label: string) => app.run(fn).then((p) => p && app.notify(t(label) + ': ' + p, 'success'));

  return (
    <div className="page" data-testid="results">
      <PageHeader
        icon={BarChart3}
        title={t('Results & Reports')}
        subtitle={t('Learning score, abilities and progress')}
        actions={
          <>
            <button className="btn" onClick={() => exportAction(() => api.results.exportPdf(), 'PDF saved')}>
              <FileDown size={16} /> {t('Export PDF')}
            </button>
            <button className="btn" onClick={() => exportAction(() => api.results.exportExcel(), 'Excel report saved')}>
              <FileSpreadsheet size={16} /> {t('Export Excel')}
            </button>
            <button className="btn" onClick={() => app.run(() => api.results.print())}>
              <Printer size={16} /> {t('Print')}
            </button>
            <button className="btn primary" onClick={() => exportAction(() => api.results.exportJson(), 'Result file saved')} title={t('Result file for the teacher (Problem Editor > Reports > Import results)')}>
              <FileJson size={16} /> {t('Export for teacher')}
            </button>
          </>
        }
      />
      <Tabs
        tabs={[
          { id: 'overview', label: t('My Results'), icon: Award },
          { id: 'report', label: t('Learning Report'), icon: ClipboardList },
          { id: 'ability', label: t('Ability Analysis'), icon: Radar },
          { id: 'courses', label: t('Course Statistics'), icon: BookOpenCheck },
          { id: 'history', label: t('History'), icon: TrendingUp }
        ]}
        value={tab}
        onChange={setTab}
      />
      {!o ? (
        <Spinner />
      ) : tab === 'overview' ? (
        <>
          <div className="grid mb" style={{ gridTemplateColumns: '1.4fr 1fr 1fr 1fr 1fr' }}>
            <div className="stat score-stat">
              <div className="stat-icon">
                <Star size={28} />
              </div>
              <div>
                <div className="stat-label">{t('Overall Score')}</div>
                <div className="stat-value" data-testid="overall-score">
                  {o.currentScore.toLocaleString()} <span className="of">/ {o.maxScore.toLocaleString()}</span>
                </div>
                <div className="small">
                  <span className={o.scoreChange >= 0 ? 'up' : 'down'}>{(o.scoreChange >= 0 ? '+' : '') + o.scoreChange}</span> · {t('Initial Score: {n} points', { n: o.initialScore })}
                </div>
              </div>
            </div>
            <div className="stat green">
              <div className="stat-icon">
                <CheckCircle2 size={26} />
              </div>
              <div>
                <div className="stat-label">{t('Pass Rate')}</div>
                <div className="stat-value">{o.passRate == null ? '-' : round1(o.passRate) + '%'}</div>
              </div>
            </div>
            <div className="stat purple">
              <div className="stat-icon">
                <ClipboardList size={26} />
              </div>
              <div>
                <div className="stat-label">{t('Assessments')}</div>
                <div className="stat-value">{o.assessmentsTaken}</div>
              </div>
            </div>
            <div className="stat blue">
              <div className="stat-icon">
                <BookOpenCheck size={26} />
              </div>
              <div>
                <div className="stat-label">{t('Completed')}</div>
                <div className="stat-value">{o.coursesCompleted}</div>
              </div>
            </div>
            <div className="stat amber">
              <div className="stat-icon">
                <TrendingUp size={26} />
              </div>
              <div>
                <div className="stat-label">{t('In Progress')}</div>
                <div className="stat-value">{o.coursesInProgress}</div>
              </div>
            </div>
          </div>
          <div className="grid cols-3 mb">
            <Card title={t('Ability Assessment')} icon={Radar}>
              {o.ability.length === 0 ? <Empty title={t('No assessment results yet')} /> : <RadarChart data={o.ability.map((a) => ({ label: t(a.name), value: a.percent }))} size={260} />}
            </Card>
            <Card title={t('Score Trend')} icon={TrendingUp}>
              <LineChart data={o.trend} min={o.initialScore - 50 > 0 ? Math.min(o.initialScore - 50, ...o.trend.map((x) => x.value)) : 0} height={230} showValues />
            </Card>
            <Card title={t('Recent Results')} icon={Award}>
              {o.recentResults.length === 0 ? (
                <Empty title={t('No results yet')} />
              ) : (
                <div className="col">
                  {o.recentResults.map((r) => (
                    <div key={r.attemptId} className="recent-row">
                      <div className={'score-circle sm ' + (r.passed ? 'pass' : 'fail')}>{Math.round(r.percent)}</div>
                      <div className="grow">
                        <div className="ellipsis" style={{ fontWeight: 600 }}>
                          {r.assessmentTitle}
                        </div>
                        <div className="small muted ellipsis">{r.courseTitle}</div>
                      </div>
                      <div className="right small">
                        <strong>
                          {round1(r.score)}/{r.totalScore}
                        </strong>
                        <div className="muted">{formatDateTime(r.submittedAt).slice(5, 10)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1fr)' }}>
            <Card title={t('Course Performance')} icon={BookOpenCheck}>
              <CourseTable o={o} t={t} />
            </Card>
            <Card title={t('Summary Report')} icon={Lightbulb}>
              <SummaryReport o={o} t={t} />
            </Card>
          </div>
        </>
      ) : tab === 'report' ? (
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) 380px' }}>
          <Card title={t('Learning score history')} icon={ClipboardList}>
            {o.scoreEvents.length === 0 ? (
              <Empty title={t('No score changes yet')} />
            ) : (
              <table className="table" data-testid="score-events">
                <thead>
                  <tr>
                    <th>{t('Date')}</th>
                    <th>{t('Reason')}</th>
                    <th className="right">{t('Change')}</th>
                    <th className="right">{t('Score')}</th>
                  </tr>
                </thead>
                <tbody>
                  {o.scoreEvents.map((e) => (
                    <tr key={e.id}>
                      <td>{formatDateTime(e.at)}</td>
                      <td>{e.kind === 'initial' ? t('Initial learning score') : e.description}</td>
                      <td className="right" style={{ color: e.delta > 0 ? 'var(--green-600)' : e.delta < 0 ? 'var(--red-600)' : undefined, fontWeight: 700 }}>
                        {e.kind === 'initial' ? '' : (e.delta > 0 ? '+' : '') + e.delta}
                      </td>
                      <td className="right">
                        <strong>{e.balance}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <div className="col">
            <Card title={t('Summary Report')} icon={Lightbulb}>
              <SummaryReport o={o} t={t} />
            </Card>
            <Card title={t('Score Trend')} icon={TrendingUp}>
              <LineChart data={o.trend} min={Math.min(o.initialScore - 50, ...o.trend.map((x) => x.value))} height={200} />
            </Card>
          </div>
        </div>
      ) : tab === 'ability' ? (
        <div className="grid cols-2">
          <Card title={t('Ability Assessment')} icon={Radar}>
            {o.ability.length === 0 ? <Empty title={t('No assessment results yet')} /> : <RadarChart data={o.ability.map((a) => ({ label: t(a.name), value: a.percent }))} size={340} />}
          </Card>
          <Card title={t('Ability categories')} icon={Target}>
            {o.ability.length === 0 ? (
              <Empty title={t('No assessment results yet')} />
            ) : (
              o.ability
                .slice()
                .sort((a, b) => b.percent - a.percent)
                .map((a) => (
                  <div key={a.name} className="mb">
                    <div className="row">
                      <strong className="grow">{t(a.name)}</strong>
                      {a.percent >= 80 ? <Badge color="green">{t('Strong')}</Badge> : a.percent < 50 ? <Badge color="red">{t('Needs work')}</Badge> : <Badge color="blue">{t('Average')}</Badge>}
                    </div>
                    <ProgressBar value={a.percent} label color={a.percent >= 80 ? '#16a34a' : a.percent < 50 ? '#dc2626' : '#2563eb'} />
                  </div>
                ))
            )}
          </Card>
        </div>
      ) : tab === 'courses' ? (
        <Card title={t('Course Statistics')} icon={BookOpenCheck}>
          <CourseTable o={o} t={t} />
        </Card>
      ) : (
        <HistoryTable t={t} />
      )}
    </div>
  );
}

function HistoryTable(props: { t: Translate }) {
  const t = props.t;
  const app = useApp();
  const [history] = useLoad(() => api.exams.history(), [app.version], []);
  if (history.length === 0)
    return (
      <Card>
        <Empty title={t('No results yet')} />
      </Card>
    );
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
            <th>{t('Result')}</th>
            <th className="right">{t('Learning score change')}</th>
          </tr>
        </thead>
        <tbody>
          {history.map((h) => (
            <tr key={h.attemptId}>
              <td>{formatDateTime(h.submittedAt)}</td>
              <td>{h.courseTitle}</td>
              <td>{h.assessmentTitle}</td>
              <td>
                {round1(h.score)} / {h.totalScore}
              </td>
              <td>{round1(h.percent)}%</td>
              <td>{h.passed ? <Badge color="green">{t('Passed')}</Badge> : <Badge color="red">{t('Not passed')}</Badge>}</td>
              <td className="right">{(h.scoreDelta > 0 ? '+' : '') + h.scoreDelta}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
