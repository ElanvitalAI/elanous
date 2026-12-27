import { expect, test } from 'bun:test';
import { chartFromBlock, chartView, cutLabel, labelPx, labelStep } from './chat-chart';

const view = (text: string) => {
  const read = chartFromBlock(text);
  if (!read.ok) throw new Error(read.reason);
  return chartView(read.chart);
};

test('a block gives the head, ticks and key numbers as the terminal writes them', () => {
  const v = view('title: 착지\nname: landed\nunit: PR\nx: [a, b, c]\nvalues: [10, null, 67]\n');
  expect(v.head).toBe('착지 · landed (PR) · a → c');
  expect(v.ticks).toEqual([0, 20, 40, 60, 80]);
  expect(v.keys).toEqual([{ series: 0, name: 'landed', max: '67', at: 'c', last: '67', min: '10', mean: '38.5' }]);
});

test('names down the side have no range, and a series without a number has no key row', () => {
  expect(view('form: bars\ntitle: t\nx: [a, b]\nvalues: [26, 26]\n').head).toBe('t');
  expect(view('form: bars\nx: [a, b]\nvalues: [26, 26]\n').keys[0]!.mean).toBe('26.0');
  const two = view('series: [{ name: a, values: [null] }, { name: b, values: [-4] }]\n');
  expect(two.keys.map((k) => k.name)).toEqual(['b']);
  expect(two.ticks).toEqual([-4, -3, -2, -1, 0]);
  expect(view('values: [null, null]').empty).toBe(true);
});

test('a wrong, cut, aliased, tagged or large block is refused in words, never thrown', () => {
  const reason = (text: string): string => { const read = chartFromBlock(text); return read.ok ? '' : read.reason; };
  expect(reason('values: [10, 18')).toBe('the description is not valid YAML');
  expect(reason('x: &a [1]\nvalues: *a')).toBe('YAML aliases are not allowed');
  expect(reason('values: [!!int 1]')).toBe('YAML tags are not allowed');
  expect(reason(`values: [1]\ntitle: ${'x'.repeat(33_000)}`)).toBe('the description is over 32,768 bytes');
  expect(reason('values: [1]\nhref: http://x.test')).toBe('unknown field "href"');
  expect(reason('')).toBe('the description is not a list of fields');
});

test('a narrow plot writes every k-th label, and a long one is cut', () => {
  const labels = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, '0')}:00`);
  expect(labelStep(labels, 800 / 24)).toBeLessThan(labelStep(labels, 320 / 24));
  expect(labelStep(labels, 320 / 24)).toBeGreaterThan(1);
  expect(labelPx(cutLabel('아주 긴 이름의 항목입니다', 60))).toBeLessThanOrEqual(60);
  expect(cutLabel('short', 60)).toBe('short');
});
