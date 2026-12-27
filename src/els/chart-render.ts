/**
 * `chart@1` drawn in terminal cells. One function for an answer's ```chart block and the YAML primitive `chart`.
 * Rows are plain text (painters are the identity by default) and never wider than `w`; they are not padded.
 */
import { axisNumber, chartKeys, chartLabels, chartRange, chartTicks, thinLabels, type Chart, type ChartKeys } from '../ui/chart-spec.js';

export interface ChartPaint {
  readonly bar: (text: string, series: number) => string;
  readonly dim: (text: string) => string;
  readonly bold: (text: string) => string;
  readonly key: (text: string) => string;
}

const same = (text: string): string => text;
const PLAIN: ChartPaint = { bar: same, dim: same, bold: same, key: same };

const EIGHTHS_UP = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;
const EIGHTHS_RIGHT = ['▏', '▎', '▍', '▌', '▋', '▊', '▉', '█'] as const;
const BRAILLE_BITS = [[0x1, 0x2, 0x4, 0x40], [0x8, 0x10, 0x20, 0x80]] as const;
const GRID = '⠉';
/** Under this width only the two text rows are drawn. */
const PLOT_MIN_WIDTH = 24; // not-policy: chart@1 format bound
/** A column (with its gap) is never wider than this. */
const SLOT_MAX = 20; // not-policy: chart@1 format bound

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const width = (text: string): number => Bun.stringWidth(text);

/** Cut to `cells` with «…». */
function cut(text: string, cells: number): string {
  if (width(text) <= cells) return text;
  if (cells <= 0) return '';
  let out = '';
  let used = 0;
  for (const { segment } of GRAPHEMES.segment(text)) {
    const n = width(segment);
    if (used + n > cells - 1) break;
    out += segment;
    used += n;
  }
  return `${out}…`;
}

function head(chart: Chart, w: number, paint: ChartPaint): string {
  const only = chart.series.length === 1 ? chart.series[0]!.name : '';
  const unit = chart.unit ? `(${chart.unit})` : '';
  const parts = [chart.title ?? '', [only, unit].filter(Boolean).join(' '), chart.form === 'bars' ? '' : chartRange(chart)];
  const kept = parts.map((text, i) => ({ text, title: i === 0 && Boolean(chart.title) })).filter((p) => p.text);
  while (kept.length > 1 && width(kept.map((p) => p.text).join(' · ')) > w) kept.pop();
  if (kept.length === 0) return '';
  if (kept.length === 1) return kept[0]!.title ? paint.bold(cut(kept[0]!.text, w)) : cut(kept[0]!.text, w);
  return kept.map((p) => (p.title ? paint.bold(p.text) : p.text)).join(paint.dim(' · '));
}

/** A number written in full, as a key number. */
function full(n: number, decimals?: number): string {
  if (Math.abs(n) >= 1e15) return n.toExponential(2).replace('e+', 'e');
  return n.toLocaleString('en-US', decimals === undefined
    ? { maximumFractionDigits: 10 }
    : { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function keyRow(chart: Chart, keys: ChartKeys, labels: readonly string[], series: number, indent: number, w: number, paint: ChartPaint): string {
  if (keys.max === null) return '';
  const items = [
    `max ${full(keys.max)} at ${labels[keys.maxIndex!]}`,
    `last ${full(keys.last!)}`,
    `min ${full(keys.min!)}`,
    `mean ${full(keys.mean!, keys.meanDecimals)}`,
  ];
  const marked = chart.series.length > 1;
  const name = marked ? cut(keys.name || `${series + 1}`, Math.max(1, Math.floor(w / 3))) : '';
  const front = marked ? `■ ${name}  ` : '';
  const room = w - indent - width(front);
  while (items.length > 1 && width(items.join('  ')) > room) items.pop();
  const text = cut(items.join('  '), room);
  if (!text) return cut(`${' '.repeat(indent)}${front}`.trimEnd(), w);
  return `${' '.repeat(indent)}${marked ? `${paint.bar('■', series)} ${name}  ` : ''}${paint.key(text)}`;
}

/** One cell of the plot: its character and the series that drew it (-1 = axis or grid). */
interface Cell { ch: string; series: number }

function paintCells(cells: readonly Cell[], paint: ChartPaint): string {
  let end = cells.length;
  while (end > 0 && cells[end - 1]!.ch === ' ') end -= 1;
  let out = '';
  for (let i = 0; i < end;) {
    const series = cells[i]!.series;
    let run = '';
    while (i < end && cells[i]!.series === series) run += cells[i++]!.ch;
    out += series >= 0 ? paint.bar(run, series) : run.trim() ? paint.dim(run) : run;
  }
  return out;
}

/** The labels under the plot, at the cell each value is drawn in; a label that would touch the one before is left out. */
function labelRow(labels: readonly string[], centres: (i: number, cells: number) => number, step: number, room: number, w: number): string {
  let out = '';
  let used = 0;
  for (let i = 0; i < labels.length; i += step) {
    const text = cut(labels[i]!, room);
    const n = width(text);
    const start = Math.max(0, Math.min(centres(i, n), w - n));
    if (!text || (out && start <= used)) continue;
    out += ' '.repeat(start - used) + text;
    used = start + n;
  }
  return out;
}

function barRows(chart: Chart, labels: readonly string[], w: number, paint: ChartPaint): { indent: number; rows: string[] } {
  const values = chart.series[0]!.values;
  const nameWidth = Math.min(Math.max(...labels.map(width)), Math.floor(w / 3));
  const texts = values.map((v) => (v === null ? '—' : full(v)));
  const room = w - nameWidth - 2 - Math.max(...texts.map(width));
  const top = Math.max(0, ...values.map((v) => Math.abs(v ?? 0)));
  const rows = values.map((v, i) => {
    const name = cut(labels[i]!, nameWidth);
    let bar = '';
    if (v !== null && v !== 0 && top > 0 && room > 0) {
      const eighths = Math.max(1, Math.round((Math.abs(v) / top) * room * 8));
      // A negative value has its own shade, so it is never read as a positive one.
      bar = v < 0 ? '▒'.repeat(Math.max(1, Math.round(eighths / 8)))
        : '█'.repeat(Math.floor(eighths / 8)) + (eighths % 8 ? EIGHTHS_RIGHT[(eighths % 8) - 1]! : '');
    }
    const lead = `${name}${' '.repeat(Math.max(0, nameWidth - width(name)))} `;
    const row = `${lead}${bar ? `${paint.bar(bar, 0)} ` : ''}${texts[i]}`;
    return width(`${lead}${bar ? `${bar} ` : ''}${texts[i]}`) <= w ? row : cut(`${lead}${texts[i]}`, w);
  });
  return { indent: nameWidth + 1, rows };
}

/** Dots of one series across `dots` columns: fewer values are joined, more values are averaged per dot. */
function lineDots(values: readonly (number | null)[], dots: number): (number | null)[] {
  const n = values.length;
  if (n > dots) {
    return Array.from({ length: dots }, (_, d) => {
      const part = values.slice(Math.floor((d * n) / dots), Math.floor(((d + 1) * n) / dots)).filter((v): v is number => v !== null);
      return part.length ? part.reduce((sum, v) => sum + v / part.length, 0) : null;
    });
  }
  const out: (number | null)[] = new Array(dots).fill(null);
  const at = (i: number) => (n === 1 ? 0 : Math.round((i * (dots - 1)) / (n - 1)));
  values.forEach((v, i) => {
    if (v === null) return;
    out[at(i)] = v;
    const next = values[i + 1];
    if (next === null || next === undefined) return;
    for (let x = at(i) + 1; x < at(i + 1); x++) out[x] = v + ((next - v) * (x - at(i))) / (at(i + 1) - at(i));
  });
  return out;
}

export function renderChartRows(chart: Chart, size: { readonly w: number; readonly h?: number }, paint: ChartPaint = PLAIN): string[] {
  const w = Math.max(1, Math.floor(size.w));
  const labels = chartLabels(chart);
  const keys = chartKeys(chart);
  const title = head(chart, w, paint);
  const numbers = chart.series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  if (numbers.length === 0) return [title, cut('no data', w)].filter(Boolean);
  const withKeys = (indent: number) =>
    [title, ...keys.map((k, i) => keyRow(chart, k, labels, i, indent, w, paint))].filter(Boolean);

  if (chart.form === 'bars') {
    const bars = barRows(chart, labels, w, paint);
    if (w < PLOT_MIN_WIDTH) return withKeys(0);
    return [...withKeys(bars.indent), ...bars.rows];
  }

  const ticks = chartTicks(Math.min(...numbers), Math.max(...numbers));
  const lo = ticks[0]!;
  const hi = ticks[ticks.length - 1]!;
  const tickTexts = ticks.map(axisNumber);
  const labelWidth = Math.max(...tickTexts.map(width));
  const gutter = labelWidth + 2;
  const plot = w - gutter;
  if (w < PLOT_MIN_WIDTH || plot < 1) return withKeys(0);

  const steps = ticks.length - 1;
  const perStep = steps === 0 ? 0
    : size.h === undefined ? Math.max(1, Math.round(8 / steps)) : Math.max(1, Math.floor((size.h - 4) / steps));
  const height = steps * perStep;
  const count = labels.length;
  const series = chart.series.length;
  const slot = Math.min(Math.floor(plot / count), SLOT_MAX);
  const asLine = chart.form === 'line' || slot < series;
  // Share of the axis a value takes; written so that very large values do not overflow.
  const share = (v: number) => (hi === lo ? 0 : v / (hi - lo));
  const zeroRows = hi === lo ? 0 : Math.round(-share(lo) * height);

  const barWidth = series === 1 ? Math.max(1, slot - 1) : slot > series ? Math.floor((slot - 1) / series) : 1;
  const used = asLine ? plot : Math.max(1, (count - 1) * slot + barWidth * series);
  const grid: Cell[][] = Array.from({ length: height }, (_, r) =>
    Array.from({ length: used }, () => ({ ch: (r + 1) % perStep === 0 ? GRID : ' ', series: -1 })));

  if (asLine) {
    const bits: number[][] = Array.from({ length: height }, () => new Array<number>(used).fill(0));
    const owner: number[][] = Array.from({ length: height }, () => new Array<number>(used).fill(0));
    chart.series.forEach((one, s) => {
      let before: number | null = null;
      lineDots(one.values, used * 2).forEach((v, x) => {
        if (v === null || height === 0) { before = null; return; }
        const y = Math.max(0, Math.min(height * 4 - 1, Math.round((share(v) - share(lo)) * (height * 4 - 1))));
        // A steep step is filled between its two dots, so the line stays whole.
        const from: number = before === null || before === y ? y : before < y ? before + 1 : before - 1;
        for (let at = Math.min(from, y); at <= Math.max(from, y); at++) {
          const row = Math.floor(at / 4);
          const cell = Math.floor(x / 2);
          bits[row]![cell]! |= BRAILLE_BITS[x % 2]![3 - (at % 4)]!;
          owner[row]![cell] = s;
        }
        before = y;
      });
    });
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < used; c++) {
        if (bits[r]![c]) grid[r]![c] = { ch: String.fromCharCode(0x2800 + bits[r]![c]!), series: owner[r]![c]! };
      }
    }
  } else {
    chart.series.forEach((one, s) => {
      one.values.forEach((v, i) => {
        if (v === null || v === 0) return;
        const left = i * slot + s * barWidth;
        for (let r = 0; r < height; r++) {
          let ch = '';
          if (v > 0 && r >= zeroRows) {
            const fill = Math.max(1, Math.round(share(v) * height * 8)) - (r - zeroRows) * 8;
            if (fill > 0) ch = EIGHTHS_UP[Math.min(fill, 8) - 1]!;
          } else if (v < 0 && r < zeroRows) {
            const fill = Math.max(1, Math.round(-share(v) * height * 2)) - (zeroRows - 1 - r) * 2;
            if (fill > 0) ch = fill === 1 ? '▀' : '█';
          }
          if (ch) for (let c = left; c < left + barWidth && c < used; c++) grid[r]![c] = { ch, series: s };
        }
      });
    });
  }

  const gutterText = (text: string, mark: string) => paint.dim(`${' '.repeat(labelWidth - width(text))}${text} ${mark}`);
  const rows = withKeys(gutter);
  for (let r = height - 1; r >= 0; r--) {
    const tick = (r + 1) % perStep === 0 ? (r + 1) / perStep : -1;
    rows.push(`${gutterText(tick < 0 ? '' : tickTexts[tick]!, tick < 0 ? '│' : '┤')}${paintCells(grid[r]!, paint)}`);
  }
  rows.push(`${gutterText(tickTexts[0]!, '└')}${paint.dim('─'.repeat(used))}`);

  const room = w - gutter;
  const pitch = asLine ? (count > 1 ? (used - 1) / (count - 1) : used) : slot;
  const every = thinLabels(labels.map((l) => width(cut(l, room))), pitch);
  const centre = asLine
    ? (i: number, n: number) => gutter + (count === 1 ? 0 : Math.floor((i * (used - 1)) / (count - 1))) - Math.floor(n / 2)
    : (i: number, n: number) => gutter + i * slot + Math.floor((barWidth * series - n) / 2);
  rows.push(paint.dim(labelRow(labels, centre, every, room, w)));
  return rows;
}
