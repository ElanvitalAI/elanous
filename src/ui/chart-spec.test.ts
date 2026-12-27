import { describe, expect, test } from 'bun:test';
import example from './chart-spec.example.json';
import {
  axisNumber,
  CHART_BLOCK_GUIDE,
  chartKeys,
  chartLabels,
  chartRange,
  chartTicks,
  readChart,
  thinLabels,
  type Chart,
} from './chart-spec.js';

const read = (value: unknown): Chart => {
  const r = readChart(value);
  if (!r.ok) throw new Error(r.reason);
  return r.chart;
};
const reason = (value: unknown): string => {
  const r = readChart(value);
  return r.ok ? '' : r.reason;
};

describe('chart@1', () => {
  test('the example reads to its ticks, labels, range and key numbers', () => {
    const chart = read(example.description);
    expect(chart.form).toBe('columns');
    expect(chartTicks(6, 67)).toEqual(example.ticks);
    expect(chartLabels(chart)).toEqual(example.labels);
    expect(chartRange(chart)).toBe(example.range);
    expect(chartKeys(chart)).toEqual(example.keys);
  });

  test('a wrong description is refused in words', () => {
    expect(reason({ values: [1], color: 'red' })).toBe('unknown field "color"');
    expect(reason({ values: [1], v: 2 })).toBe('v must be 1');
    expect(reason({ values: [1], form: 'pie' })).toBe('form must be columns, bars or line');
    expect(reason({ values: [1], series: [{ name: 'a', values: [1] }] })).toBe('give values or series, not both');
    expect(reason({})).toBe('no series and no values');
    expect(reason({ series: [] })).toContain('series must be a list');
    expect(reason({ series: Array.from({ length: 5 }, () => ({ values: [1] })) })).toBe('more than 4 series');
    expect(reason({ series: [{ values: [1] }, { values: [1, 2] }] })).toBe('series have different lengths');
    expect(reason({ form: 'line', series: [{ values: [1] }, { values: [2] }] })).toBe('line takes one series');
    expect(reason({ values: [1], x: [1, 2] })).toBe('x has 2 entries for 1 values');
    expect(reason({ values: ['1'] })).toBe('a value must be a finite number or null');
    expect(reason({ values: [Number.NaN] })).toBe('a value must be a finite number or null');
    expect(reason({ values: [1], zone: 'Mars/Olympus' })).toBe('unknown zone "Mars/Olympus"');
    expect(reason({ values: Array.from({ length: 501 }, () => 1) })).toBe('more than 500 values');
    expect(reason({ form: 'bars', values: Array.from({ length: 25 }, () => 1) })).toBe('bars takes at most 24 names');
  });

  test('a long unit is kept or cut, it never refuses the chart', () => {
    expect(read({ values: [1], unit: 'landings per hour' }).unit).toBe('landings per hour');
    expect(read({ values: [1], unit: 'landings per hour of this build server' }).unit).toBe('landings per hour of th…');
    expect(read({ values: [1], unit: '한시간에착지한풀리퀘스트의수' }).unit).toBe('한시간에착지한풀리퀘스…');
    expect(read({ values: [1], unit: '  ' }).unit).toBeUndefined();
  });

  test('labels are plain text', () => {
    const chart = read({ title: 'a\u001b[31mb\n', name: 'c\u202ed', x: ['e\u0007'], values: [1] });
    expect(chart.title).toBe('a[31mb');
    expect(chart.series[0]!.name).toBe('cd');
    expect(chart.x).toEqual(['e']);
  });

  test('more than 24 times default to a line, names and dates by range', () => {
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString();
    const chart = read({ zone: 'utc', x: Array.from({ length: 30 }, (_, i) => at(i)), values: Array.from({ length: 30 }, () => 1) });
    expect(chart.form).toBe('line');
    expect(chartLabels(chart)[1]).toBe('01-02');
    expect(chartLabels(read({ zone: 'utc', x: [at(0), at(800)], values: [1, 2] }))).toEqual(['2026-01', '2028-03']);
  });

  test('ticks, label thinning and axis numbers', () => {
    expect(chartTicks(0, 0)).toEqual([0]);
    expect(chartTicks(-10, 30)).toEqual([-10, 0, 10, 20, 30]);
    expect(thinLabels([5, 5], 9)).toBe(1);
    expect(thinLabels([5, 5], 4)).toBe(2);
    expect(axisNumber(9_999)).toBe('9,999');
    expect(axisNumber(12_000)).toBe('12K');
    expect(axisNumber(3_400_000)).toBe('3.4M');
    expect(axisNumber(1e9)).toBe('1B');
  });

  test('gaps and empty series have no key numbers', () => {
    expect(chartKeys(read({ values: [null, null] }))[0]).toMatchObject({ max: null, last: null, min: null, mean: null });
    expect(CHART_BLOCK_GUIDE).toContain('```chart');
  });
});
