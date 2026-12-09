/** Lightweight SVG charts (no external chart library, works offline). */
import React from 'react';

export const PALETTE = ['#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6', '#ec4899', '#14b8a6', '#ef4444', '#64748b', '#0ea5e9', '#a855f7'];

export function DonutChart(props: { data: Array<{ label: string; value: number; color?: string }>; size?: number; centerValue?: React.ReactNode; centerLabel?: string }) {
  const size = props.size || 200;
  const stroke = size * 0.17;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const total = props.data.reduce((s, d) => s + d.value, 0);
  let offset = 0;
  return (
    <svg width={size} height={size} viewBox={'0 0 ' + size + ' ' + size} role="img">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--slate-200)" strokeWidth={stroke} />
      {total > 0 &&
        props.data.map((d, i) => {
          const len = (d.value / total) * c;
          const el = (
            <circle
              key={d.label}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={d.color || PALETTE[i % PALETTE.length]}
              strokeWidth={stroke}
              strokeDasharray={len + ' ' + (c - len)}
              strokeDashoffset={-offset}
              transform={'rotate(-90 ' + size / 2 + ' ' + size / 2 + ')'}
            >
              <title>
                {d.label}: {d.value}
              </title>
            </circle>
          );
          offset += len;
          return el;
        })}
      <text x="50%" y="48%" textAnchor="middle" fontSize={size * 0.15} fontWeight={700} fill="var(--text)">
        {props.centerValue != null ? props.centerValue : total}
      </text>
      {props.centerLabel && (
        <text x="50%" y="62%" textAnchor="middle" fontSize={size * 0.08} fontWeight={600} fill="var(--muted)">
          {props.centerLabel}
        </text>
      )}
    </svg>
  );
}

export function Legend(props: { data: Array<{ label: string; value: React.ReactNode; color?: string }> }) {
  return (
    <div className="chart-legend">
      {props.data.map((d, i) => (
        <div key={d.label} className="legend-row">
          <span className="legend-dot" style={{ background: d.color || PALETTE[i % PALETTE.length] }} />
          <span className="grow">{d.label}</span>
          <strong>{d.value}</strong>
        </div>
      ))}
    </div>
  );
}

export function BarChart(props: { data: Array<{ label: string; value: number }>; height?: number; colors?: string[]; xLabel?: string }) {
  const width = 460;
  const height = props.height || 220;
  const pad = { l: 36, r: 10, t: 22, b: props.xLabel ? 44 : 28 };
  const max = Math.max(1, ...props.data.map((d) => d.value));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step;
  const bw = (width - pad.l - pad.r) / Math.max(1, props.data.length);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(top * t)).filter((v, i, all) => all.indexOf(v) === i);
  const y = (v: number) => pad.t + (height - pad.t - pad.b) * (1 - v / top);
  const colors = props.colors || ['#ef4444', '#f59e0b', '#facc15', '#38bdf8', '#3b82f6', '#8b5cf6'];
  return (
    <svg viewBox={'0 0 ' + width + ' ' + height} width="100%" role="img">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke="var(--slate-200)" />
          <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">
            {t}
          </text>
        </g>
      ))}
      {props.data.map((d, i) => {
        const x = pad.l + i * bw + bw * 0.18;
        const w = bw * 0.64;
        return (
          <g key={d.label}>
            <rect x={x} y={y(d.value)} width={w} height={Math.max(0, y(0) - y(d.value))} rx={4} fill={colors[i % colors.length]} />
            <text x={x + w / 2} y={y(d.value) - 5} textAnchor="middle" fontSize={12} fontWeight={700} fill="var(--text)">
              {d.value}
            </text>
            <text x={x + w / 2} y={height - pad.b + 16} textAnchor="middle" fontSize={11.5} fill="var(--muted)">
              {d.label}
            </text>
          </g>
        );
      })}
      {props.xLabel && (
        <text x={width / 2} y={height - 6} textAnchor="middle" fontSize={12} fill="var(--muted)">
          {props.xLabel}
        </text>
      )}
    </svg>
  );
}

export function LineChart(props: { data: Array<{ label: string; value: number }>; height?: number }) {
  const width = 480;
  const height = props.height || 200;
  const pad = { l: 40, r: 14, t: 14, b: 28 };
  const max = Math.max(1, ...props.data.map((d) => d.value));
  const n = props.data.length;
  const x = (i: number) => pad.l + (n <= 1 ? 0.5 : i / (n - 1)) * (width - pad.l - pad.r);
  const y = (v: number) => pad.t + (height - pad.t - pad.b) * (1 - v / max);
  const points = props.data.map((d, i) => x(i) + ',' + y(d.value)).join(' ');
  const area = n > 0 ? 'M' + x(0) + ',' + y(0) + ' L' + points.split(' ').join(' L') + ' L' + x(n - 1) + ',' + y(0) + ' Z' : '';
  const labelEvery = Math.max(1, Math.ceil(n / 7));
  return (
    <svg viewBox={'0 0 ' + width + ' ' + height} width="100%" role="img">
      <defs>
        <linearGradient id="lc-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {[0, 0.5, 1]
        .map((t) => Math.round(max * t))
        .filter((v, i, all) => all.indexOf(v) === i)
        .map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} stroke="var(--slate-200)" />
            <text x={pad.l - 6} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">
              {v}
            </text>
          </g>
        ))}
      {n > 0 && <path d={area} fill="url(#lc-fill)" />}
      {n > 0 && <polyline points={points} fill="none" stroke="#2563eb" strokeWidth={2.5} />}
      {props.data.map((d, i) => (
        <g key={d.label + i}>
          <circle cx={x(i)} cy={y(d.value)} r={4} fill="#2563eb" />
          {i % labelEvery === 0 && (
            <text x={x(i)} y={height - 8} textAnchor="middle" fontSize={11} fill="var(--muted)">
              {d.label}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}
