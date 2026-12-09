/**
 * Downloads: course packages found in watched folders (Downloads folder, USB
 * stick, classroom share), with install and update.
 */
import React, { useState } from 'react';
import { CheckCircle2, Download, FileUp, FolderOpen, FolderPlus, HardDrive, PackageCheck, PackagePlus, RefreshCw, Trash2, XCircle, ArrowUpCircle } from 'lucide-react';
import { DownloadItem } from '../../shared/browser';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatBytes, formatDateTime } from '../lib/format';
import { Badge, Card, CourseIcon, Empty, PageHeader, Spinner, StatCard } from '../components/ui';
import { fingerprintGroups, importPackages } from './CoursesView';
import { courseHueOf } from './shared';

export function DownloadsView() {
  const app = useApp();
  const t = app.t;
  const [data, reload, loading] = useLoad(() => api.downloads.scan(), [app.version], { folders: [], items: [] as DownloadItem[] });
  const [busy, setBusy] = useState<string | null>(null);

  const install = async (item: DownloadItem) => {
    setBusy(item.path);
    const o = await app.run(() => api.downloads.install(item.path));
    setBusy(null);
    if (!o) return;
    if (o.untrustedPublisher) {
      const ok = await app.confirm({
        title: t('Trust this course publisher?'),
        message: t('Publisher fingerprint') + ':\n' + fingerprintGroups(o.untrustedPublisher.fingerprint) + '\n\n' + t('Compare it with the fingerprint your teacher gave you. Trust it only if they are identical.'),
        confirmText: t('Trust publisher')
      });
      if (ok) await app.run(() => api.library.trustPublisher(o.courseId));
    }
    app.notify(t(o.replaced ? 'Updated "{title}".' : 'Imported "{title}".', { title: o.title }), 'success');
    app.bump();
  };

  const count = (s: DownloadItem['state']) => data.items.filter((i) => i.state === s).length;
  const stateBadge = (i: DownloadItem) => {
    switch (i.state) {
      case 'new':
        return <Badge color="blue">{t('New')}</Badge>;
      case 'update':
        return <Badge color="purple">{t('Update available')}</Badge>;
      case 'installed':
        return <Badge color="green">{t('Installed')}</Badge>;
      case 'older':
        return <Badge color="gray">{t('Older version')}</Badge>;
      default:
        return <Badge color="red">{t('Invalid')}</Badge>;
    }
  };

  return (
    <div className="page" data-testid="downloads">
      <PageHeader
        icon={Download}
        title={t('Downloads')}
        subtitle={t('Course packages found on this computer and connected drives')}
        actions={
          <>
            <button className="btn" onClick={reload}>
              <RefreshCw size={16} /> {t('Refresh')}
            </button>
            <button className="btn" onClick={() => app.run(() => api.downloads.addFolder()).then((d) => d && reload())}>
              <FolderPlus size={16} /> {t('Add folder')}
            </button>
            <button className="btn primary" onClick={() => importPackages(app)}>
              <FileUp size={16} /> {t('Import (.pau)')}
            </button>
          </>
        }
      />
      <div className="grid cols-4 mb">
        <StatCard icon={PackagePlus} label={t('New courses')} value={count('new')} color="blue" />
        <StatCard icon={ArrowUpCircle} label={t('Updates')} value={count('update')} color="purple" />
        <StatCard icon={PackageCheck} label={t('Installed')} value={count('installed')} color="green" />
        <StatCard icon={HardDrive} label={t('Watched folders')} value={data.folders.length} color="amber" />
      </div>
      <div className="split" style={{ gridTemplateColumns: 'minmax(0, 1fr) 340px' }}>
        <Card title={t('Available packages')} icon={Download} actions={loading ? <Spinner /> : null}>
          {data.items.length === 0 ? (
            <Empty icon={Download} title={t('No course packages found')} hint={t('Copy .pau files into a watched folder (for example your Downloads folder) or add the folder of a USB stick.')} />
          ) : (
            <div className="table-wrap">
              <table className="table" data-testid="download-table">
                <thead>
                  <tr>
                    <th>{t('Course')}</th>
                    <th>{t('Version')}</th>
                    <th>{t('Size')}</th>
                    <th>{t('Modified')}</th>
                    <th>{t('Status')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((i) => (
                    <tr key={i.path}>
                      <td>
                        <div className="row">
                          <CourseIcon title={i.title} hue={i.courseId ? courseHueOf(i.courseId) : 0} size={34} />
                          <div className="grow" style={{ minWidth: 0 }}>
                            <div className="ellipsis" style={{ fontWeight: 600 }}>
                              {i.title}
                            </div>
                            <div className="small muted ellipsis" title={i.path}>
                              {i.fileName}
                            </div>
                            {i.error && <div className="small" style={{ color: 'var(--red-600)' }}>{t(i.error)}</div>}
                          </div>
                        </div>
                      </td>
                      <td>{i.versionLabel ? 'v' + i.versionLabel : '-'}</td>
                      <td>{formatBytes(i.size)}</td>
                      <td>{formatDateTime(i.modifiedAt)}</td>
                      <td>{stateBadge(i)}</td>
                      <td className="right">
                        {i.state === 'new' || i.state === 'update' ? (
                          <button className="btn sm primary" disabled={busy !== null} onClick={() => install(i)} data-testid="install">
                            {busy === i.path ? <Spinner /> : <Download size={14} />} {i.state === 'update' ? t('Update') : t('Install')}
                          </button>
                        ) : i.state === 'installed' ? (
                          <CheckCircle2 size={18} color="var(--green-600)" />
                        ) : i.state === 'invalid' ? (
                          <XCircle size={18} color="var(--red-600)" />
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title={t('Watched folders')} icon={FolderOpen}>
          {data.folders.length === 0 ? (
            <Empty title={t('No folders')} />
          ) : (
            data.folders.map((f) => (
              <div key={f.path} className="folder-row">
                <FolderOpen size={18} color={f.exists ? '#f59e0b' : 'var(--slate-400)'} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="small ellipsis" title={f.path}>
                    {f.path}
                  </div>
                  {!f.exists && <div className="small muted">{t('Not connected')}</div>}
                </div>
                <button className="icon-btn" title={t('Open')} disabled={!f.exists} onClick={() => app.run(() => api.downloads.openFolder(f.path))}>
                  <FolderOpen size={15} />
                </button>
                <button className="icon-btn danger" title={t('Remove')} onClick={() => app.run(() => api.downloads.removeFolder(f.path)).then(reload)}>
                  <Trash2 size={15} />
                </button>
              </div>
            ))
          )}
          <div className="small muted mt">{t('Packages are verified (publisher signature and content hashes) before they are installed. Installing copies the package into your course folder.')}</div>
        </Card>
      </div>
    </div>
  );
}
