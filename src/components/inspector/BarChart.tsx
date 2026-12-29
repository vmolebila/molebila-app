export interface Bar {
  label: string;
  value: number;
  title: string;
}

/** Vertical SVG bar chart. Each bar is a button (click or Enter/Space). */
export function TrendChart({ bars, onSelect }: { bars: Bar[]; onSelect: (i: number) => void }) {
  const W = 700;
  const H = 240;
  const pad = { l: 44, r: 12, t: 16, b: 32 };
  const max = Math.max(1, ...bars.map((b) => b.value));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const slot = iw / Math.max(1, bars.length);
  const bw = Math.min(56, slot * 0.6);
  const y = (v: number) => pad.t + ih - (v / top) * ih;
  const ticks: number[] = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="group" aria-label="Error count per day" data-testid="trend-chart">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="rgb(var(--c-outline-variant))" strokeWidth="1" />
          <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="rgb(var(--c-on-surface-variant))">
            {t}
          </text>
        </g>
      ))}
      {bars.map((b, i) => {
        const x = pad.l + slot * i + (slot - bw) / 2;
        const h = Math.max(b.value > 0 ? 2 : 0, ih - (y(b.value) - pad.t));
        return (
          <g
            key={i}
            role="button"
            tabIndex={0}
            aria-label={b.title}
            data-testid="trend-bar"
            className="cursor-pointer outline-none [&:focus-visible>rect.bar]:stroke-[rgb(var(--c-on-surface))] [&:hover>rect.bar]:opacity-80"
            onClick={() => onSelect(i)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect(i);
              }
            }}
          >
            <title>{b.title}</title>
            {/* full-height hit area so tiny bars are clickable */}
            <rect x={pad.l + slot * i} y={pad.t} width={slot} height={ih} fill="transparent" />
            <rect className="bar" x={x} y={pad.t + ih - h} width={bw} height={h} rx="2" fill="rgb(var(--c-accent))" strokeWidth="1.5" stroke="transparent" />
            <text x={x + bw / 2} y={pad.t + ih - h - 4} textAnchor="middle" fontSize="10" fill="rgb(var(--c-on-surface))">
              {b.value > 0 ? b.value : ''}
            </text>
            <text x={pad.l + slot * i + slot / 2} y={H - 10} textAnchor="middle" fontSize="10" fill="rgb(var(--c-on-surface-variant))">
              {b.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function niceStep(max: number): number {
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return Math.max(1, m * mag);
  return Math.max(1, mag * 10);
}

/** Horizontal bars, one button per row. */
export function HBars({ rows, onSelect, name = 'group' }: { rows: Bar[]; onSelect: (i: number) => void; name?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-1" data-testid={`${name}-chart`}>
      {rows.map((r, i) => (
        <li key={i}>
          <button
            type="button"
            title={r.title}
            onClick={() => onSelect(i)}
            data-testid={`${name}-bar`}
            className="group relative block w-full overflow-hidden rounded-[10px] border border-pm-border text-left hover:border-pm-orange focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pm-orange"
          >
            <span className="absolute inset-y-0 left-0 bg-pm-orange/25 group-hover:bg-pm-orange/40" style={{ width: `${(r.value / max) * 100}%` }} />
            <span className="relative flex items-center gap-3 px-2 py-1.5 text-xs">
              <span className="min-w-0 flex-1 truncate font-mono">{r.label}</span>
              <span className="shrink-0 font-semibold tabular-nums">{r.value}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
