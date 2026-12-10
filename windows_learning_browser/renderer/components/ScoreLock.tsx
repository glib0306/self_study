/**
 * Learning lock: while the student's learning score is 0 or less, the Learning
 * and Assessments pages show this panel instead. The student gives the device
 * ID to the license administrator and enters the score code they receive.
 */
import React, { useEffect, useState } from 'react';
import { Camera as CameraIcon, Image as ImageIcon, Lock, ShieldAlert, Unlock } from 'lucide-react';
import { ScoreStatus } from '../../shared/browser';
import { api } from '../lib/api';
import { useApp } from '../lib/app';
import { QrScanner } from '../views/LicenseView';
import { Card, PageHeader } from './ui';

export function ScoreLockPanel(props: { status: ScoreStatus; onUnlocked: (s: ScoreStatus) => void }) {
  const app = useApp();
  const t = app.t;
  const [code, setCode] = useState('');
  const [qr, setQr] = useState<string | null>(null);
  const [scan, setScan] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.score.deviceQr().then(setQr).catch(() => undefined);
  }, []);

  const redeem = async (text: string) => {
    setBusy(true);
    const r = await app.run(() => api.score.redeem(text));
    setBusy(false);
    if (!r) return;
    setCode('');
    if (r.unlocked) app.notify(t('This device is unlocked. Your study history is restored and {n} points were added. Your learning score is now {s}.', { n: r.added, s: r.score }), 'success');
    else app.notify(t('{n} points added. Your learning score is now {s}.', { n: r.added, s: r.score }), 'success');
    app.bump();
    props.onUnlocked(r);
  };

  return (
    <div className="page" data-testid="score-lock">
      {props.status.cracked ? (
        <>
          <PageHeader icon={ShieldAlert} title={t('This device is locked')} subtitle={t('Learning Explorer on this device was modified.')} />
          <div className="alert error mb" data-testid="cracked-alert">
            <ShieldAlert size={18} />
            <div>
              {t('Courses were opened without a real license QR code. The study history of every student on this device was reset and learning is locked. Your teacher has been informed through the results file. Give the device ID below to your teacher to receive an unlock code.')}
            </div>
          </div>
        </>
      ) : (
        <PageHeader icon={Lock} title={t('Learning is locked')} subtitle={t('Your learning score is {s} points. You need more than 0 points to study.', { s: props.status.score })} />
      )}
      <div className="split" style={{ gridTemplateColumns: '1fr 1.2fr' }}>
        <Card title={t('1. Give this device ID to your teacher')} icon={Lock}>
          <div className="col" style={{ alignItems: 'center', gap: 10 }}>
            {qr && <img src={qr} alt="" style={{ width: 220, height: 220 }} />}
            <div className="mono" style={{ fontSize: 22, fontWeight: 700 }} data-testid="lock-device-id">
              {props.status.deviceId}
            </div>
            <div className="small muted" style={{ textAlign: 'center' }}>
              {props.status.cracked
                ? t('Show this QR code or send this device ID to your teacher or the license administrator. They create an unlock code.')
                : t('Show this QR code or send this device ID and your username ({u}) to your teacher or the license administrator. They create a score code that adds points.', { u: props.status.username })}
            </div>
          </div>
        </Card>
        <Card title={props.status.cracked ? t('2. Enter the unlock code') : t('2. Enter the score code')} icon={Unlock}>
          <div className="col">
            <div className="row wrap">
              <button className="btn" onClick={() => setScan(true)}>
                <CameraIcon size={16} /> {t('Scan with camera')}
              </button>
              <button className="btn" onClick={() => app.run(() => api.score.readQrImage()).then((x) => x && setCode(x))}>
                <ImageIcon size={16} /> {t('Open QR image')}
              </button>
            </div>
            <textarea className="textarea mono small" rows={4} placeholder={t('...or paste the score code (SLSPS2....)')} value={code} onChange={(e) => setCode(e.target.value.replace(/\s+/g, ''))} data-testid="score-code" />
            <button className="btn primary" disabled={!code || busy} onClick={() => redeem(code)} data-testid="redeem-score-code" style={{ alignSelf: 'flex-start' }}>
              <Unlock size={16} /> {props.status.cracked ? t('Unlock') : t('Add points and unlock')}
            </button>
          </div>
        </Card>
      </div>
      {scan && (
        <QrScanner
          t={t}
          title={t('Scan score code')}
          hint={t('Hold the score QR code in front of the camera.')}
          onClose={() => setScan(false)}
          onText={(x) => {
            setScan(false);
            setCode(x);
            redeem(x);
          }}
        />
      )}
    </div>
  );
}

/**
 * Shows the page only while the learning score is 0 or more. With live, the
 * score is checked again whenever data changes (after each practice answer);
 * otherwise only when the page opens, so an assessment result stays visible.
 */
export function ScoreGate(props: { children: React.ReactNode; live?: boolean }) {
  const app = useApp();
  const [status, setStatus] = useState<ScoreStatus | null>(null);
  useEffect(() => {
    let alive = true;
    api.score
      .status()
      .then((s) => alive && setStatus(s))
      .catch(() => alive && setStatus(null));
    return () => {
      alive = false;
    };
  }, [props.live ? app.version : 0]); // eslint-disable-line react-hooks/exhaustive-deps
  if (status && status.blocked) return <ScoreLockPanel status={status} onUnlocked={setStatus} />;
  return <>{props.children}</>;
}
