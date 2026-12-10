/**
 * Learning score card in the sidebar: always visible, it shows the signed-in
 * student's current score with a level bar (0-1000), a short "+N"/"-N" flash
 * when the score changes, and a red locked state at 0 or less.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Lock, Sparkles, TrendingDown, TrendingUp } from 'lucide-react';
import { ScoreStatus } from '../../shared/browser';
import { api } from '../lib/api';
import { useApp } from '../lib/app';

const SCORE_MAX = 1000;

function level(score: number, locked: boolean): { key: string; label: string } {
  if (locked || score <= 0) return { key: 'locked', label: 'Locked' };
  if (score < 200) return { key: 'low', label: 'Low' };
  if (score < 500) return { key: 'mid', label: 'Building' };
  if (score < 800) return { key: 'good', label: 'Good' };
  return { key: 'top', label: 'Excellent' };
}

/** Counts from the previous value to the new one in about half a second. */
function useCountUp(target: number): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    if (start === target) return;
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 550);
      const eased = 1 - Math.pow(1 - k, 3);
      setShown(Math.round(start + (target - start) * eased));
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      from.current = target;
    };
  }, [target]);
  return shown;
}

export function ScoreBadge() {
  const app = useApp();
  const t = app.t;
  const [status, setStatus] = useState<ScoreStatus | null>(null);
  const [delta, setDelta] = useState<{ n: number; key: number } | null>(null);
  const last = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api.score
        .status()
        .then((s) => {
          if (!alive) return;
          if (last.current !== null && s.score !== last.current) setDelta({ n: s.score - last.current, key: Date.now() });
          last.current = s.score;
          setStatus(s);
        })
        .catch(() => undefined);
    load();
    const timer = window.setInterval(load, 3000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [app.version, app.page, app.navCount]);

  useEffect(() => {
    if (!delta) return;
    const h = window.setTimeout(() => setDelta(null), 2200);
    return () => window.clearTimeout(h);
  }, [delta]);

  const score = status ? status.score : 0;
  const shown = useCountUp(score);
  if (!status) return null;
  const lv = level(score, status.blocked);
  const pct = Math.max(0, Math.min(100, (score / SCORE_MAX) * 100));
  return (
    <button
      type="button"
      className={'score-badge lv-' + lv.key}
      onClick={() => app.navigate('results')}
      title={t('Learning score') + ': ' + score + ' / ' + SCORE_MAX}
      data-testid="score-badge"
    >
      <div className="sb-top">
        <span className="sb-icon">{lv.key === 'locked' ? <Lock size={15} /> : <Sparkles size={15} />}</span>
        <span className="sb-caption">{t('Learning score')}</span>
      </div>
      <div className="sb-value">
        <span className="sb-number" data-testid="score-badge-value">
          {shown}
        </span>
        <span className="sb-unit">{t('pts')}</span>
        <span className="sb-level">{t(lv.label)}</span>
        {delta && (
          <span key={delta.key} className={'sb-delta ' + (delta.n > 0 ? 'up' : 'down')}>
            {delta.n > 0 ? <TrendingUp size={13} /> : <TrendingDown size={13} />}
            {(delta.n > 0 ? '+' : '') + delta.n}
          </span>
        )}
      </div>
      <div className="sb-bar">
        <div className="sb-fill" style={{ width: pct + '%' }} />
      </div>
    </button>
  );
}
