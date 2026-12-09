/** About: version, system information, licensing and third-party notices. */
import React, { useState } from 'react';
import { BookOpen, CheckCircle2, Cpu, Heart, HelpCircle, Info, KeyRound, Package, RefreshCw } from 'lucide-react';
import { SystemInfo } from '../../shared/browser';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { Card, Modal, PageHeader, Spinner, Tabs } from '../components/ui';
import { WelcomeIllustration } from './HomeView';

type Tab = 'about' | 'system' | 'license' | 'third' | 'thanks';

const THIRD_PARTY: Array<[string, string, string]> = [
  ['Electron', '22.3.27', 'MIT'],
  ['Chromium', '', 'BSD-3-Clause and others'],
  ['React / React DOM', '18.2.0', 'MIT'],
  ['Next.js', '12.3.4', 'MIT'],
  ['sql.js (SQLite)', '1.8.0', 'MIT / Public Domain'],
  ['face-api (@vladmandic)', '1.7.15', 'MIT'],
  ['TensorFlow.js', '4.x', 'Apache-2.0'],
  ['jsQR', '1.4.0', 'Apache-2.0'],
  ['qrcode', '1.5.3', 'MIT'],
  ['KaTeX', '0.16.9', 'MIT'],
  ['highlight.js', '11.9.0', 'BSD-3-Clause'],
  ['lucide-react', '0.263.1', 'ISC'],
  ['SheetJS (xlsx)', '0.18.5', 'Apache-2.0'],
  ['yauzl / yazl', '2.10.0 / 2.5.1', 'MIT']
];

export function AboutView() {
  const app = useApp();
  const t = app.t;
  const [tab, setTab] = useState<Tab>('about');
  const [info] = useLoad<SystemInfo | null>(() => api.system.info(), [], null);
  const [help, setHelp] = useState<'guide' | 'help' | null>(null);

  return (
    <div className="page" data-testid="about">
      <PageHeader icon={Info} title={t('About')} subtitle={t('Learning Explorer – Windows Desktop Edition')} />
      <Tabs
        tabs={[
          { id: 'about', label: t('About'), icon: Info },
          { id: 'system', label: t('System Info'), icon: Cpu },
          { id: 'license', label: t('License Info'), icon: KeyRound },
          { id: 'third', label: t('Third-Party'), icon: Package },
          { id: 'thanks', label: t('Acknowledgments'), icon: Heart }
        ]}
        value={tab}
        onChange={setTab}
      />
      {!info ? (
        <Spinner />
      ) : tab === 'about' ? (
        <>
          <div className="hero about-hero">
            <div className="hero-text">
              <div className="small" style={{ opacity: 0.85 }}>
                {t('Self-Learning Support Program')}
              </div>
              <h1>Learning Explorer</h1>
              <div className="hero-sub">{t('Windows Desktop Edition')}</div>
            </div>
            <WelcomeIllustration />
          </div>
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)' }}>
            <Card title={t('Application Information')} icon={Info}>
              <div className="kv wide">
                <div>{t('Version')}</div>
                <div>
                  v{info.appVersion} (Build {info.build})
                </div>
                <div>{t('Application')}</div>
                <div>Learning Explorer ({t('Student')})</div>
                <div>{t('Project')}</div>
                <div>{t('Self-Learning Support Program')}</div>
                <div>{t('Platform')}</div>
                <div>Windows ({t('Offline, Local-Only')})</div>
                <div>{t('Database')}</div>
                <div>SQLite ({t('Local')})</div>
                <div>{t('Course Package')}</div>
                <div>.pau ({t('Encrypted & Secured')})</div>
                <div>{t('Copyright')}</div>
                <div>© 2026 {t('Self-Learning Support Program')}</div>
              </div>
            </Card>
            <Card title={t('About This Application')} icon={BookOpen}>
              <p className="small">{t('Learning Explorer is the student application of the Self-Learning Support Program. It opens encrypted course packages created with the Problem Editor and lets students learn, practise and take assessments on their own computer, without an internet connection.')}</p>
              <div className="section-label">{t('Key Features')}</div>
              <ul className="feature-list">
                {[
                  'Import and verify encrypted .pau course packages',
                  'Course license verification with QR codes',
                  'Password and face recognition sign-in',
                  'Chapters, sections, code, media and practice questions',
                  'Timed assessments with automatic scoring',
                  'Track learning progress and scores (initial: 500 points)',
                  'Ability analysis and learning reports',
                  'Fully offline – your data stays on this computer'
                ].map((f) => (
                  <li key={f}>
                    <CheckCircle2 size={15} /> {t(f)}
                  </li>
                ))}
              </ul>
              <div className="row wrap mt">
                <button className="btn" onClick={() => setHelp('guide')}>
                  <BookOpen size={16} /> {t('User Guide')}
                </button>
                <button className="btn" onClick={() => setHelp('help')}>
                  <HelpCircle size={16} /> {t('Help')}
                </button>
                <button className="btn" onClick={() => app.navigate('downloads')}>
                  <RefreshCw size={16} /> {t('Check for Updates (Local)')}
                </button>
              </div>
            </Card>
          </div>
        </>
      ) : tab === 'system' ? (
        <Card title={t('System Info')} icon={Cpu}>
          <div className="kv wide" data-testid="system-info">
            <div>{t('Version')}</div>
            <div>
              {info.appVersion} (Build {info.build})
            </div>
            <div>Electron</div>
            <div>{info.electron}</div>
            <div>Chromium</div>
            <div>{info.chrome}</div>
            <div>Node.js</div>
            <div>{info.node}</div>
            <div>{t('Operating system')}</div>
            <div>
              {info.os} ({info.arch})
            </div>
            <div>{t('Device ID')}</div>
            <div className="mono">{info.machineId}</div>
            <div>{t('Data folder')}</div>
            <div>{info.dataDir}</div>
            <div>{t('Course folder')}</div>
            <div>{info.coursesDir}</div>
            <div>{t('Database check')}</div>
            <div>{info.dbIntegrity}</div>
            <div>{t('Database encryption')}</div>
            <div>{info.databaseEncrypted ? t('On') : t('Off')}</div>
            <div>{t('Courses')}</div>
            <div>{info.courses}</div>
            <div>{t('Licenses')}</div>
            <div>{info.licenses}</div>
          </div>
        </Card>
      ) : tab === 'license' ? (
        <Card title={t('License Info')} icon={KeyRound}>
          <p className="small">{t('Learning Explorer itself is free to use for students of the Self-Learning Support Program. Every course needs its own course license, managed on the License (QR) page.')}</p>
          <button className="btn primary" onClick={() => app.navigate('license')}>
            {t('Open License (QR)')}
          </button>
        </Card>
      ) : tab === 'third' ? (
        <Card title={t('Third-Party')} icon={Package}>
          <table className="table">
            <thead>
              <tr>
                <th>{t('Component')}</th>
                <th>{t('Version')}</th>
                <th>{t('License')}</th>
              </tr>
            </thead>
            <tbody>
              {THIRD_PARTY.map(([n, v, l]) => (
                <tr key={n}>
                  <td>{n}</td>
                  <td>{v}</td>
                  <td>{l}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : (
        <Card title={t('Acknowledgments')} icon={Heart}>
          <p className="small">{t('Thanks to the teachers and course creators who write the courses, and to the authors of the open-source components listed under Third-Party.')}</p>
        </Card>
      )}
      {help && (
        <Modal title={help === 'guide' ? t('User Guide') : t('Help')} onClose={() => setHelp(null)} size="wide">
          {help === 'guide' ? (
            <ol className="guide-list">
              <li>{t('My Courses › Import (.pau): import the course package from your teacher. Confirm the publisher fingerprint the first time.')}</li>
              <li>{t('License (QR) › Activate License: show the purchase QR or save the request file, then scan, open or paste the license QR code you receive. Older licenses also ask for their license number.')}</li>
              <li>{t('Learning: read each section, run code examples, view media, answer practice questions and write notes. Mark sections as completed to raise your learning score.')}</li>
              <li>{t('Assessments: start an assessment; the timer keeps running until you submit. Review your answers afterwards.')}</li>
              <li>{t('Results & Reports: see your learning score, abilities and progress; export the result file for your teacher.')}</li>
            </ol>
          ) : (
            <div className="small">
              <p>
                <strong>{t('The course does not open')}</strong> — {t('check License (QR): the license must be for this device and this course version, and the publisher must be trusted.')}
              </p>
              <p>
                <strong>{t('Face sign-in fails')}</strong> — {t('use good light, look straight at the camera, or sign in with your password and set up face sign-in again.')}
              </p>
              <p>
                <strong>{t('Forgot your password')}</strong> — {t('passwords are not stored and cannot be recovered. Create a new account or restore a backup.')}
              </p>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
