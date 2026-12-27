/**
 * `chart@1` — the one description of a chart in an answer (terminal and app).
 *
 * This file has NO imports (no node, Bun, chalk or yaml): the web page imports it too. The caller parses the YAML
 * (with aliases and tags refused and the text held to CHART_MAX_BYTES) and hands the object to `readChart`.
 * Everything a reader compares between the two places — ticks, key numbers, labels — is computed here.
 */

export type ChartForm = 'columns' | 'bars' | 'line';

export interface ChartSeries {
  readonly name: string;
  /** `null` is a gap. */
  readonly values: readonly (number | null)[];
}

export interface Chart {
  readonly v: 1;
  readonly title?: string;
  readonly form: ChartForm;
  /** As written (1, 2, 3… when absent); `chartLabels` gives the text to show. */
  readonly x: readonly (string | number)[];
  readonly series: readonly ChartSeries[];
  readonly unit?: string;
  /** `local`, `utc` or a zone name such as `Asia/Seoul`. */
  readonly zone: string;
}

export type ChartRead = { ok: true; chart: Chart } | { ok: false; reason: string };

/** The largest, last, smallest and mean of one series. `null` when the series has no number. */
export interface ChartKeys {
  readonly name: string;
  readonly max: number | null;
  /** Index into `x` of the first largest value. */
  readonly maxIndex: number | null;
  readonly last: number | null;
  readonly min: number | null;
  /** Rounded to `meanDecimals`. */
  readonly mean: number | null;
  /** One more decimal than the values have. */
  readonly meanDecimals: number;
}

export const CHART_MAX_BYTES = 32_768; // not-policy: chart@1 format bound
export const CHART_MAX_VALUES = 500; // not-policy: chart@1 format bound
export const CHART_MAX_BAR_NAMES = 24; // not-policy: chart@1 format bound
export const CHART_MAX_SERIES = 4; // not-policy: chart@1 format bound
export const CHART_MAX_UNIT_CELLS = 24; // not-policy: chart@1 format bound; a longer unit is cut, never refused

export const CHART_BLOCK_GUIDE = [
  'This terminal draws charts. For numbers over time, or a comparison of up to 24 names, write ONE fenced ```chart block in YAML',
  'with `title`, `x`, `values` (or `series`, a list of { name, values }) and `unit`, plus one sentence about it.',
  'Write the numbers as they were measured (`null` for a missing one; ISO times with an offset for `x`).',
  'One or two numbers are a sentence, not a chart.',
  'The terminal writes the largest, last, smallest and mean itself, so do not repeat them.',
].join(' ');

const FIELDS = new Set(['v', 'title', 'form', 'x', 'series', 'values', 'name', 'unit', 'zone']);
const SERIES_FIELDS = new Set(['name', 'values']);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/;
// Control characters, line separators and text-direction overrides.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const plain = (text: string): string => text.replace(CONTROL, '');

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Rough cell width, enough to cut `unit` at its bound without a terminal library. */
function cells(text: string): number {
  let n = 0;
  for (const ch of text) n += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1faff}]|[\u{20000}-\u{3fffd}]/u.test(ch) ? 2 : 1;
  return n;
}

/** The text itself, or its first cells and «…» when it is longer than the bound. */
function cutCells(text: string, max: number): string {
  if (cells(text) <= max) return text;
  let out = '', used = 1;
  for (const ch of text) {
    used += cells(ch);
    if (used > max) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}

function isoMillis(x: string | number): number {
  if (typeof x !== 'string' || !ISO_TIME.test(x)) return Number.NaN;
  return Date.parse(x.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'));
}

function times(x: readonly (string | number)[]): number[] | null {
  if (x.length === 0) return null;
  const out = x.map(isoMillis);
  return out.every(Number.isFinite) ? out : null;
}

function zoneId(zone: string): string {
  if (zone === 'utc') return 'UTC';
  if (zone === 'local') return new Intl.DateTimeFormat('en-US').resolvedOptions().timeZone;
  return zone;
}

function knownZone(zone: string): boolean {
  if (zone === 'local' || zone === 'utc') return true;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Check an already parsed description. A refusal says what is wrong in a few words. */
export function readChart(value: unknown): ChartRead {
  const no = (reason: string): ChartRead => ({ ok: false, reason: plain(reason) });
  if (!record(value)) return no('the description is not a list of fields');
  for (const key of Object.keys(value)) if (!FIELDS.has(key)) return no(`unknown field "${key.slice(0, 40)}"`);
  if (value.v !== undefined && value.v !== 1) return no('v must be 1');
  if (value.title !== undefined && typeof value.title !== 'string') return no('title must be text');
  if (value.form !== undefined && value.form !== 'columns' && value.form !== 'bars' && value.form !== 'line') {
    return no('form must be columns, bars or line');
  }
  if (value.unit !== undefined && typeof value.unit !== 'string') return no('unit must be text');
  // 12-26: an assistant wrote «landings per hour» and the whole chart was refused. A label does not refuse a chart: a long one is cut.
  const unit = value.unit === undefined ? '' : cutCells(plain(value.unit as string).trim(), CHART_MAX_UNIT_CELLS);
  if (value.zone !== undefined && typeof value.zone !== 'string') return no('zone must be text');
  const zone = (value.zone as string | undefined) ?? 'local';
  if (!knownZone(zone)) return no(`unknown zone "${zone.slice(0, 40)}"`);

  const short = value.values !== undefined || value.name !== undefined;
  if (short && value.series !== undefined) return no('give values or series, not both');
  let raw: unknown[];
  if (value.series !== undefined) {
    if (!Array.isArray(value.series) || value.series.length === 0) return no('series must be a list of { name, values }');
    raw = value.series;
  } else {
    if (value.values === undefined) return no('no series and no values');
    raw = [{ name: value.name, values: value.values }];
  }
  if (raw.length > CHART_MAX_SERIES) return no(`more than ${CHART_MAX_SERIES} series`);

  const series: ChartSeries[] = [];
  let total = 0;
  for (const item of raw) {
    if (!record(item)) return no('series must be a list of { name, values }');
    for (const key of Object.keys(item)) if (!SERIES_FIELDS.has(key)) return no(`unknown field "${key.slice(0, 40)}" in series`);
    if (item.name !== undefined && typeof item.name !== 'string') return no('name must be text');
    if (!Array.isArray(item.values)) return no('values must be a list');
    total += item.values.length;
    if (total > CHART_MAX_VALUES) return no(`more than ${CHART_MAX_VALUES} values`);
    for (const v of item.values) {
      if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) return no('a value must be a finite number or null');
    }
    series.push({ name: plain((item.name as string | undefined) ?? ''), values: [...item.values] as (number | null)[] });
  }
  const length = series[0]!.values.length;
  if (series.some((s) => s.values.length !== length)) return no('series have different lengths');

  let x: (string | number)[];
  if (value.x === undefined) x = Array.from({ length }, (_, i) => i + 1);
  else {
    if (!Array.isArray(value.x)) return no('x must be a list');
    if (value.x.length !== length) return no(`x has ${value.x.length} entries for ${length} values`);
    if (!value.x.every((e) => typeof e === 'string' || (typeof e === 'number' && Number.isFinite(e)))) {
      return no('x must hold text or numbers');
    }
    x = (value.x as (string | number)[]).map((e) => (typeof e === 'string' ? plain(e) : e));
  }

  // A line only by default when it can be one: several series stay columns.
  const form: ChartForm = (value.form as ChartForm | undefined)
    ?? (series.length === 1 && length > 24 && times(x) ? 'line' : 'columns');
  if (series.length > 1 && form !== 'columns') return no(`${form} takes one series`);
  if (form === 'bars' && length > CHART_MAX_BAR_NAMES) return no(`bars takes at most ${CHART_MAX_BAR_NAMES} names`);

  return {
    ok: true,
    chart: {
      v: 1,
      ...(value.title === undefined ? {} : { title: plain(value.title as string) }),
      form,
      x,
      series,
      ...(unit ? { unit } : {}),
      zone,
    },
  };
}

const tidy = (n: number): number => Number(n.toPrecision(12));

/** Axis ticks from 0 or the lowest value, in steps of 1, 2, 2.5, 5 or 10 times a power of ten, the last at or above the highest. */
export function chartTicks(min: number, max: number): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (hi === lo) return [lo];
  const raw = hi / 4 - lo / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  // Values at the far ends of the number range have no clean step.
  if (!(step > 0) || !Number.isFinite(step)) return [...new Set([lo, 0, hi])];
  const first = Math.floor(lo / step) * step;
  const ticks: number[] = [];
  for (let i = 0; i < 12; i++) {
    const tick = tidy(first + i * step);
    ticks.push(tick);
    if (tick >= hi) break;
  }
  return ticks;
}

function decimalsOf(n: number): number {
  const [head = '', exp] = String(n).split('e');
  const dot = head.indexOf('.');
  return Math.max(0, (dot < 0 ? 0 : head.length - dot - 1) - Number(exp ?? 0));
}

/** Largest (with its place), last, smallest and mean of each series. */
export function chartKeys(chart: Chart): ChartKeys[] {
  return chart.series.map(({ name, values }) => {
    let max: number | null = null;
    let maxIndex: number | null = null;
    let min: number | null = null;
    let last: number | null = null;
    let count = 0;
    let decimals = 0;
    values.forEach((v, i) => {
      if (v === null) return;
      if (max === null || v > max) { max = v; maxIndex = i; }
      if (min === null || v < min) min = v;
      last = v;
      count += 1;
      decimals = Math.max(decimals, decimalsOf(v));
    });
    const meanDecimals = Math.min(decimals + 1, 10);
    // Divided before the sum, so very large values do not overflow.
    const mean = count === 0 ? null
      : Number(values.reduce<number>((sum, v) => sum + (v ?? 0) / count, 0).toFixed(meanDecimals));
    return { name, max, maxIndex, last, min, mean, meanDecimals };
  });
}

interface TimeParts { year: string; month: string; day: string; hour: string; minute: string }

function timeParts(zone: string): (at: number) => TimeParts {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: zoneId(zone), hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  return (at) => Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value])) as unknown as TimeParts;
}

type Grain = 'time' | 'day' | 'month';

function grain(at: readonly number[]): Grain {
  const hours = (Math.max(...at) - Math.min(...at)) / 3_600_000;
  return hours < 48 ? 'time' : hours < 366 * 24 ? 'day' : 'month';
}

/** The x labels as text: times in `zone` as HH:MM, MM-DD or YYYY-MM by their range, anything else as written. */
export function chartLabels(chart: Chart): string[] {
  const at = times(chart.x);
  if (!at) return chart.x.map((e) => String(e));
  const parts = timeParts(chart.zone);
  const g = grain(at);
  return at.map((ms) => {
    const p = parts(ms);
    return g === 'time' ? `${p.hour}:${p.minute}` : g === 'day' ? `${p.month}-${p.day}` : `${p.year}-${p.month}`;
  });
}

/** «first → last», with the date and the zone name for times. Empty when there is no x. */
export function chartRange(chart: Chart): string {
  if (chart.x.length === 0) return '';
  const at = times(chart.x);
  if (!at) return `${chart.x[0]} → ${chart.x[chart.x.length - 1]}`;
  const parts = timeParts(chart.zone);
  const g = grain(at);
  const a = parts(at[0]!);
  const b = parts(at[at.length - 1]!);
  const day = (p: TimeParts) => `${p.year}-${p.month}-${p.day}`;
  let from: string;
  let to: string;
  if (g === 'time') {
    from = `${day(a)} ${a.hour}:${a.minute}`;
    to = day(a) === day(b) ? `${b.hour}:${b.minute}` : `${b.month}-${b.day} ${b.hour}:${b.minute}`;
  } else if (g === 'day') {
    from = day(a);
    to = day(b);
  } else {
    from = `${a.year}-${a.month}`;
    to = `${b.year}-${b.month}`;
  }
  return `${from} → ${to} ${zoneId(chart.zone)}`;
}

/** Show every k-th label: the smallest k with `widest + 1 <= k * slot`. */
export function thinLabels(widths: readonly number[], slot: number): number {
  const widest = widths.reduce((a, b) => Math.max(a, b), 0);
  return Math.max(1, Math.ceil((widest + 1) / (slot > 0 ? slot : 1)));
}

/** A number on an axis or in the key row: in full under 10,000, then 12K, 3.4M, 1B. */
export function axisNumber(n: number): string {
  const a = Math.abs(n);
  if (a !== 0 && a < 1) return String(Number(n.toPrecision(3)));
  if (a < 10_000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (a >= 1e15) return n.toExponential(1).replace('e+', 'e');
  const [d, s] = a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
  return `${n < 0 ? '-' : ''}${Number((a / (d as number)).toFixed(1))}${s}`;
}
