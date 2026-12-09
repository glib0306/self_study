/** About: application information, version and license (mockup "About"). */
import React, { useState } from 'react';
import { BarChart3, BookOpen, Info, Layers, MonitorCheck, Package, QrCode, RefreshCw, ShieldCheck, Users, Monitor, FileText, CheckCircle2 } from 'lucide-react';
import { SystemInfo } from '../../shared/generator';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { Card, Modal, PageHeader, Spinner } from '../components/ui';

const FEATURES = [
  { icon: MonitorCheck, title: 'Generate License (QR)', text: 'Create unique license numbers with QR codes' },
  { icon: Layers, title: 'Manage Licenses', text: 'Activate, deactivate, and revoke licenses' },
  { icon: Package, title: 'Courses (.pau)', text: 'Import and manage encrypted course packages' },
  { icon: Users, title: 'Students & Devices', text: 'Manage student accounts and authorized devices' },
  { icon: BarChart3, title: 'Reports', text: 'View statistics and export reports' }
];

export function AboutView() {
  const app = useApp();
  const t = app.t;
  const [info] = useLoad<SystemInfo | null>(() => api.system.info(), [], null);
  const [dialog, setDialog] = useState<'manual' | 'license' | null>(null);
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
          <div className="about-features">
            {FEATURES.map((f) => {
              const Icon = f.icon;
              return (
                <div key={f.title} className="feature-row">
                  <div className="feature-icon">
                    <Icon size={28} />
                  </div>
                  <div>
                    <div className="feature-title">{t(f.title)}</div>
                    <div className="small muted">{t(f.text)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </Card>
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' }}>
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
        <div className="col" style={{ gap: 14 }}>
          <Card title={t('Copyright & License')} icon={ShieldCheck}>
            <div>© 2026 {app.settings.organizationName}.</div>
            <div>{t('All rights reserved.')}</div>
            <div>{t('This software is for authorized institutional use only.')}</div>
          </Card>
          <div className="row" style={{ gap: 12, justifyContent: 'flex-end' }}>
            <button className="btn soft lg" onClick={() => setDialog('manual')}>
              <FileText size={20} /> {t('User Manual')}
            </button>
            <button className="btn soft lg" onClick={() => setDialog('license')}>
              <Info size={20} /> {t('License Info')}
            </button>
            <button className="btn primary lg" onClick={() => app.navigate('settings', { tab: 'update' })}>
              <RefreshCw size={20} /> {t('Check Local Update')}
            </button>
          </div>
        </div>
      </div>
      {dialog === 'manual' && (
        <Modal title={t('User Manual')} onClose={() => setDialog(null)} size="wide">
          <ol className="guide-list">
            <li>{t('Settings > License: save the link request and give it to the Problem Editor (Settings > Licensing > Link generator...). Import the certificate it returns.')}</li>
            <li>{t('In the Problem Editor, build the course package in the "license server" mode. Import the .pau file and its .paukey file on Courses (.pau).')}</li>
            <li>{t('Generate License: choose the course, type, quantity, expiry and device binding. Bound licenses get their QR code from the student\'s signed purchase request.')}</li>
            <li>{t('A student shows the purchase QR code from Learning Explorer or sends the request file. Paste or open it under Purchase Request and issue the license.')}</li>
            <li>{t('Give the student the QR code. In Learning Explorer: License (QR) > Activate License, then scan it; no license number has to be typed. The license number is the reference for records and support.')}</li>
            <li>{t('Manage Licenses: search, bind, re-bind, deactivate or revoke licenses, and export or print them. Reports: statistics, sales and CSV export.')}</li>
          </ol>
        </Modal>
      )}
      {dialog === 'license' && (
        <Modal title={t('License Info')} onClose={() => setDialog(null)}>
          <p className="small">{t('Licenses issued here are signed with this generator’s issuer key. The Problem Editor certifies that key with the publisher key, which never leaves the editor. The Windows and Android Learning Browsers check the certificate, the license signature, the course version, the device and the expiry date.')}</p>
          <p className="small">{t('The QR code alone activates the license: it is signed, checked against the course package, bound to the student’s device (unless issued for any device) and limited by its expiry date. The license number is not in the QR code; it is the reference for records and support. Licenses issued before QR-only activation still need their license number once.')}</p>
          <p className="small">
            {t('Third-party components')}: Electron, React, Next.js, sql.js (SQLite), qrcode, jsQR, lucide-react, yauzl/yazl ({t('open-source licenses: MIT, Apache-2.0, ISC')}).
          </p>
          <div className="small muted">
            <BookOpen size={14} /> {t('Self-Learning Support Program')}
          </div>
        </Modal>
      )}
    </div>
  );
}
