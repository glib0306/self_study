/**
 * Score codes: a student whose learning score fell to 0 or less cannot study until
 * a score code for the machine ID of their Learning Explorer adds points again.
 * The code is saved as a QR image (BMP) the student opens or scans; its price
 * goes to the "Score code sales" report.
 */
import React, { useState } from 'react';
import { Award, Download, History, Image as ImageIcon, QrCode, ShieldAlert, Unlock } from 'lucide-react';
import { SCORE_CODE_MAX_POINTS, SCORE_POINTS_PER_CURRENCY_UNIT, scoreCodePrice, UNLOCK_POINTS_PER_CURRENCY_UNIT } from '../../shared/license';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatDate } from '../lib/format';
import { Card, Empty, PageHeader } from '../components/ui';

type Created = Awaited<ReturnType<typeof api.scoreCodes.create>>;

export function ScoreCodesView() {
  const app = useApp();
  const t = app.t;
  const currency = app.settings.defaultCurrency;
  const [deviceId, setDeviceId] = useState('');
  const [points, setPoints] = useState(500);
  // HX-...: Learning Explorer found it was cracked, reset its students and locked learning.
  const cracked = /^HX-[0-9A-F]{12}$/i.test(deviceId.trim());
  // 500 points = 1 USD (unlock codes for a cracked device: 100 points = 1 USD): typing either one fills in the other.
  const rate = cracked ? UNLOCK_POINTS_PER_CURRENCY_UNIT : SCORE_POINTS_PER_CURRENCY_UNIT;
  const [price, setPrice] = useState(String(scoreCodePrice(500)));
  const changePoints = (v: string, r = rate) => {
    const n = Math.round(Number(v));
    setPoints(n);
    setPrice(isFinite(n) && n > 0 ? String(scoreCodePrice(n, r)) : '');
  };
  const changeDevice = (v: string) => {
    setDeviceId(v);
    const r = /^HX-[0-9A-F]{12}$/i.test(v.trim()) ? UNLOCK_POINTS_PER_CURRENCY_UNIT : SCORE_POINTS_PER_CURRENCY_UNIT;
    if (r !== rate) changePoints(String(points), r);
  };
  const changePrice = (v: string) => {
    setPrice(v);
    const n = Math.round(Number(v) * rate);
    if (v.trim() !== '' && isFinite(n)) setPoints(Math.min(SCORE_CODE_MAX_POINTS, Math.max(0, n)));
  };
  const [created, setCreated] = useState<Created | null>(null);
  const [list, reload] = useLoad(() => api.scoreCodes.list(), [], [] as Awaited<ReturnType<typeof api.scoreCodes.list>>);

  const saveQr = (id: string) => app.run(() => api.scoreCodes.saveQrImage(id)).then((f) => f && app.notify(t('QR code saved to {path}', { path: f }), 'success'));
  const openQrImage = async () => {
    const text = await app.run(() => api.licenses.readQrImage());
    if (text) changeDevice(text.trim());
  };
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await app.run(() => (cracked ? api.scoreCodes.createUnlock({ deviceId, points, currency }) : api.scoreCodes.create({ deviceId, points, currency })));
    if (r) {
      setCreated(r);
      reload();
      await saveQr(r.id);
    }
  };

  return (
    <div className="page">
      <PageHeader icon={Award} title={t('Score Codes')} subtitle={t('Give learning points back to a student whose learning score fell to 0 or less')} />
      <div className="split mb" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Card title={t('Create score code')} icon={QrCode}>
          <form className="col" style={{ gap: 12 }} onSubmit={create}>
            <div className="small muted">{t('The student sees the machine ID on the locked Learning page of Learning Explorer. The code works once, only on that machine.')}</div>
            <div className="field">
              <label>{t('Machine ID')}</label>
              <div className="row" style={{ gap: 8 }}>
                <input className="input mono" name="deviceId" placeholder="HW-9C4A2E7B1D8F" value={deviceId} onChange={(e) => changeDevice(e.target.value)} />
                <button type="button" className="btn" onClick={openQrImage} data-testid="score-machine-qr-image">
                  <ImageIcon size={16} /> {t('Open QR image')}
                </button>
              </div>
            </div>
            {cracked && (
              <div className="alert error" data-testid="cracked-device">
                <ShieldAlert size={18} />
                <div>
                  <b>{t('Cracked device')}</b>
                  <div className="small">
                    {t('Learning Explorer on this device was modified to open courses without a real license. It reset its students and locked learning. An unlock code restores the study history, adds the points and unlocks learning.')}
                  </div>
                </div>
              </div>
            )}
            <div className="row" style={{ gap: 16 }}>
              <div className="field">
                <label>{t('Points to add')}</label>
                <input className="input" name="points" type="number" min={1} max={1000} value={points || ''} onChange={(e) => changePoints(e.target.value)} style={{ width: 140 }} />
              </div>
              <div className="field">
                <label>
                  {t('Price')} ({currency})
                </label>
                <input className="input" name="price" type="number" min={0} max={SCORE_CODE_MAX_POINTS / rate} step="0.01" value={price} onChange={(e) => changePrice(e.target.value)} style={{ width: 140 }} data-testid="score-price" />
              </div>
            </div>
            <div className="small muted" data-testid="score-rate">{t('{n} points = 1 {c}. Enter the points or the price; the other is filled in.', { n: rate, c: currency })}</div>
            {cracked ? (
              <button className="btn danger" type="submit" disabled={!points || points < 1 || points > SCORE_CODE_MAX_POINTS} style={{ alignSelf: 'flex-start' }} data-testid="create-unlock-code">
                <Unlock size={16} /> {t('Create unlock QR (BMP)')}
              </button>
            ) : (
              <button className="btn primary" type="submit" disabled={!deviceId.trim() || !points || points < 1 || points > SCORE_CODE_MAX_POINTS} style={{ alignSelf: 'flex-start' }} data-testid="create-score-code">
                <Download size={16} /> {t('Create QR (BMP)')}
              </button>
            )}
          </form>
        </Card>
        <Card title={t('Score code')} icon={Award}>
          {created ? (
            <div className="col" style={{ alignItems: 'center', gap: 10 }} data-testid="score-code-result">
              <img src={created.qrDataUrl} alt="" style={{ width: 440, maxWidth: '100%', height: 'auto', imageRendering: 'pixelated', background: '#fff' }} />
              <div style={{ fontWeight: 700 }}>
                {created.username === '#unlock' ? t('Unlock code') + ' +' + created.points + ' ' + t('points') : '+' + created.points + ' ' + t('points')} · <span className="mono">{created.deviceId}</span>
                {created.username && created.username !== '#unlock' ? ' · ' + created.username : ''}
              </div>
              <button className="btn" onClick={() => saveQr(created.id)} data-testid="save-score-qr">
                <Download size={16} /> {t('Save QR')}
              </button>
            </div>
          ) : (
            <Empty icon={QrCode} title={t('No code created yet')} hint={t('Enter the machine ID and the points, then create the QR image.')} />
          )}
        </Card>
      </div>
      <Card title={t('Issued score codes')} icon={History}>
        {list.length === 0 ? (
          <div className="muted small">{t('No score codes yet.')}</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('Date')}</th>
                <th>{t('Machine ID')}</th>
                <th className="right">{t('Points')}</th>
                <th className="right">{t('Price')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td className="small">{formatDate(r.issuedAt)}</td>
                  <td className="mono small">{r.deviceId}</td>
                  <td className="right">{r.username === '#unlock' ? t('Unlock') + ' +' + r.points : '+' + r.points}</td>
                  <td className="right">{r.price === null ? '—' : r.price + ' ' + r.currency}</td>
                  <td className="right">
                    <button className="btn sm" onClick={() => saveQr(r.id)}>
                      <Download size={14} /> {t('Save QR')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
