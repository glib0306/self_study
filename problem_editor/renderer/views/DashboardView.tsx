import React from 'react';
import { BarChart3, BookOpen, ClipboardList, FilePlus2, FileText, Home, Layers, ListChecks, Package, PieChart, QrCode, Sparkles, X , LucideIcon } from 'lucide-react';
import { COURSE_STATUS_LABELS, Course, CourseStatus, PackageRecord, QUESTION_TYPES } from '../../shared/domain';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatBytes, formatDateTime, relativeTime } from '../lib/format';
import { BarChart, DonutChart, Legend, PALETTE } from '../components/charts';
import { Badge, Card, Empty, PageHeader, StatCard } from '../components/ui';

const STATUS_COLORS: Record<CourseStatus, string> = { draft: '#94a3b8', in_progress: '#f59e0b', ready: '#3b82f6', published: '#22c55e' };
const STATUS_BADGE: Record<CourseStatus, 'gray' | 'amber' | 'blue' | 'green'> = { draft: 'gray', in_progress: 'amber', ready: 'blue', published: 'green' };

export function DashboardView() {
  const app = useApp();
  const [stats] = useLoad(() => api.dashboard.stats(), [app.version], null as null | Awaited<ReturnType<typeof api.dashboard.stats>>);
  const [packages] = useLoad(() => (app.can('packages') ? api.dashboard.recentPackages() : Promise.resolve([] as PackageRecord[])), [app.version], [] as PackageRecord[]);
  const [courses] = useLoad(() => api.courses.list(), [app.version], [] as Course[]);

  const newCourse = async () => {
    const title = await app.prompt({ title: 'New course', label: 'Course title', placeholder: 'e.g. Python Programming Basics', confirmText: 'Create' });
    if (!title) return;
    const c = await app.run(() => api.courses.create({ title, author: app.user.displayName }), 'Course created');
    if (c) {
      app.bump();
      app.navigate('content', { courseId: c.id });
    }
  };
  const hideWelcome = async () => {
    const s = await app.run(() => api.settings.update({ showWelcome: false }));
    if (s) app.setSettings(s);
  };

  const quick: Array<{ label: string; icon: LucideIcon; bg: string; fg: string; onClick: () => void; show: boolean }> = [
    { label: 'New Course', icon: FilePlus2, bg: '#dbeafe', fg: '#2563eb', onClick: newCourse, show: app.can('content') },
    { label: 'Edit Content', icon: FileText, bg: '#dcfce7', fg: '#16a34a', onClick: () => app.navigate('content', { courseId: app.courseId }), show: app.can('content') },
    { label: 'Question Bank', icon: ListChecks, bg: '#fef3c7', fg: '#d97706', onClick: () => app.navigate('questions', { courseId: app.courseId }), show: app.can('questions') },
    { label: 'Build .pau', icon: Package, bg: '#ede9fe', fg: '#7c3aed', onClick: () => app.navigate('packages', { courseId: app.courseId }), show: app.can('packages') },
    { label: 'Generate License', icon: QrCode, bg: '#fce7f3', fg: '#db2777', onClick: () => app.navigate('licensing'), show: app.can('licenses') },
    { label: 'View Reports', icon: BarChart3, bg: '#ccfbf1', fg: '#0d9488', onClick: () => app.navigate('reports'), show: app.can('reports') }
  ];

  const statusData = stats ? (Object.keys(COURSE_STATUS_LABELS) as CourseStatus[]).map((s) => ({ label: COURSE_STATUS_LABELS[s], value: stats.courseStatus[s] || 0, color: STATUS_COLORS[s] })) : [];
  const typeData = stats ? QUESTION_TYPES.map((t) => ({ label: t.short, value: stats.questionTypes[t.type] || 0 })) : [];

  return (
    <div className="page">
      <PageHeader
        icon={Home}
        title="Dashboard"
        subtitle={'Welcome back, ' + app.user.displayName + '. Here is an overview of your course authoring work.'}
        actions={
          app.can('content') && (
            <button className="btn primary" onClick={newCourse}>
              <FilePlus2 size={17} /> New Course
            </button>
          )
        }
      />
      {app.settings.showWelcome && (
        <div className="welcome">
          <Sparkles size={30} />
          <div>
            <div style={{ fontSize: 17, fontWeight: 700 }}>{app.settings.systemName}</div>
            <div style={{ opacity: 0.85, fontSize: 13.5, marginTop: 2 }}>
              Create courses, write section documents with code, formulas and media, build questions and export encrypted .pau packages for the Learning Browser.
            </div>
          </div>
          {app.can('settings') && (
            <button className="icon-btn-dark" onClick={hideWelcome} title="Hide">
              <X size={16} />
            </button>
          )}
        </div>
      )}
      <div className="grid cols-5 mb">
        <StatCard icon={BookOpen} label="Courses" value={stats ? stats.courses : '–'} color="blue" />
        <StatCard icon={Layers} label="Chapters" value={stats ? stats.chapters : '–'} color="green" />
        <StatCard icon={FileText} label="Sections" value={stats ? stats.sections : '–'} color="amber" />
        <StatCard icon={ListChecks} label="Questions" value={stats ? stats.questions : '–'} color="purple" />
        <StatCard icon={ClipboardList} label="Assessments" value={stats ? stats.assessments : '–'} color="pink" />
      </div>
      <div className="split mb" style={{ gridTemplateColumns: '1fr 1fr 1.2fr' }}>
        <Card title="Course Status" icon={PieChart}>
          {stats && stats.courses > 0 ? (
            <div className="row" style={{ gap: 24 }}>
              <DonutChart data={statusData} size={150} centerValue={stats.courses} centerLabel="Courses" />
              <Legend data={statusData} />
            </div>
          ) : (
            <Empty title="No courses yet" hint="Create your first course to get started." />
          )}
        </Card>
        <Card title="Question Types" icon={BarChart3}>
          {stats && stats.questions > 0 ? <BarChart data={typeData} height={170} colors={PALETTE} /> : <Empty title="No questions yet" hint="Add questions in the Question Bank." />}
        </Card>
        <Card title="Quick Actions" icon={Sparkles}>
          <div className="grid cols-3" style={{ gap: 10 }}>
            {quick
              .filter((q) => q.show)
              .map((q) => {
                const Icon = q.icon;
                return (
                  <button key={q.label} className="quick" onClick={q.onClick}>
                    <span className="qi" style={{ background: q.bg, color: q.fg }}>
                      <Icon size={26} />
                    </span>
                    {q.label}
                  </button>
                );
              })}
          </div>
        </Card>
      </div>
      <div className="split" style={{ gridTemplateColumns: '1.2fr 1fr' }}>
        <Card
          title="Recent Courses"
          icon={BookOpen}
          actions={
            <button className="btn sm ghost" onClick={() => app.navigate('courses')}>
              View all
            </button>
          }
        >
          {courses.length === 0 ? (
            <Empty title="No courses" />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Course</th>
                  <th>Status</th>
                  <th>Version</th>
                  <th>Last modified</th>
                </tr>
              </thead>
              <tbody>
                {courses.slice(0, 6).map((c) => (
                  <tr key={c.id} className="clickable" onClick={() => app.navigate('content', { courseId: c.id })}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{c.title}</div>
                      <div className="muted small">{c.code || '—'}</div>
                    </td>
                    <td>
                      <Badge color={STATUS_BADGE[c.status]}>{COURSE_STATUS_LABELS[c.status]}</Badge>
                    </td>
                    <td>v{c.versionLabel}</td>
                    <td className="muted">{relativeTime(c.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card
          title="Recent Packages"
          icon={Package}
          actions={
            app.can('packages') && (
              <button className="btn sm ghost" onClick={() => app.navigate('packages')}>
                View all
              </button>
            )
          }
        >
          {packages.length === 0 ? (
            <Empty title="No packages built yet" hint="Build a .pau package in Package & Export." />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Package</th>
                  <th>Size</th>
                  <th>Built</th>
                </tr>
              </thead>
              <tbody>
                {packages.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div style={{ fontWeight: 600 }} className="ellipsis">
                        {p.courseTitle} <span className="muted">v{p.versionLabel}</span>
                      </div>
                      <div className="small">
                        <Badge color={p.status === 'published' ? 'green' : 'gray'}>{p.status === 'published' ? 'Published' : 'Draft'}</Badge>
                      </div>
                    </td>
                    <td>{formatBytes(p.size)}</td>
                    <td className="muted small">{formatDateTime(p.builtAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}
