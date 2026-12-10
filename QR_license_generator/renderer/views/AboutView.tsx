/** About: application name, version and system information. */
import React from 'react';
import { CheckCircle2, Info, Monitor, QrCode } from 'lucide-react';
import { SystemInfo } from '../../shared/generator';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { Card, PageHeader, Spinner } from '../components/ui';

export function AboutView() {
  const app = useApp();
  const t = app.t;
  const [info] = useLoad<SystemInfo | null>(() => api.system.info(), [], null);
  if (!info) return <Spinner />;
  return (
    <div className="page" data-testid="about">
      <PageHeader icon={Info} title={t('About')} subtitle={t('Application information, version, and license')} />
      <Card>
        <div className="about-top">
          <div className="about-app">
            <div className="about-logo">
              <QrCode size={64} />
            </div>
            <h1>{t('QR License Number Generator')}</h1>
            <div className="about-org">{app.settings.organizationName}</div>
            <div className="version-pill">
              {t('Version')} {info.appVersion}
            </div>
            <p>{t('Administration system for generating and managing QR license numbers, course packages (.pau), students, and authorized learning devices.')}</p>
          </div>
        </div>
      </Card>
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
        <Card title={t('System Information')} icon={Monitor}>
          <table className="table kv-table">
            <tbody>
              <tr>
                <td>{t('Application')}</td>
                <td>{t('QR License Number Generator')}</td>
              </tr>
              <tr>
                <td>{t('Version')}</td>
                <td>
                  {info.appVersion} (Build {info.build})
                </td>
              </tr>
              <tr>
                <td>{t('Database')}</td>
                <td>
                  SQLite ({t('Local')}){info.databaseEncrypted ? ', ' + t('encrypted') : ''}
                </td>
              </tr>
              <tr>
                <td>{t('Data Location')}</td>
                <td className="small">{info.dataDir}</td>
              </tr>
              <tr>
                <td>{t('Mode')}</td>
                <td>
                  <span className="badge badge-green">
                    <CheckCircle2 size={14} /> {t('Offline (Local Only)')}
                  </span>
                </td>
              </tr>
              <tr>
                <td>{t('Platform')}</td>
                <td className="small">
                  {info.os} · Electron {info.electron}
                </td>
              </tr>
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  );
}
