// CHART-SAME-IN-APP-AND-TERMINAL — a ```chart block of an answer, checked and counted by the same file as the terminal
// (src/ui/chart-spec.ts). No DOM here: the scene calls it. ChatChart.tsx only places what this gives.
import { isAlias, parseDocument, visit } from 'yaml';
import {
  CHART_MAX_BYTES, axisNumber, chartKeys, chartLabels, chartRange, chartTicks, readChart, thinLabels,
  type Chart, type ChartForm, type ChartRead, type ChartSeries,
} from '../../../../src/ui/chart-spec';

/** The YAML of one block: the size is held before parsing, and aliases and tags are refused. */
export function chartFromBlock(text: string): ChartRead {
  const no = (reason: string): ChartRead => ({ ok: false, reason });
  // The words of a refusal are the terminal's (src/render.ts). The fence's last line end is not part of the description.
  const source = text.replace(/\n$/, '');
  if (new TextEncoder().encode(source).length > CHART_MAX_BYTES) return no(`the description is over ${CHART_MAX_BYTES.toLocaleString('en-US')} bytes`);
  try {
    const doc = parseDocument(source);
    if (doc.errors.length) return no('the description is not valid YAML');
    let refused = '';
    visit(doc, { Node: (_key, node) => {
      refused = isAlias(node) ? 'YAML aliases are not allowed' : node.tag ? 'YAML tags are not allowed' : '';
      return refused ? visit.BREAK : undefined;
    } });
    return refused ? no(refused) : readChart(doc.toJS());
  } catch {
    return no('the description is not valid YAML');
  }
}

export interface ChartKeyTexts { series: number; name: string; max: string; at: string; last: string; min: string; mean: string }

export interface ChartView {
  form: ChartForm;
  /** `title · name (unit) · first → last zone` */
  head: string;
  title: string;
  unit: string;
  labels: string[];
  ticks: number[];
  tickTexts: string[];
  series: readonly ChartSeries[];
  keys: ChartKeyTexts[];
  /** No number at all. */
  empty: boolean;
}

/** A key number, written in full as the terminal writes it (src/els/chart-render.ts). */
export function keyNumber(n: number, decimals?: number): string {
  if (Math.abs(n) >= 1e15) return n.toExponential(2).replace('e+', 'e');
  return n.toLocaleString('en-US', decimals === undefined
    ? { maximumFractionDigits: 10 }
    : { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function chartView(chart: Chart): ChartView {
  const labels = chartLabels(chart);
  const numbers = chart.series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const ticks = numbers.length ? chartTicks(Math.min(...numbers), Math.max(...numbers)) : [0];
  const unit = chart.unit ?? '';
  const only = chart.series.length === 1 ? chart.series[0]!.name : '';
  return {
    form: chart.form,
    head: [chart.title, [only, unit && `(${unit})`].filter(Boolean).join(' '), chart.form === 'bars' ? '' : chartRange(chart)].filter(Boolean).join(' · '),
    title: chart.title ?? '',
    unit,
    labels,
    ticks,
    tickTexts: ticks.map(axisNumber),
    series: chart.series,
    // A series with no number has no key row; with none at all the chart says «no data».
    keys: chartKeys(chart).flatMap((k, series) => (k.max === null ? [] : [{
      series, name: k.name || `${series + 1}`, max: keyNumber(k.max), at: labels[k.maxIndex!]!,
      last: keyNumber(k.last!), min: keyNumber(k.min!), mean: keyNumber(k.mean!, k.meanDecimals),
    }])),
    empty: numbers.length === 0,
  };
}

/** Width of a label in the chart's 11px text, without a canvas: Korean and other wide letters count as a whole square. */
export const labelPx = (label: string): number => [...label].reduce((n, ch) => n + (ch.codePointAt(0)! >= 0x1100 ? 11 : 6.5), 0);

/** Every k-th label is written when `slot` pixels are there for each. */
export const labelStep = (labels: readonly string[], slot: number): number => thinLabels(labels.map((l) => labelPx(l) + 5), slot);

/** A label cut to `px` pixels, with «…». */
export function cutLabel(label: string, px: number): string {
  if (labelPx(label) <= px) return label;
  const chars = [...label];
  while (chars.length && labelPx(`${chars.join('')}…`) > px) chars.pop();
  return `${chars.join('')}…`;
}
