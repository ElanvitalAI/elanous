'use client';

// PHONE-APP-B — the frame of a chart at phone width: its name and unit, the marks, and two buttons: the same numbers as a table, and
// send them. Up to two series of columns get the drawn look; anything else is the chart of the desktop with letters a hand can read.
import { useState, type ReactNode } from 'react';
import { ChartColumn, Share, Table2 } from 'lucide-react';
import { labelPx, labelStep, keyNumber, type ChartView } from '@/lib/chat-chart';
import { sendWords } from '@/lib/phone-look';
import { useWords } from '@/lib/screen-words';

/** The desktop chart writes at 11 px; drawn in a narrower box it comes out at 16. */
export const PHONE_ZOOM = 1.36;
const LETTER = 16 / 11;
const HEIGHT = 150, TOP = 24, BOTTOM = 28, GAP = 4;

/** The last series is the one the answer is about: dark; the one before it is light. */
const FILL = ['fill-[#1d2751] dark:fill-[#8ea2e8]', 'fill-[#b9c4e4] dark:fill-[#46527f]'];
const SWATCH = ['bg-[#1d2751] dark:bg-[#8ea2e8]', 'bg-[#b9c4e4] dark:bg-[#46527f]'];

export interface PhoneMarks { view: ChartView; width: number; hover: number | null; setHover: (i: number | null) => void; said: string; onKeyDown: (e: { key: string; preventDefault: () => void }) => void }

const barWidth = (view: ChartView, width: number): number => Math.min(19, ((width / view.labels.length) * 0.8 - GAP * (view.series.length - 1)) / view.series.length);
/** Columns from a base line at zero, at most two series, wide enough to press. */
export function drawnLook(view: ChartView, width: number): boolean {
  return view.form !== 'line' && view.form !== 'bars' && view.series.length <= 2 && barWidth(view, width) >= 6
    && view.series.every((one) => one.values.every((v) => v === null || v >= 0));
}

export function PhoneColumns({ view, width, hover, setHover, said, onKeyDown }: PhoneMarks) {
  const { labels, series } = view;
  const slot = width / labels.length, bar = barWidth(view, width), group = series.length * bar + (series.length - 1) * GAP;
  const main = series[series.length - 1]!.values;
  const top = Math.max(...series.flatMap((one) => one.values.map((v) => v ?? 0))) || 1;
  const best = main.reduce<number | null>((at, v, i) => (v !== null && (at === null || v > main[at]!) ? i : at), null);
  const base = HEIGHT - BOTTOM;
  const tall = (v: number): number => (v / top) * (base - TOP);
  const step = labelStep(labels, slot / LETTER);
  const marked = hover ?? best;
  // The name of the marked column is always written: the thinned names next to it make room.
  const near = marked === null || marked % step === 0 ? [] : [Math.floor(marked / step) * step, Math.ceil(marked / step) * step];
  const inside = (x: number, text: string): number => { const half = (labelPx(text) * LETTER) / 2; return Math.min(width - half, Math.max(half, x)); };
  return <svg viewBox={`0 0 ${width} ${HEIGHT}`} width="100%" role="img" aria-label={said} tabIndex={0} onKeyDown={onKeyDown}
    onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)} className="block text-lg">
    <line x1={0} x2={width} y1={base} y2={base} className="stroke-border" strokeWidth={1} />
    {series.map((one, n) => one.values.map((v, i) => {
      if (v === null || v === 0) return null;
      const high = tall(v), r = Math.min(4, high, bar / 2);
      const x = (i + 0.5) * slot - group / 2 + n * (bar + GAP);
      return <path key={`${n}-${i}`} data-elanous-chart-mark="" className={FILL[series.length - 1 - n]}
        d={`M${x},${base} v${-(high - r)} q0,${-r} ${r},${-r} h${bar - 2 * r} q${r},0 ${r},${r} v${high - r} z`} />;
    }))}
    {labels.map((label, i) => (i === marked || (i % step === 0 && !near.includes(i))) && <text key={i} data-elanous-chart-label="" x={inside((i + 0.5) * slot, label)} y={HEIGHT - 6} textAnchor="middle"
      className={i === marked ? 'fill-foreground font-semibold' : 'fill-muted-foreground'}>{label}</text>)}
    {marked !== null && main[marked] != null && (() => {
      const text = keyNumber(main[marked]!);
      return <text data-elanous-chart-best="" x={inside((marked + 0.5) * slot - group / 2 + (series.length - 1) * (bar + GAP) + bar / 2, text)} y={base - tall(main[marked]!) - 7} textAnchor="middle" className="fill-foreground font-semibold">{text}</text>;
    })()}
    {labels.map((_, i) => <rect key={i} x={i * slot} y={0} width={slot} height={HEIGHT} fill="transparent" onPointerEnter={() => setHover(i)} />)}
  </svg>;
}

/** The numbers as rows, for the table and for another app. */
export function chartRows(view: ChartView): string[][] {
  const head = ['', ...view.series.map((one, n) => one.name || (view.series.length > 1 ? `${n + 1}` : view.unit || view.title))];
  return [head, ...view.labels.map((label, i) => [label, ...view.series.map((one) => { const v = one.values[i] ?? null; return v === null ? '–' : keyNumber(v); })])];
}
export function chartWords(view: ChartView): string {
  return [[view.title, view.unit && `(${view.unit})`].filter(Boolean).join(' '), ...chartRows(view).map((row) => row.join('\t'))].filter((line) => line.trim()).join('\n');
}

const BUTTON = 'inline-flex h-11 items-center gap-2 rounded-full border border-border bg-card px-4 text-base text-foreground';

export function PhoneChartFrame({ view, plain, children }: { view: ChartView; /** Drawn as on the desktop, with its own colours and key. */ plain: ReactNode; children: ReactNode }) {
  const t = useWords();
  const [table, setTable] = useState(false);
  const [sent, setSent] = useState('');
  const rows = chartRows(view);
  const send = async (): Promise<void> => { const how = await sendWords(chartWords(view)); setSent(how === 'copied' ? t('Copied. Paste it where you need it.') : how === 'failed' ? t('That did not work. Try again.') : ''); };
  return <figure data-elanous-chat-chart="drawn" data-form={view.form} data-phone-chart className="not-prose my-3 w-full min-w-0">
    <div className="rounded-xl border border-border bg-card px-4 pb-2 pt-3.5">
      <figcaption className="flex items-baseline justify-between gap-3">
        <strong className="min-w-0 break-words text-lg font-semibold leading-6">{view.title || view.series[0]?.name}</strong>
        {view.unit && <span className="shrink-0 text-base text-muted-foreground">{view.unit}</span>}
      </figcaption>
      {table ? <table className="my-2 w-full text-base tabular-nums"><thead><tr className="border-b border-border">{rows[0]!.map((cell, i) => <th key={i} scope="col" className={`py-1.5 font-medium text-muted-foreground ${i ? 'pl-3 text-right' : 'text-left'}`}>{cell}</th>)}</tr></thead>
        <tbody>{rows.slice(1).map((row, r) => <tr key={r} className="border-b border-border last:border-0">{row.map((cell, i) => (i ? <td key={i} className="py-1.5 pl-3 text-right">{cell}</td> : <th key={i} scope="row" className="py-1.5 text-left font-normal">{cell}</th>))}</tr>)}</tbody></table>
        : <>{plain ?? (view.series.length > 1 && <p className="mt-1 flex flex-wrap gap-x-4 text-base text-muted-foreground">
          {view.series.map((one, n) => <span key={n} className="flex items-center gap-1.5"><span aria-hidden className={`size-2.5 rounded-[3px] ${SWATCH[view.series.length - 1 - n]}`} />{one.name || n + 1}</span>).reverse()}
        </p>)}{children}</>}
    </div>
    <div className="mt-2.5 flex flex-wrap items-center gap-2">
      <button type="button" data-elanous-chart-table aria-pressed={table} onClick={() => setTable(!table)} className={BUTTON}>{table ? <ChartColumn className="size-5" aria-hidden /> : <Table2 className="size-5" aria-hidden />}{t(table ? 'See the chart' : 'See as a table')}</button>
      <button type="button" data-elanous-chart-send onClick={() => void send()} className={BUTTON}><Share className="size-5" aria-hidden />{t('Send')}</button>
      {sent && <span role="status" className="text-base text-muted-foreground">{sent}</span>}
    </div>
  </figure>;
}
