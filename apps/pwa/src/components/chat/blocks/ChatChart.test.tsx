import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { ChatChart } from './ChatChart';
import { AnswerArriving } from './ChatDiagram';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MutationObserver', 'ResizeObserver'] as const;
const before = Object.fromEntries(names.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let host: HTMLElement;
let root: import('react-dom/client').Root;
let wide = 820;
class Watch {
  constructor(private readonly tell: (entries: unknown[]) => void) {}
  observe(): void { this.tell([{ contentRect: { width: wide } }]); }
  disconnect(): void {}
}
beforeAll(async () => {
  const { window } = parseHTML('<!doctype html><html lang="ko"><body><div id="root"></div></body></html>');
  for (const key of names) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? window : key === 'navigator' ? { userAgent: '', language: 'ko-KR' } : key === 'ResizeObserver' ? Watch : (window as unknown as Record<string, unknown>)[key] });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
}, 60_000);
beforeEach(async () => { wide = 820; await act(async () => { root.render(null); }); });
afterAll(async () => {
  await act(async () => { root.unmount(); });
  for (const key of names) { const was = before[key]; if (was) Object.defineProperty(globalThis, key, was); else Reflect.deleteProperty(globalThis, key); }
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

const show = async (text: string, arriving = false): Promise<void> => { await act(async () => { root.render(<AnswerArriving.Provider value={arriving}><ChatChart text={text} code={<code>CODE</code>} /></AnswerArriving.Provider>); }); };
const all = (what: string): Element[] => [...host.querySelectorAll(`[data-elanous-${what}]`)];
const hours = `x: [${Array.from({ length: 24 }, (_, i) => `"${String(i).padStart(2, '0')}:00"`).join(', ')}]\nvalues: [${Array.from({ length: 24 }, (_, i) => i).join(', ')}]`;

test('Korean screen words stand around the numbers, and the drawing says them to a screen reader', async () => {
  await show('title: 착지\nx: [a, b]\nvalues: [1, 3]');
  expect(all('chart-keys')[0]!.textContent).toBe('최대 3 (b)마지막 3최소 1평균 2.0');
  expect(host.querySelector('svg')!.getAttribute('aria-label')).toBe('착지 · 최대 3 (b) 마지막 3 최소 1 평균 2.0');
  expect(all('chart-mark')).toHaveLength(2);
});

test('360 px wide writes fewer labels than 820, at the same text size', async () => {
  await show(hours);
  const full = all('chart-label').length;
  wide = 360;
  await act(async () => { root.render(null); });
  await show(hours);
  expect(all('chart-label').length).toBeLessThan(full);
  expect(host.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 360 200');
});

test('an arrow key reads one value out', async () => {
  await show('unit: PR\nx: [a, b]\nvalues: [1, null]');
  const press = async (key: string) => { await act(async () => { host.querySelector('svg')!.dispatchEvent(Object.assign(new window.Event('keydown', { bubbles: true }), { key })); }); };
  await press('ArrowRight');
  expect(all('chart-readout')[0]!.textContent).toBe('a · 1 PR');
  await press('ArrowRight');
  expect(all('chart-readout')[0]!.textContent).toBe('b · 값이 없습니다');
});

test('names, several series, a long series and no numbers are each drawn', async () => {
  await show('form: bars\nx: [가, 나, 다]\nvalues: [5, -2, null]');
  expect(all('chart-mark')).toHaveLength(2);
  await show('series: [{ name: a, values: [1, 2] }, { name: b, values: [3, null] }]');
  expect(all('chart-mark')).toHaveLength(3);
  expect(all('chart-keys')).toHaveLength(2);
  await show(`values: [${Array.from({ length: 500 }, (_, i) => i % 9).join(', ')}]\nform: columns`);
  expect(all('chart-mark')).toHaveLength(1);
  await show('values: [null]');
  expect(host.textContent).toContain('값이 없습니다');
  expect(host.querySelector('svg')).toBeNull();
});

test('while the answer is written it is code; a block that stays wrong says why over its code', async () => {
  await show('values: [10, 18', true);
  expect(host.textContent).toBe('CODE');
  await show('values: [10, 18');
  expect(host.textContent).toBe('차트를 그리지 못했습니다. chart: the description is not valid YAMLCODE');
});
