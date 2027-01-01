// PHONE-APP-B — the parts of an answer at phone width: chart, buttons, steps, the card of an app, and the one-row message box.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { parseHTML } from 'linkedom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { chartFromBlock, chartView } from '@/lib/chat-chart';
import { PhoneLook } from '@/lib/phone-look';
import { ChatChart } from './ChatChart';
import { ChatChoices, DraftInChat, SayInChat } from './ChatChoices';
import { InstantAppCard } from './InstantAppCard';
import { chartWords } from './PhoneChart';
import { StepLine } from './StepList';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MutationObserver', 'ResizeObserver', 'localStorage', 'sessionStorage'] as const;
const before = Object.fromEntries(names.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
const asked: unknown[] = [];
const store = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
let host: HTMLElement;
let root: import('react-dom/client').Root;
class Watch { constructor(private readonly tell: (entries: unknown[]) => void) {} observe(): void { this.tell([{ contentRect: { width: 380 } }]); } disconnect(): void {} }
beforeAll(async () => {
  const { window } = parseHTML('<!doctype html><html lang="ko"><body><div id="root"></div></body></html>');
  Object.assign(window, { localStorage: store, sessionStorage: store, webkit: { messageHandlers: { elanousPhone: { postMessage: (wish: unknown) => asked.push(wish) } } } });
  for (const key of names) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? window : key === 'navigator' ? { userAgent: '', language: 'ko-KR' } : key === 'ResizeObserver' ? Watch : key.endsWith('Storage') ? store : (window as unknown as Record<string, unknown>)[key] });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
}, 60_000);
beforeEach(async () => { asked.length = 0; await act(async () => { root.render(null); }); });
afterAll(async () => {
  await act(async () => { root.unmount(); });
  for (const key of names) { const was = before[key]; if (was) Object.defineProperty(globalThis, key, was); else Reflect.deleteProperty(globalThis, key); }
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});
const show = async (node: ReactNode, phone = true): Promise<void> => { await act(async () => { root.render(<PhoneLook value={phone}>{node}</PhoneLook>); }); };
const press = async (what: string): Promise<void> => { await act(async () => { host.querySelector(what)!.dispatchEvent(new window.Event('click', { bubbles: true })); }); };
const SALES = 'title: 하루 매출\nunit: 만 원\nx: [월, 화, 금]\nseries: [{ name: 지난주, values: [31, 29, 52] }, { name: 이번 주, values: [34, 33, 61] }]';

test('a chart: the best value is written, the same numbers are a table, and they can be sent', async () => {
  await show(<ChatChart text={SALES} code={null} />);
  expect(host.querySelectorAll('[data-elanous-chart-mark]')).toHaveLength(6);
  expect(host.querySelector('[data-elanous-chart-best]')!.textContent).toBe('61');
  expect(host.querySelectorAll('[data-elanous-chart-tick]')).toHaveLength(0);
  await press('[data-elanous-chart-send]');
  expect(asked).toEqual([{ act: 'share', text: '하루 매출 (만 원)\n\t지난주\t이번 주\n월\t31\t34\n화\t29\t33\n금\t52\t61' }]);
  await press('[data-elanous-chart-table]');
  expect([...host.querySelectorAll('tbody tr')].map((row) => row.textContent)).toEqual(['월3134', '화2933', '금5261']);
});

test('numbers under zero, names and a line keep the chart of the desktop', async () => {
  for (const [text, marks] of [['x: [a, b]\nvalues: [1, -3]', 2], ['form: bars\nx: [a, b]\nvalues: [1, 3]', 2], ['form: line\nx: [a, b]\nvalues: [1, 3]', 1]] as const) {
    await show(<ChatChart text={text} code={null} />);
    expect(host.querySelectorAll('[data-elanous-chart-best]')).toHaveLength(0);
    expect(host.querySelectorAll('[data-elanous-chart-mark]')).toHaveLength(marks);
  }
  const read = chartFromBlock('x: [a, b]\nvalues: [1, null]');
  expect(read.ok && chartWords(chartView(read.chart))).toContain('b\t–');
});

test('answers without a picture are buttons and a press says one; with a picture, or on the desktop, they stay cards', async () => {
  const said: string[] = [];
  const list = (extra = '') => JSON.stringify({ question: '올릴까요?', many: false, choices: [{ name: '네, 올려 주세요' }, { name: '미리 볼게요' }] }).replace('}]', `${extra}}]`);
  const block = (text: string) => <SayInChat.Provider value={(line) => { said.push(line); }}><ChatChoices text={text} code={<code>CODE</code>} /></SayInChat.Provider>;
  await show(block(list()));
  expect(host.querySelectorAll('[data-elanous-choices-buttons] button')).toHaveLength(2);
  await press('[data-elanous-choice="1"]');
  expect(said).toHaveLength(1);
  expect(said[0]).toContain('네, 올려 주세요');
  expect(host.querySelectorAll('button[disabled]')).toHaveLength(2);
  await show(block(list(',"colors":["#111111","#eeeeee"]')));
  expect(host.querySelectorAll('[data-elanous-choices-buttons]')).toHaveLength(0);
  await show(block(list()), false);
  expect(host.querySelectorAll('[data-elanous-choices-say]')).toHaveLength(1);
});

test('steps: the mark, the name and the state at its place; a list that is no task list is left alone', async () => {
  const list = (text: string) => <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ li: StepLine }}>{text}</ReactMarkdown>;
  const steps = '- [x] 글씨 키우기 — 끝남\n- [ ] 소리 확인 — 하는 중\n- [ ] 내보내기';
  await show(list(steps));
  expect([...host.querySelectorAll('[data-elanous-step]')].map((one) => [one.getAttribute('data-elanous-step'), ...[...one.children].map((part) => part.textContent)]))
    .toEqual([['done', '', '글씨 키우기', '끝남'], ['open', '', '소리 확인', '하는 중'], ['open', '', '내보내기']]);
  await show(list('- 하나 — 둘'));
  expect(host.querySelectorAll('[data-elanous-step]')).toHaveLength(0);
  await show(list(steps), false);
  expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(3);
});

test('an app error opens an unsent draft with its name, version and lines', async () => {
  const app = { slug: 'notes', title: 'Notes', current: 2, versions: [{ n: 1, at: '' }, { n: 2, at: '' }] };
  const drafts: string[] = [];
  const sent: string[] = [];
  const daemon = { client: { fetchJson: async (_path: string, init?: RequestInit) => init?.method === 'POST' ? { app, added: false, version: 1 } : { app, page: '<html></html>' } } as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId: () => {}, setConfig: () => {} };
  await show(<DaemonContext.Provider value={daemon}><SayInChat.Provider value={(s) => sent.push(s)}><DraftInChat.Provider value={(s) => drafts.push(s)}><InstantAppCard block={{ slug: 'notes', title: 'Notes', html: '' }} code={null} /></DraftInChat.Provider></SayInChat.Provider></DaemonContext.Provider>, false);
  await press('[data-elanous-instant-app-open]');
  const iframe = document.querySelector('iframe')!;
  const source = {};
  Object.defineProperty(iframe, 'contentWindow', { value: source });
  for (const line of ['first error', 'second error']) {
    const event = new window.Event('message');
    Object.defineProperties(event, { source: { value: source }, data: { value: { elanous: 'app-error', line } } });
    await act(async () => { window.dispatchEvent(event); });
  }
  const buttons = document.querySelectorAll('[data-elanous-app-error]');
  expect(buttons).toHaveLength(2);
  await act(async () => { buttons[1]!.dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(drafts).toEqual(['Please help fix Notes (version 1).\n\nfirst error\nsecond error']);
  expect(sent).toEqual([]);
  expect(document.querySelector('iframe')).toBeNull();
});

test('the card of an app says which version this page is and opens the app in its place on the phone', async () => {
  const app = { slug: 'listen', title: '듣고 옮기기', current: 2, versions: [{ n: 1, at: '' }, { n: 2, at: '' }] };
  const daemon = { client: { fetchJson: async () => ({ app, added: false, version: 2 }) } as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId: () => {}, setConfig: () => {} };
  await show(<DaemonContext.Provider value={daemon}><InstantAppCard block={{ slug: 'listen', title: '듣고 옮기기', html: '' }} code={null} /></DaemonContext.Provider>);
  await act(async () => {});
  expect(host.querySelector('strong')!.textContent).toBe('버전 2');
  expect(host.textContent).toContain('버전 1도 남아 있어요');
  await press('[data-elanous-instant-app-open]');
  expect(asked).toEqual([{ act: 'open', slug: 'listen' }]);
});
