import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { liveNumber, liveOf, nextLines, readFormula } from '@/lib/live-block';
import { CHAT_SHOWS_PROMPT } from '../../../../../../src/acp/chat-shows';
import { SayInChat } from './ChatChoices';
import { AnswerArriving } from './ChatDiagram';
import { ChatLive, ChatNext } from './ChatLive';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MutationObserver'] as const;
const before = Object.fromEntries(names.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let host: HTMLElement;
let root: import('react-dom/client').Root;
let said: string[] = [];
beforeAll(async () => {
  const { window } = parseHTML('<!doctype html><html lang="ko"><body><div id="root"></div></body></html>');
  for (const key of names) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? window : key === 'navigator' ? { userAgent: '', language: 'ko-KR' } : (window as unknown as Record<string, unknown>)[key] });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
}, 60_000);
beforeEach(async () => { said = []; await act(async () => { root.render(null); }); });
afterAll(async () => {
  await act(async () => { root.unmount(); });
  for (const key of names) { const was = before[key]; if (was) Object.defineProperty(globalThis, key, was); else Reflect.deleteProperty(globalThis, key); }
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

const price = { id: 'price', label: '세대당 평균가격', unit: '억 원', min: 20, max: 150, step: 1, value: 100, marks: [20, 70, 100, 150] }; // 출처: 내부 문서 `DESKTOP-SHELL-REDESIGN` — the calculator the CEO showed
const whole = { label: '전체 가치', formula: 'price*2990/10000', unit: '조 원', digits: 2, main: true };
const block = (more: object = {}): string => JSON.stringify({ title: '계산기', inputs: [price], results: [whole, { label: '10% 하락 시', formula: 'price*2990/10000*-0.1', unit: '조', digits: 2, sign: true }], ...more });
const show = async (text: string, arriving = false): Promise<void> => { await act(async () => { root.render(<SayInChat.Provider value={(line) => { said.push(line); }}><AnswerArriving.Provider value={arriving}><ChatLive text={text} code={<pre>code</pre>} /></AnswerArriving.Provider></SayInChat.Provider>); }); };
const words = (): string => host.textContent ?? '';

test('arithmetic is read, anything else is not a formula', () => {
  const sum = (text: unknown, values: Record<string, number> = {}): number | null => readFormula(text, Object.keys(values))?.(values) ?? null;
  expect([sum('2+3*4^2'), sum('-2^2'), sum('2^3^2'), sum('(1+2)*3'), sum('if(p>5,1,0)', { p: 6 }), sum('round(3.14159,2)'), sum(7), sum('p*1e2', { p: 2 })]).toEqual([50, -4, 512, 9, 1, 3.14, 7, 200]);
  for (const text of ['process.exit()', 'constructor', 'toString(1)', 'p.constructor', '1 2', 'min(1', 'pow(2)', 'other', '', null, {}, 'p'.repeat(500), '1;2', '`1`', 'p=>p', 'p ? 1', 'p[0]', 'p.x']) expect([text, readFormula(text, ['p'])]).toEqual([text, null]);
});

test('the ways a smaller AI writes it are read too', () => {
  const sum = (text: string, values: Record<string, number> = {}): number | null => readFormula(text, Object.keys(values))?.(values) ?? null;
  expect([sum('2 × 3 ÷ 4'), sum('Math.pow(2, 3)'), sum('2**3'), sum('p >= 5 ? 1 : 2', { p: 5 }), sum('가격*2', { 가격: 4 }), sum('p>1 && p<3 ? 7 : 8', { p: 2 }), sum('p === 2 ? 1 : 0', { p: 2 })]).toEqual([1.5, 8, 8, 1, 8, 7, 1]);
  expect(liveOf('{\n// a note\n"inputs":[{"id":"가격","label":"가격","min":"1","max":"9","value":"3",}],"results":[{"label":"두 배","formula":"가격×2"},],}')?.results[0]!.of({ 가격: 3 })).toBe(6);
});

test('every block the AI is told about is drawn by the chat', async () => {
  const drawer = await Bun.file(new URL('../ChatMessage.tsx', import.meta.url)).text(), sheets = ['csv'];
  const told = [...new Set([...CHAT_SHOWS_PROMPT.matchAll(/ONE fenced ```([a-z-]+)/g)].map((one) => one[1]!))];
  expect(told).toEqual(expect.arrayContaining(['live', 'next', 'csv', 'chart', 'mermaid', 'choices', 'html-page']));
  for (const name of told) expect([name, sheets.includes(name) || drawer.includes(`language === '${name}'`)]).toEqual([name, true]);
});

test('a number says its unit, its sign and nothing false', () => {
  expect([liveNumber(29.9, '조 원', 2), liveNumber(-2.99, '조', 2, true), liveNumber(2.99, '조', 2, true), liveNumber(-0.001, '조', 2, true), liveNumber(1 / 0, '원', 0), liveNumber(1234567, '원', 0), liveNumber(-12.5, '$', 2), liveNumber(3, 'km', 0)])
    .toEqual(['29.90조 원', '−2.99조', '+2.99조', '0.00조', '—', '1,234,567원', '−$12.50', '3 km']);
});

test('moving the value changes every number at once, and the start can be had back', async () => {
  await show(block({ bars: [{ label: '가', formula: 'price', highlight: true }, { label: '나', value: 50 }], barsUnit: '억', barsDigits: 0 }));
  for (const text of ['100억 원', '29.90조 원', '−2.99조', '100억', '50억']) expect(words()).toContain(text);
  const at70 = [...host.querySelectorAll('button')].find((one) => one.textContent === '70억')!;
  await act(async () => { at70.click(); });
  for (const text of ['70억 원', '20.93조 원', '−2.09조']) expect(words()).toContain(text);
  await act(async () => { (host.querySelector('[data-elanous-live-back]') as HTMLElement).click(); });
  expect(words()).toContain('29.90조 원');
  expect(host.querySelector('[data-elanous-live-back]')).toBeNull();
});

test('a choice and a switch take part in the sum', async () => {
  await show(JSON.stringify({ inputs: [{ id: 'plan', label: '요금제', options: [{ label: '월', value: 10 }, { label: '년', value: 100 }] }, { id: 'tax', label: '부가세', value: true }], results: [{ label: '합계', formula: 'plan*if(tax,1.1,1)', unit: '원', digits: 0 }] }));
  expect(words()).toContain('11원');
  await act(async () => { [...host.querySelectorAll('button')].find((one) => one.textContent === '년')!.click(); });
  expect(words()).toContain('110원');
});

test('a block with one part that cannot be read stays code; one still arriving says so', async () => {
  for (const wrong of [block({ results: [{ label: 'x', formula: 'nothere*2' }] }), block({ steps: [{ id: 'price', formula: '1' }] }), block({ inputs: [price, price] }), block({ inputs: [{ ...price, min: 200 }] }), block({ results: [] }), '[]', '{', block({ inputs: [{ ...price, id: 'min' }] })]) expect([wrong, liveOf(wrong)]).toEqual([wrong, null]);
  await show('{"title":'); expect(host.querySelector('[data-elanous-live-wrong]')?.textContent).toContain('code');
  await show('{"title":', true); expect(host.querySelector('[data-elanous-live-writing]')).not.toBeNull();
});

test('named steps are worked out in their order; a formula that cannot be read is a dash beside the others', async () => {
  await show(block({ steps: [{ id: 'gross', formula: 'price*2990' }, { id: 'tax', formula: 'gross*0.1' }], results: [{ label: '뒤', formula: 'gross-tax', digits: 0, unit: '억' }, { label: 'x', formula: 'let a=1; a' }] }));
  expect(words()).toContain('뒤269,100억'); expect(words()).toContain('x—');
  const late = liveOf(block({ steps: [{ id: 'a', formula: 'b' }, { id: 'b', formula: '2' }], results: [{ label: 'a', formula: 'a' }, { label: 'b', formula: 'b' }] }));
  expect(late?.results.map((one) => one.of({ price: 1 }))).toEqual([Number.NaN, 2]);
});

test('a big number and bars need no value to move, and words stay words', async () => {
  await show(JSON.stringify({ results: [{ label: '합산 <b>가치</b>', value: 183.61, unit: '조 원', main: true, note: '총 48,080세대' }] }));
  expect(words()).toContain('합산 <b>가치</b>183.61조 원총 48,080세대');
  expect(host.querySelector('b')).toBeNull();
});

test('a line to go on with is said in the chat', async () => {
  expect(nextLines('- 하나\n2. 둘\n\n셋\n넷\n다섯')).toEqual(['하나', '둘', '셋', '넷']);
  await act(async () => { root.render(<SayInChat.Provider value={(line) => { said.push(line); }}><ChatNext text={'- 시나리오 더 보여 줘'} /></SayInChat.Provider>); });
  await act(async () => { (host.querySelector('[data-elanous-next-line]') as HTMLElement).click(); });
  expect(said).toEqual(['시나리오 더 보여 줘']);
});

test('the examples told to the AI are blocks the chat can draw', () => {
  const example = /JSON, a calculator that works in the chat: (\{.*?\]\})\. An input/.exec(CHAT_SHOWS_PROMPT)?.[1];
  expect(liveOf(example ?? '')?.results.map((one) => one.of({ price: 100 }).toFixed(2))).toEqual(['29.90', '2.99']);
});
