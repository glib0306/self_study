/**
 * Face sign-in enrollment with explicit consent (SRS 6.2). Captures several
 * descriptor samples from the camera; only their average is stored, encrypted,
 * on this computer.
 */
import React, { useRef, useState } from 'react';
import { Camera as CameraIcon, CheckCircle2, ShieldCheck } from 'lucide-react';
import { FACE_ENROLL_SAMPLES, StudentAccount } from '../../shared/browser';
import { api } from '../lib/api';
import { Translate } from '../lib/app';
import { errorMessage } from '../lib/format';
import { faceDescriptor } from '../lib/face';
import { Camera, CameraHandle } from './Camera';
import { Modal, Spinner } from './ui';

export function FaceConsentText(props: { t: Translate }) {
  const t = props.t;
  return (
    <div className="consent-box">
      <div className="row" style={{ fontWeight: 700, marginBottom: 6 }}>
        <ShieldCheck size={18} color="#16a34a" /> {t('How your face data is used')}
      </div>
      <ul>
        <li>{t('The camera picture is analysed on this computer only and is never saved or sent anywhere.')}</li>
        <li>{t('Only a numeric face template is stored, encrypted with your Windows account.')}</li>
        <li>{t('It is used only to sign you in to Learning Explorer.')}</li>
        <li>{t('You can delete it at any time in Settings > Security; password sign-in always remains available.')}</li>
        <li>{t('Face sign-in has no liveness check, so a photo of you might be accepted. Keep your password private.')}</li>
      </ul>
    </div>
  );
}

export function FaceEnrollDialog(props: { t: Translate; onClose: () => void; onDone: (a: StudentAccount) => void }) {
  const t = props.t;
  const cam = useRef<CameraHandle>(null);
  const [consent, setConsent] = useState(false);
  const [ready, setReady] = useState(false);
  const [samples, setSamples] = useState<number[][]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const capture = async () => {
    const v = cam.current && cam.current.video();
    if (!v) return;
    setBusy(true);
    setMessage(t('Analysing...'));
    try {
      const s = await faceDescriptor(v);
      const next = samples.concat([s.descriptor]);
      setSamples(next);
      setMessage(null);
      if (next.length >= FACE_ENROLL_SAMPLES) {
        const account = await api.auth.enrollFace(next, true);
        props.onDone(account);
      }
    } catch (e) {
      setMessage(t(errorMessage(e)));
      if (samples.length + 1 >= FACE_ENROLL_SAMPLES) setSamples([]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('Set up face sign-in')} onClose={props.onClose} size="wide">
      {!consent ? (
        <div>
          <FaceConsentText t={t} />
          <label className="check mt">
            <input type="checkbox" data-testid="face-consent" onChange={(e) => setConsent(e.target.checked)} />
            <span>{t('I agree that Learning Explorer stores an encrypted face template on this computer to sign me in.')}</span>
          </label>
        </div>
      ) : (
        <div className="grid" style={{ gridTemplateColumns: '1fr 260px' }}>
          <Camera ref={cam} onReady={() => setReady(true)} onError={(m) => setMessage(t(m))} height={320} overlay={<div className="face-guide" />} />
          <div className="col">
            <div className="small muted">{t('Look straight at the camera. {n} pictures are taken; move your head slightly between them.', { n: FACE_ENROLL_SAMPLES })}</div>
            <div className="row" style={{ gap: 6 }}>
              {Array.from({ length: FACE_ENROLL_SAMPLES }, (_, i) => (
                <span key={i} className={'sample-dot' + (i < samples.length ? ' done' : '')}>
                  {i < samples.length ? <CheckCircle2 size={16} /> : i + 1}
                </span>
              ))}
            </div>
            <button className="btn primary" disabled={!ready || busy} onClick={capture}>
              {busy ? <Spinner /> : <CameraIcon size={16} />} {t('Capture')} ({samples.length}/{FACE_ENROLL_SAMPLES})
            </button>
            {message && <div className="alert warn">{message}</div>}
          </div>
        </div>
      )}
    </Modal>
  );
}
