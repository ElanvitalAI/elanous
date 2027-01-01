'use client';

// CHART-SAME-IN-APP-AND-TERMINAL — a ```chart block in an answer, drawn in the manner of SheetChart. The numbers, ticks,
// key numbers and labels come from the file the terminal uses; here they only get a place. Every word is a text node.
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { chartFromBlock, chartView, cutLabel, keyNumber, labelPx, labelStep, type ChartKeyTexts, type ChartView } from '@/lib/chat-chart';
import { useWords } from '@/lib/screen-words';
import { usePhoneLook } from '@/lib/phone-look';
import { AnswerArriving } from './ChatDiagram';
import { drawnLook, PHONE_ZOOM, PhoneChartFrame, PhoneColumns } from './PhoneChart';

// The default categorical slots 1-4 (validated in the dataviz palette); one series is SheetChart's blue.
const FILL = ['fill-[#257de0] dark:fill-[#338ced]', 'fill-[#f47230] dark:fill-[#e76624]', 'fill-[#00b894] dark:fill-[#00a888]', 'fill-[#f2a600] dark:fill-[#d28e05]'];
const STROKE = ['stroke-[#257de0] dark:stroke-[#338ced]', 'stroke-[#f47230] dark:stroke-[#e76624]', 'stroke-[#00b894] dark:stroke-[#00a888]', 'stroke-[#f2a600] dark:stroke-[#d28e05]'];
const SWATCH = ['bg-[#257de0] dark:bg-[#338ced]', 'bg-[#f47230] dark:bg-[#e76624]', 'bg-[#00b894] dark:bg-[#00a888]', 'bg-[#f2a600] dark:bg-[#d28e05]'];

/** `code`: the block as code. It is what shows while the answer arrives, and under the line that says what is wrong. */
export function ChatChart({ text, code }: { text: string; code: ReactNode }) {
  const arriving = useContext(AnswerArriving);
  const read = useMemo(() => (arriving ? null : chartFromBlock(text)), [arriving, text]);
  const t = useWords();
  if (!read) return <div data-elanous-chat-chart="waiting">{code}</div>;
  if (!read.ok) {
    return <div data-elanous-chat-chart="wrong">
      <p className="not-prose mb-1 text-xs text-muted-foreground">{`${t('The chart could not be drawn.')} chart: ${read.reason}`}</p>{code}</div>;
  }
  return <Drawn view={chartView(read.chart)} />;
}

function Drawn({ view }: { view: ChartView }) {
  const t = useWords();
  const phone = usePhoneLook();
  const [box, setBox] = useState<HTMLElement | null>(null);
  // Drawn at the width it has, so the text keeps its size on a phone and the labels are thinned instead.
  const [width, setWidth] = useState(560);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!box || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(([entry]) => { if (entry && entry.contentRect.width > 0) setWidth(Math.floor(entry.contentRect.width)); });
    watch.observe(box);
    return () => watch.disconnect();
  }, [box]);

  const keyWords = (k: ChartKeyTexts): string[] => [
    t('max {value} at {at}', { value: k.max, at: k.at }), t('last {value}', { value: k.last }),
    t('min {value}', { value: k.min }), t('mean {value}', { value: k.mean }),
  ];
  const many = view.series.length > 1;
  const count = view.labels.length;
  const said = [view.title, ...view.keys.map((k) => [many ? k.name : '', ...keyWords(k)].filter(Boolean).join(' '))].filter(Boolean).join(' · ');
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step || !count) return;
    e.preventDefault();
    setHover(Math.min(count - 1, Math.max(0, hover === null ? (step > 0 ? 0 : count - 1) : hover + step)));
  };
  const at = hover !== null && hover < count ? hover : null;
  const marks = { view, width, hover: at, setHover, said, onKeyDown };
  const reading = (i: number): string => view.series.map((s) => {
    const v = s.values[i] ?? null;
    return [many ? s.name : '', v === null ? t('no data') : `${keyNumber(v)}${view.unit ? ` ${view.unit}` : ''}`].filter(Boolean).join(' ');
  }).join(' · ');
  if (phone && !view.empty) {
    const drawn = drawnLook(view, width);
    const zoomed = { ...marks, width: Math.round(width / PHONE_ZOOM) };
    return <PhoneChartFrame view={view} plain={!drawn && many ? <p className="mt-1 flex flex-wrap gap-x-4 text-base text-muted-foreground">{view.keys.map((k) => <span key={k.series} className="flex items-center gap-1.5"><span aria-hidden className={`size-2.5 rounded-[3px] ${SWATCH[k.series]}`} />{k.name}</span>)}</p> : undefined}>
      <div ref={setBox} className="w-full min-w-0 overflow-hidden pt-1">{drawn ? <PhoneColumns {...marks} /> : view.form === 'bars' ? <Bars {...zoomed} /> : <Plot {...zoomed} />}</div>
      <p data-elanous-chart-readout="" aria-live="polite" className="m-0 break-words text-base tabular-nums text-muted-foreground empty:hidden">{at !== null && <><strong className="text-foreground">{view.labels[at]}</strong>{` · ${reading(at)}`}</>}</p>
    </PhoneChartFrame>;
  }
  return (
    <figure data-elanous-chat-chart="drawn" data-form={view.form} className="not-prose my-2 w-full min-w-0 rounded-lg border border-border bg-card px-2 py-1.5 text-xs">
      {view.head && <figcaption className="break-words text-xs font-semibold text-foreground">{view.head}</figcaption>}
      {view.keys.map((k) => (
        <p key={k.series} data-elanous-chart-keys="" className="m-0 flex flex-wrap items-center gap-x-3 text-[11px] tabular-nums text-muted-foreground">
          {many && <span className="flex items-center gap-1 text-foreground"><span aria-hidden className={`inline-block h-2 w-2 rounded-sm ${SWATCH[k.series]}`} />{k.name}</span>}
          {keyWords(k).map((words, i) => <span key={i}>{words}</span>)}
        </p>
      ))}
      <div ref={setBox} className="w-full min-w-0 overflow-hidden">
        {view.empty ? <p className="m-0 py-2 text-muted-foreground">{t('no data')}</p> : view.form === 'bars' ? <Bars {...marks} /> : <Plot {...marks} />}
      </div>
      <p data-elanous-chart-readout="" aria-live="polite" className="m-0 min-h-4 break-words text-[11px] tabular-nums text-muted-foreground">
        {at !== null && <><strong className="text-foreground">{view.labels[at]}</strong>{` · ${reading(at)}`}</>}
      </p>
    </figure>
  );
}

interface MarksProps {
  view: ChartView; width: number; hover: number | null; setHover: (i: number | null) => void;
  said: string; onKeyDown: (e: { key: string; preventDefault: () => void }) => void;
}

/** A value's place between the lowest and the highest tick, 0 to 1. Halved first, so the far ends of the number range stay finite. */
const share = (ticks: readonly number[], v: number): number => (v / 2 - ticks[0]! / 2) / (ticks[ticks.length - 1]! / 2 - ticks[0]! / 2 || 1);

/** A gap ends the line; a value with a gap on both sides is a dot (a path of no length with a round end). */
function linePath(values: readonly (number | null)[], x: (i: number) => number, y: (v: number) => number): string {
  return values.map((v, i) => {
    if (v === null) return '';
    const starts = i === 0 || values[i - 1] === null;
    const alone = starts && (values[i + 1] ?? null) === null;
    return `${starts ? 'M' : 'L'}${x(i)},${y(v)}${alone ? ' h0' : ''}`;
  }).join(' ');
}

/** Columns and lines: values up, labels along the bottom. */
function Plot({ view, width, hover, setHover, said, onKeyDown }: MarksProps) {
  const { labels, ticks, series } = view;
  const height = 200; const top = 8; const bottom = 20;
  const left = Math.max(...view.tickTexts.map(labelPx)) + 8;
  const right = Math.min(40, Math.max(...labels.map(labelPx)) / 2);
  const slot = Math.max(0, width - left - right) / (labels.length || 1);
  const x = (i: number) => left + (i + 0.5) * slot;
  const y = (v: number) => top + (1 - share(ticks, v)) * (height - top - bottom);
  const gap = 2;
  const bar = Math.min(24, (slot * 0.8 - gap * (series.length - 1)) / series.length);
  // More values than the width holds as columns: a line, as the terminal does.
  const line = view.form === 'line' || bar < 2;
  const group = series.length * bar + (series.length - 1) * gap;
  const zero = y(0);
  const step = labelStep(labels, slot);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={said} tabIndex={0} onKeyDown={onKeyDown}
      onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)} className="block text-[11px]">
      {ticks.map((tick, i) => (
        <g key={tick}>
          <line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} className="stroke-border" strokeWidth={1} />
          <text data-elanous-chart-tick="" x={left - 6} y={y(tick) + 3} textAnchor="end" className="fill-muted-foreground">{view.tickTexts[i]}</text>
        </g>
      ))}
      {labels.map((label, i) => i % step === 0 && (
        <text key={i} data-elanous-chart-label="" x={x(i)} y={height - 6} textAnchor="middle" className="fill-muted-foreground">
          {cutLabel(label, Math.max(12, step * slot - 4))}<title>{label}</title>
        </text>
      ))}
      {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={top} y2={height - bottom} className="stroke-muted-foreground" strokeWidth={1} />}
      {series.map((s, n) => {
        if (line) {
          return <path key={n} data-elanous-chart-mark="" d={linePath(s.values, x, y)} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={STROKE[n]} />;
        }
        return s.values.map((v, i) => {
          if (v === null) return null;
          const tall = Math.abs(y(v) - zero);
          const r = Math.min(4, tall, bar / 2);
          const up = v >= 0 ? -1 : 1;
          const from = x(i) - group / 2 + n * (bar + gap);
          // Square at the baseline, round at the data end.
          const d = `M${from},${zero} v${up * (tall - r)} q0,${up * r} ${r},${up * r} h${bar - 2 * r} q${r},0 ${r},${-up * r} v${-up * (tall - r)} z`;
          return <path key={`${n}-${i}`} data-elanous-chart-mark="" d={d} className={`${FILL[n]} ${hover === i ? 'opacity-80' : ''}`} />;
        });
      })}
      {line && hover !== null && series.map((s, n) => s.values[hover] != null && (
        <circle key={n} cx={x(hover)} cy={y(s.values[hover]!)} r={4} strokeWidth={2} className={`${FILL[n]} stroke-background`} />
      ))}
      {labels.map((_, i) => <rect key={i} x={left + i * slot} y={0} width={slot} height={height} fill="transparent" onPointerEnter={() => setHover(i)} />)}
    </svg>
  );
}

/** Names down the side, one bar each with its value at the tip. */
function Bars({ view, width, hover, setHover, said, onKeyDown }: MarksProps) {
  const { labels, ticks } = view;
  const values = view.series[0]!.values;
  const row = 22; const bar = 14;
  const name = Math.min(Math.max(...labels.map(labelPx)), width / 3) + 8;
  const value = Math.max(...values.map((v) => labelPx(v === null ? '' : keyNumber(v)))) + 8;
  const under = ticks[0]! < 0 ? value : 0;
  const x = (v: number) => name + under + share(ticks, v) * Math.max(0, width - name - under - value);
  const zero = x(0);
  const height = labels.length * row;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={said} tabIndex={0} onKeyDown={onKeyDown}
      onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)} className="block text-[11px]">
      <line x1={zero} x2={zero} y1={0} y2={height} className="stroke-border" strokeWidth={1} />
      {labels.map((label, i) => {
        const v = values[i] ?? null;
        const y = i * row + (row - bar) / 2;
        const end = v === null ? zero : x(v);
        const wide = Math.abs(end - zero);
        const r = Math.min(4, wide);
        const way = v !== null && v < 0 ? -1 : 1;
        const d = `M${zero},${y} h${way * (wide - r)} q${way * r},0 ${way * r},${r} v${bar - 2 * r} q0,${r} ${-way * r},${r} h${-way * (wide - r)} z`;
        return (
          <g key={i} onPointerEnter={() => setHover(i)}>
            <rect x={0} y={i * row} width={width} height={row} fill="transparent" />
            <text data-elanous-chart-label="" x={name - 6} y={y + bar - 3} textAnchor="end" className="fill-foreground">{cutLabel(label, name - 8)}<title>{label}</title></text>
            {wide > 0 && <path data-elanous-chart-mark="" d={d} className={`${FILL[0]} ${hover === i ? 'opacity-80' : ''}`} />}
            {v !== null && <text x={end + way * 4} y={y + bar - 3} textAnchor={way > 0 ? 'start' : 'end'} className="fill-muted-foreground tabular-nums">{keyNumber(v)}</text>}
          </g>
        );
      })}
    </svg>
  );
}
