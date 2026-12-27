import { describe, expect, test } from 'bun:test';
import { readChart } from '../ui/chart-spec.js';
import { renderChartRows } from './chart-render.js';

const draw = (value: unknown, w = 80, h?: number): string[] => {
  const read = readChart(value);
  if (!read.ok) throw new Error(read.reason);
  return renderChartRows(read.chart, { w, ...(h === undefined ? {} : { h }) });
};

describe('renderChartRows', () => {
  test('columns: ticks at row tops, a dotted grid, eighths', () => {
    expect(draw({ values: [1, 2] }, 24)).toEqual([
      '1 → 2',
      '     max 2 at 2  last 2',
      '  2 ┤⠉⠉⠉⠉⠉⠉⠉⠉⠉████████',
      '    │         ████████',
      '1.5 ┤⠉⠉⠉⠉⠉⠉⠉⠉⠉████████',
      '    │         ████████',
      '  1 ┤████████⠉████████',
      '    │████████ ████████',
      '0.5 ┤████████⠉████████',
      '    │████████ ████████',
      '  0 └─────────────────',
      '        1        2',
    ]);
  });

  test('several series share a slot and have one key row each', () => {
    const rows = draw({ series: [{ name: 'in', values: [4, 2] }, { name: 'out', values: [1, 4] }] }, 60);
    expect(rows[1]).toContain('■ in  max 4');
    expect(rows[2]).toContain('■ out  max 4');
    expect(rows.every((row) => Bun.stringWidth(row) <= 60)).toBe(true);
  });

  test('no row is wider than the window, at any width', () => {
    const inputs = [
      { title: '아주 긴 제목 '.repeat(20), values: [3, -4, null, 9], x: ['가나다라마바사', 'b', 'c', 'd'] },
      { form: 'bars', values: [1e300, -1e300], x: ['a', 'b'] },
      { form: 'line', values: Array.from({ length: 500 }, (_, i) => Math.sin(i)) },
      { series: Array.from({ length: 4 }, (_, s) => ({ name: `s${s}`, values: Array.from({ length: 120 }, (_, i) => i + s) })) },
    ];
    for (const input of inputs) {
      for (let w = 1; w <= 100; w++) {
        for (const row of draw(input, w)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(w);
      }
    }
  });

  test('a height in a screen sets the rows per step', () => {
    expect(draw({ values: [1, 2] }, 40, 16)).toHaveLength(16);
    expect(draw({ values: [1, 2] }, 40, 8)).toHaveLength(8);
  });
});
