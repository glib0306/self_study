/** Student dashboard (SRS 9: student dashboard, learning score). */
import React from 'react';
import { Activity, Award, BookOpen, BookOpenCheck, ClipboardCheck, Clock, FileCheck2, KeyRound, LogIn, PlayCircle, Sparkles, Star, TrendingUp, Upload } from 'lucide-react';
import { HomeData } from '../../shared/browser';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { relativeTime, round1 } from '../lib/format';
import { DonutChart } from '../components/charts';
import { Card, CourseIcon, Empty, ProgressBar, StatCard } from '../components/ui';

export function WelcomeIllustration() {
  return (
    <svg className="welcome-art" viewBox="0 0 360 150" aria-hidden="true">
      <defs>
        <linearGradient id="hill1" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#86efac" />
          <stop offset="1" stopColor="#22c55e" />
        </linearGradient>
        <linearGradient id="hill2" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#4ade80" />
          <stop offset="1" stopColor="#15803d" />
        </linearGradient>
        <linearGradient id="screen" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="#bfdbfe" />
          <stop offset="1" stopColor="#60a5fa" />
        </linearGradient>
      </defs>
      <circle cx="300" cy="34" r="18" fill="#fde68a" />
      <path d="M0 120 Q 70 70 150 105 T 360 95 L360 150 L0 150 Z" fill="url(#hill1)" opacity="0.9" />
      <path d="M0 140 Q 110 95 220 128 T 360 122 L360 150 L0 150 Z" fill="url(#hill2)" />
      <g transform="translate(36 30)">
        <path d="M30 4 L56 16 L30 28 L4 16 Z" fill="#1e293b" />
        <rect x="18" y="20" width="24" height="12" rx="3" fill="#334155" />
        <line x1="56" y1="16" x2="56" y2="34" stroke="#f59e0b" strokeWidth="2.5" />
        <circle cx="56" cy="36" r="3" fill="#f59e0b" />
      </g>
      <g transform="translate(150 40)">
        <rect x="0" y="0" width="120" height="76" rx="7" fill="#1e293b" />
        <rect x="6" y="6" width="108" height="64" rx="3" fill="url(#screen)" />
        <rect x="16" y="16" width="52" height="6" rx="3" fill="#fff" opacity="0.9" />
        <rect x="16" y="28" width="80" height="5" rx="2.5" fill="#fff" opacity="0.6" />
        <rect x="16" y="38" width="70" height="5" rx="2.5" fill="#fff" opacity="0.6" />
        <rect x="16" y="50" width="34" height="10" rx="5" fill="#2563eb" />
        <path d="M-12 78 L132 78 L124 88 L-4 88 Z" fill="#cbd5e1" />
      </g>
      <g fill="#fff" opacity="0.9">
        <circle cx="120" cy="28" r="2" />
        <circle cx="132" cy="16" r="1.5" />
        <circle cx="290" cy="80" r="1.8" />
      </g>
    </svg>
  );
}

const ACTIVITY_ICONS: Record<string, typeof Activity> = {
  section: BookOpenCheck,
  exam: FileCheck2,
  practice: Sparkles,
  license: KeyRound,
  import: Upload,
  login: LogIn
};

export function HomeView() {
  const app = useApp();
  const t = app.t;
  const [data, , loading] = useLoad<HomeData | null>(() => api.home.data(), [app.version], null);
  if (!data) return <div className="page">{loading && <div className="spinner" />}</div>;
  const c = data.continueCourse;
  return (
    <div className="page" data-testid="home">
      <div className="hero">
        <div className="hero-text">
          <h1>{t('Welcome to Learning Explorer')}</h1>
          <div className="hero-sub">{t('Your Offline Learning Platform')}</div>
          <div className="hero-user">
            {t('Hello, {name}!', { name: data.student.displayName })}{' '}
            <span className="score-pill">
              <Star size={14} /> {t('Learning score')}: <strong data-testid="home-score">{data.stats.currentScore}</strong>
            </span>
          </div>
        </div>
        <WelcomeIllustration />
      </div>

      <div className="grid cols-4 mb">
        <StatCard icon={BookOpen} label={t('My Courses')} value={data.stats.courses} color="blue" />
        <StatCard icon={Clock} label={t('In Progress')} value={data.stats.inProgress} color="amber" />
        <StatCard icon={ClipboardCheck} label={t('Assessments')} value={data.stats.assessments} color="purple" />
        <StatCard icon={Award} label={t('Average Score')} value={data.stats.averagePercent == null ? '-' : round1(data.stats.averagePercent) + '%'} color="green" />
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)' }}>
        <Card title={t('Continue Learning')} icon={PlayCircle}>
          {c ? (
            <div className="continue-card">
              <CourseIcon title={c.title} hue={c.hue} size={64} />
              <div className="grow">
                <div className="continue-title">{c.title}</div>
                <div className="muted">{c.lastChapterTitle ? c.lastChapterTitle + (c.lastSectionTitle ? ' › ' + c.lastSectionTitle : '') : t('Not started yet')}</div>
                <div className="mt">
                  <ProgressBar value={c.progressPercent} label />
                </div>
              </div>
              {c.authorized ? (
                <button className="btn primary lg" onClick={() => app.navigate('learning', { courseId: c.courseId, sectionId: c.lastSectionId })} data-testid="continue">
                  <PlayCircle size={18} /> {t('Continue')}
                </button>
              ) : (
                <button className="btn primary lg" onClick={() => app.navigate('license', { courseId: c.courseId, tab: 'activate' })} title={t('This course needs a valid license on this device.')} data-testid="continue">
                  <KeyRound size={18} /> {t('Activate license')}
                </button>
              )}
            </div>
          ) : (
            <Empty title={t('No course yet')} hint={t('Import a .pau course package to start learning.')} action={<button className="btn primary" onClick={() => app.navigate('courses')}>{t('Go to My Courses')}</button>} />
          )}
        </Card>
        <Card title={t('Learning Progress')} icon={TrendingUp}>
          <div className="row" style={{ gap: 20 }}>
            <DonutChart
              size={150}
              data={[
                { label: t('Completed'), value: data.progress.overallPercent, color: '#2563eb' },
                { label: t('Remaining'), value: 100 - data.progress.overallPercent, color: 'var(--slate-200)' }
              ]}
              centerValue={data.progress.overallPercent + '%'}
              centerLabel={t('Overall')}
            />
            <div className="col grow">
              <div className="kv-line">
                <span>{t('Courses completed')}</span>
                <strong>
                  {data.progress.coursesCompleted} / {data.progress.coursesTotal}
                </strong>
              </div>
              <div className="kv-line">
                <span>{t('Chapters completed')}</span>
                <strong>
                  {data.progress.chaptersCompleted} / {data.progress.chaptersTotal}
                </strong>
              </div>
              <div className="kv-line">
                <span>{t('Assessments taken')}</span>
                <strong>{data.progress.assessmentsTaken}</strong>
              </div>
            </div>
          </div>
        </Card>
        <Card
          title={t('My Courses')}
          icon={BookOpen}
          actions={
            <button className="btn sm ghost" onClick={() => app.navigate('courses')}>
              {t('View All')}
            </button>
          }
        >
          {data.courses.length === 0 ? (
            <Empty title={t('No courses imported')} />
          ) : (
            <div className="course-icons">
              {data.courses.slice(0, 6).map((x) => (
                <button key={x.courseId} className="course-icon-tile" onClick={() => app.navigate('courses', { courseId: x.courseId })}>
                  <CourseIcon title={x.title} hue={x.hue} size={52} />
                  <span className="ellipsis">{x.title}</span>
                  <span className="small muted">{x.progressPercent}%</span>
                </button>
              ))}
            </div>
          )}
        </Card>
        <Card title={t('Recent Activities')} icon={Activity}>
          {data.activities.length === 0 ? (
            <Empty title={t('No activity yet')} />
          ) : (
            <div className="activity-list">
              {data.activities.map((a, i) => {
                const Icon = ACTIVITY_ICONS[a.kind] || Activity;
                return (
                  <div key={i} className="activity-row">
                    <span className={'activity-icon ' + a.kind}>
                      <Icon size={16} />
                    </span>
                    <div className="grow">
                      <div className="ellipsis" style={{ fontWeight: 600 }}>
                        {t(a.title.split(': ')[0])}
                        {a.title.indexOf(': ') > 0 ? ': ' + a.title.split(': ').slice(1).join(': ') : ''}
                      </div>
                      <div className="small muted ellipsis">{t(a.detail)}</div>
                    </div>
                    <span className="small muted">{relativeTime(a.at, { today: t('Today'), yesterday: t('Yesterday') })}</span>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
