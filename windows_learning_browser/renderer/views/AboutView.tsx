/** About: version and application information. */
import React from 'react';
import { Info } from 'lucide-react';
import { SystemInfo } from '../../shared/browser';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { Card, PageHeader, Spinner } from '../components/ui';
import { WelcomeIllustration } from '../components/WelcomeIllustration';

export function AboutView() {
  const app = useApp();
  const t = app.t;
  const [info] = useLoad<SystemInfo | null>(() => api.system.info(), [], null);

  return (
    <div className="page" data-testid="about">
      <PageHeader icon={Info} title={t('About')} subtitle={t('Learning Explorer – Windows Desktop Edition')} />
      {!info ? (
        <Spinner />
      ) : (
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
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 720px)' }}>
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
          </div>
        </>
      )}
    </div>
  );
}
