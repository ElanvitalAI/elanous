'use client';

// DESKTOP-CHAT-RICH-WIDGETS round 2 — a sheet's number column as a chart, drawn from the rows the sheet shows (search and
// edits included). One series, so no legend: the title names the column. Bars for labelled rows (≤24px, 4px rounded end,
// square at the baseline, value at the tip); a line over a date column (2px line, 10% wash, end dot with a 2px surface
// ring, value at the end). Hairline solid grid, clean ticks, hover/focus readout. The sheet below is the table view.

import { useMemo, useState, type PointerEvent } from 'react';
import { chartPlan, compactNumber, formatSum, niceTicks, type ChartPoint, type Sheet } from '@/lib/rich-widgets';

// Default palette, sequential/single-series slot 1 (blue): light #257de0 · dark #338ced (validated in the dataviz palette).
const MARK = 'fill-[#257de0] dark:fill-[#338ced]';
const STROKE = 'stroke-[#257de0] dark:stroke-[#338ced]';
const SURFACE_RING = 'stroke-background';

export function SheetChart({ sheet, rows, valueColumn, big }: { sheet: Sheet; rows: string[][]; valueColumn: number; big: boolean }) {
  const plan = useMemo(() => chartPlan(sheet, rows, valueColumn), [sheet, rows, valueColumn]);
  const [hover, setHover] = useState<number | null>(null);
  if (!plan) return <div data-elanous-sheet-chart="empty" className="px-2 py-1 text-[11px] text-muted-foreground">No numbers to chart.</div>;
  const title = sheet.columns[valueColumn]!.name;
  const by = plan.labelColumn === null ? 'row' : sheet.columns[plan.labelColumn]!.name;
  const point = hover === null ? null : plan.points[hover] ?? null;
  return (
    <figure data-elanous-sheet-chart={plan.kind} className="m-0 border-b border-border px-2 py-1.5">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2 text-[11px]">
        <span className="font-semibold text-foreground">{`${title} by ${by}`}</span>
        <span data-elanous-sheet-chart-readout="" aria-live="polite" className="text-muted-foreground">
          {point ? <><strong className="text-foreground">{formatSum(point.value)}</strong>{` · ${point.label}`}</> : (
            [plan.cut && `first ${plan.points.length} rows`, plan.skipped > 0 && `${plan.skipped} without a number left out`].filter(Boolean).join(' · ')
          )}
        </span>
      </figcaption>
      {plan.kind === 'bar'
        ? <Bars points={plan.points} big={big} hover={hover} setHover={setHover} />
        : <Line points={plan.points} big={big} hover={hover} setHover={setHover} />}
    </figure>
  );
}

interface MarksProps { points: ChartPoint[]; big: boolean; hover: number | null; setHover: (i: number | null) => void }

const ROW = 22;
const BAR = 14;

function Bars({ points, big, hover, setHover }: MarksProps) {
  const width = big ? 960 : 560;
  const labelW = big ? 200 : 130;
  const valueW = 64;
  const top = 18;
  const values = points.map((p) => p.value);
  const ticks = niceTicks(Math.min(...values), Math.max(...values));
  const lo = ticks[0]!; const hi = ticks[ticks.length - 1]!;
  const plotW = width - labelW - valueW;
  const x = (v: number) => labelW + ((v - lo) / (hi - lo || 1)) * plotW;
  const height = top + points.length * ROW + 4;
  const zero = x(0);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label="Bar chart" className="block max-h-[28rem] text-[11px]" onPointerLeave={() => setHover(null)}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={top - 4} y2={height - 4} className="stroke-border" strokeWidth={1} />
          <text x={x(t)} y={top - 8} textAnchor="middle" className="fill-muted-foreground">{compactNumber(t)}</text>
        </g>
      ))}
      {points.map((p, i) => {
        const y = top + i * ROW + (ROW - BAR) / 2;
        const end = x(p.value);
        const w = Math.abs(end - zero);
        const r = Math.min(4, w);
        const right = p.value >= 0;
        // Square at the baseline, 4px round at the data end.
        const d = right
          ? `M${zero},${y} h${w - r} a${r},${r} 0 0 1 ${r},${r} v${BAR - 2 * r} a${r},${r} 0 0 1 ${-r},${r} h${-(w - r)} z`
          : `M${zero},${y} h${-(w - r)} a${r},${r} 0 0 0 ${-r},${r} v${BAR - 2 * r} a${r},${r} 0 0 0 ${r},${r} h${w - r} z`;
        return (
          <g key={i} data-elanous-sheet-bar={p.label} tabIndex={0} onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
            className="outline-none">
            <rect x={0} y={top + i * ROW} width={width} height={ROW} fill="transparent" />
            <text x={labelW - 6} y={y + BAR - 3} textAnchor="end" className="fill-foreground">{p.label.length > 26 ? `${p.label.slice(0, 25)}…` : p.label}</text>
            {w > 0 && <path d={d} className={`${MARK} ${hover === i ? 'opacity-80' : ''}`} />}
            <text x={right ? end + 4 : end - 4} y={y + BAR - 3} textAnchor={right ? 'start' : 'end'} className="fill-muted-foreground tabular-nums">{compactNumber(p.value)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Line({ points, big, hover, setHover }: MarksProps) {
  const width = big ? 960 : 560;
  const height = big ? 260 : 180;
  const left = 44; const right = 56; const top = 10; const bottom = 22;
  const values = points.map((p) => p.value);
  const ticks = niceTicks(Math.min(...values), Math.max(...values));
  const lo = ticks[0]!; const hi = ticks[ticks.length - 1]!;
  const times = points.map((p) => Date.parse(p.label));
  const timed = times.every((t) => Number.isFinite(t)) && times[times.length - 1]! > times[0]!;
  const xs = points.map((_, i) => timed
    ? left + ((times[i]! - times[0]!) / (times[times.length - 1]! - times[0]!)) * (width - left - right)
    : left + (points.length === 1 ? 0 : (i / (points.length - 1)) * (width - left - right)));
  const y = (v: number) => top + (1 - (v - lo) / (hi - lo || 1)) * (height - top - bottom);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${xs[i]},${y(p.value)}`).join(' ');
  const area = `${line} L${xs[xs.length - 1]},${y(Math.max(lo, 0))} L${xs[0]},${y(Math.max(lo, 0))} Z`;
  const last = points.length - 1;
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const px = ((e.clientX - box.left) / box.width) * width;
    let best = 0;
    xs.forEach((xv, i) => { if (Math.abs(xv - px) < Math.abs(xs[best]! - px)) best = i; });
    setHover(best);
  };
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label="Line chart" tabIndex={0} className="block text-[11px] outline-none"
      onPointerMove={onMove} onPointerLeave={() => setHover(null)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') setHover(Math.min(last, (hover ?? -1) + 1));
        if (e.key === 'ArrowLeft') setHover(Math.max(0, (hover ?? last + 1) - 1));
      }}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} className="stroke-border" strokeWidth={1} />
          <text x={left - 6} y={y(t) + 3} textAnchor="end" className="fill-muted-foreground">{compactNumber(t)}</text>
        </g>
      ))}
      <text x={xs[0]} y={height - 6} className="fill-muted-foreground">{points[0]!.label}</text>
      {last > 0 && <text x={xs[last]} y={height - 6} textAnchor="end" className="fill-muted-foreground">{points[last]!.label}</text>}
      <path d={area} className={`${MARK} opacity-10`} />
      <path d={line} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={STROKE} />
      <circle cx={xs[last]} cy={y(points[last]!.value)} r={4} strokeWidth={2} className={`${MARK} ${SURFACE_RING}`} />
      <text x={xs[last]! + 8} y={y(points[last]!.value) + 3} className="fill-foreground tabular-nums">{compactNumber(points[last]!.value)}</text>
      {hover !== null && points[hover] && (
        <g data-elanous-sheet-crosshair="">
          <line x1={xs[hover]} x2={xs[hover]} y1={top} y2={height - bottom} className="stroke-muted-foreground" strokeWidth={1} />
          <circle cx={xs[hover]} cy={y(points[hover]!.value)} r={4} strokeWidth={2} className={`${MARK} ${SURFACE_RING}`} />
        </g>
      )}
    </svg>
  );
}
