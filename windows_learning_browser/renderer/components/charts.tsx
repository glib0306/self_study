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

export function LineChart(props: { data: Array<{ label: string; value: number }>; height?: number; min?: number; showValues?: boolean }) {
  const width = 480;
  const height = props.height || 200;
  const pad = { l: 40, r: 14, t: props.showValues ? 22 : 14, b: 28 };
  const lo = props.min != null ? Math.min(props.min, ...props.data.map((d) => d.value)) : 0;
  const rawMax = Math.max(lo + 1, ...props.data.map((d) => d.value));
  const max = props.min != null ? lo + Math.ceil((rawMax - lo) / 50) * 50 || lo + 50 : rawMax;
  const n = props.data.length;
  const x = (i: number) => pad.l + (n <= 1 ? 0.5 : i / (n - 1)) * (width - pad.l - pad.r);
  const y = (v: number) => pad.t + (height - pad.t - pad.b) * (1 - (v - lo) / (max - lo));
  const points = props.data.map((d, i) => x(i) + ',' + y(d.value)).join(' ');
  const area = n > 0 ? 'M' + x(0) + ',' + y(lo) + ' L' + points.split(' ').join(' L') + ' L' + x(n - 1) + ',' + y(lo) + ' Z' : '';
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
        .map((t) => Math.round(lo + (max - lo) * t))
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
          {props.showValues && (i === n - 1 || i === 0 || n <= 8) && (
            <text x={x(i)} y={y(d.value) - 9} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--text)">
              {d.value}
            </text>
          )}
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

/** Radar (spider) chart for ability analysis; values are percentages 0..100. */
export function RadarChart(props: { data: Array<{ label: string; value: number }>; size?: number }) {
  const size = props.size || 280;
  const cx = size / 2;
  const cy = size / 2 + 4;
  const r = size * 0.32;
  const n = Math.max(3, props.data.length);
  const items = props.data.length >= 3 ? props.data : props.data.concat(Array.from({ length: 3 - props.data.length }, (_, i) => ({ label: '', value: 0, key: i } as { label: string; value: number })));
  const pt = (i: number, v: number) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
    return [cx + Math.cos(a) * r * (v / 100), cy + Math.sin(a) * r * (v / 100)];
  };
  const poly = (v: number) => items.map((_, i) => pt(i, v).join(',')).join(' ');
  const shape = items.map((d, i) => pt(i, Math.max(0, Math.min(100, d.value))).join(',')).join(' ');
  return (
    <svg viewBox={'-80 0 ' + (size + 160) + ' ' + (size + 8)} width="100%" style={{ maxWidth: size + 220 }} role="img">
      {[20, 40, 60, 80, 100].map((v) => (
        <polygon key={v} points={poly(v)} fill="none" stroke="var(--slate-200)" />
      ))}
      {items.map((_, i) => {
        const [x2, y2] = pt(i, 100);
        return <line key={i} x1={cx} y1={cy} x2={x2} y2={y2} stroke="var(--slate-200)" />;
      })}
      <polygon points={shape} fill="rgba(59,130,246,0.25)" stroke="#2563eb" strokeWidth={2} />
      {items.map((d, i) => {
        const [px, py] = pt(i, Math.max(0, Math.min(100, d.value)));
        const [lx, ly] = pt(i, 128);
        return (
          <g key={'p' + i}>
            {d.label && <circle cx={px} cy={py} r={3.5} fill="#2563eb" />}
            {d.label && (
              <text x={lx} y={ly} textAnchor={Math.abs(lx - cx) < 8 ? 'middle' : lx > cx ? 'start' : 'end'} dominantBaseline="middle" fontSize={11.5} fontWeight={600} fill="var(--text)">
                {d.label}
                <tspan x={lx} dy={14} fontWeight={700} fill="#2563eb">
                  {Math.round(d.value)}%
                </tspan>
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
