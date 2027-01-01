/// <reference types="bun" />
// EVENT-RULES — the part of the page with only the daemon client stood in for: make, try, turn on, answer, and an Elanous without this part.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { EventRules } from './EventRules';
import { screenWords } from '@/lib/screen-words';

const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Element: globalThis.Element, Node: globalThis.Node, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let chosen = '';
let root: import('react-dom/client').Root, host: HTMLElement;
beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  const { act: environment, ...rest } = originals;
  Object.assign(globalThis, rest);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = environment;
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function mount(fetchJson: (path: string, init?: RequestInit) => Promise<unknown>, fetchResponse?: (path: string) => Promise<Response>): Promise<void> {
  const daemon = { client: { fetchJson, fetchResponse } as unknown as DaemonClient, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: null, setSessionId: (id: string) => { chosen = id; } };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(EventRules))));
  await settle();
}
const press = async (label: string) => { await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click(); }); await settle(); };
const el = (id: string) => host.querySelector(`[data-el="${id}"]`);
const RULE = { id: 'r1', name: 'Front door', trigger: 'phone', action: 'notify', sentence: '', consent: 'none', on: false, tried: false, fields: [], last: null };
const LIMITS = { perMinute: 20, keepDays: 30, fields: 6 };

test('a late reminder says its original due time in the opened notice and list', async () => {
  const at = Date.parse('2027-01-05T22:00:00Z');
  Object.defineProperty(window, 'location', { configurable: true, value: { search: '?rule=r1' } });
  await mount(async () => ({ rules: [], limits: LIMITS, records: [{ id: 'e1', rule: 'r1', name: 'Reminder', at, state: 'done', text: '', why: 'reminder-late' }, { id: 'e2', rule: 'r2', name: 'On time', at, state: 'done', text: '', why: '' }] }));
  const lines = [...host.querySelectorAll('[data-el="event-rules.reminder-late"]')];
  expect(lines).toHaveLength(2);
  expect(lines.every(line => line.textContent?.startsWith('This reminder was late. It was due '))).toBe(true);
  expect(lines[0]!.textContent).toContain(new Date(at).toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }));
  expect(screenWords('This reminder was late. It was due {time}.', true, { time: '09:00' })).toBe('알림이 늦었어요. 원래 09:00에 알려 드리기로 했어요.');
  delete (window as unknown as { location?: unknown }).location;
});

test('a conditional notification preserves its destination and rejects invalid addresses', async () => {
  const sent: any[] = [];
  await mount(async (_path, init) => {
    if (!init) return { rules: [], records: [], limits: LIMITS, zone: 'UTC' };
    sent.push(JSON.parse(String(init.body)));
    return { rule: RULE, key: 'key', address: null };
  });
  await press('New');
  const change = async (node: Element, value: string) => act(async () => { const props = Object.entries(node).find(([key]) => key.startsWith('__reactProps'))![1] as any; props.onChange({ target: { value }, currentTarget: { value } }); });
  await change(host.querySelector('input')!, 'Shop');
  const radio = el('event-rules.when')!.querySelectorAll('input[type=radio]')[1]!;
  await act(async () => { (Object.entries(radio).find(([key]) => key.startsWith('__reactProps'))![1] as any).onChange(); });
  await change(el('event-rules.open')!, 'javascript:alert(1)');
  const form = el('event-rules.new')!;
  const submit = async () => { await act(async () => { (Object.entries(form).find(([key]) => key.startsWith('__reactProps'))![1] as any).onSubmit({ preventDefault() {} }); }); await settle(); };
  await submit();
  expect(sent).toEqual([]);
  expect((form.querySelector('button[type=submit]') as HTMLButtonElement).disabled).toBe(true);
  await change(el('event-rules.open')!, 'https://example.org/shop');
  await submit();
  expect(sent[0].rule.more).toEqual({ open: 'https://example.org/shop', when: { days: [0, 1, 2, 3, 4, 5, 6], time: { start: '09:00', end: '18:00' }, comparisons: [] } });
});

test('Gmail callback is consumed once, removed from the address and opens mail setup', async () => {
  const sent: any[] = [], replacements: string[] = [];
  Object.defineProperty(window, 'location', { configurable: true, value: { href: 'http://localhost:12345/app/automations/?code=approved&state=state', search: '?code=approved&state=state' } });
  Object.defineProperty(window, 'history', { configurable: true, value: { replaceState: (_: unknown, __: string, path: string) => replacements.push(path) } });
  await mount(async (_path, init) => {
    if (!init) return { rules: [], records: [], limits: LIMITS, mail: true, mailboxes: sent.length ? [{ id: 'gmail:opaque', name: 'me@example.test' }] : [] };
    const body = JSON.parse(String(init.body)); sent.push(body); return { joined: 'me@example.test' };
  });
  expect(sent).toEqual([{ do: 'mail-connect-complete', callback: 'http://localhost:12345/app/automations/?code=approved&state=state' }]);
  expect(replacements).toEqual(['/app/automations/']);
  expect(el('event-rules.mail')!.textContent).toContain('Gmail connected · me@example.test');
  expect(host.textContent).not.toContain('approved');
  delete (window as unknown as { location?: unknown }).location;
  delete (window as unknown as { history?: unknown }).history;
});

test('mail setup offers consent and sends the owner-only start request', async () => {
  const sent: unknown[] = [];
  await mount(async (_path, init) => {
    if (!init) return { rules: [], records: [], limits: LIMITS, mail: true };
    sent.push(JSON.parse(String(init.body))); throw new Error('offline');
  });
  await press('New'); await press('When a named mail arrives');
  expect(el('event-rules.mail')!.textContent).toContain('Only matching messages are opened.');
  await press('Connect Gmail');
  expect(sent).toEqual([{ do: 'mail-connect-start' }]);
  expect(el('event-rules.problem')!.textContent).toContain('offline');
});

test('a computer without a Google client does not offer mail', async () => {
  await mount(async () => ({ rules: [], records: [], limits: LIMITS, mail: false }));
  await press('New');
  expect(host.textContent).toContain('When my phone tells it'); expect(host.textContent).not.toContain('When a named mail arrives'); expect(host.textContent).not.toContain('Connect Gmail');
});

test('a new rule cannot be turned on before a try, and its value goes away with the card', async () => {
  let rule = { ...RULE }; const sent: any[] = [];
  await mount(async (_path, init) => {
    if (!init) return { rules: [rule], records: [], limits: LIMITS };
    const body = JSON.parse(String(init.body)); sent.push(body.do);
    if (body.do === 'new-address') return { rule, key: 'the-secret-value', address: 'https://computer.example.ts.net/v1/event-rules/in' };
    rule = { ...rule, tried: true, on: body.do === 'on' };
    return body.do === 'try' ? { rule, cases: [{ said: 'An ordinary event', takes: '', asks: null, same: false }] } : { rule };
  });
  expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Turn on')).toBe(false);
  await press('New secret value');
  expect(sent).toEqual([]);
  await press('Make a new one');
  expect(el('event-rules.address')!.textContent).toContain('the-secret-value');
  await press('Try it');
  expect(host.textContent).not.toContain('the-secret-value');
  expect(el('event-rules.tried')!.textContent).toContain('An ordinary event');
  await act(async () => { [...el('event-rules.tried')!.querySelectorAll('button')].find((b) => b.textContent === 'Turn on')!.click(); }); await settle();
  expect(sent).toEqual(['new-address', 'try', 'on']);
  expect(el('event-rules.tried')).toBeNull();
});

test('the form creates a one-off reminder for the phone', async () => {
  const sent: any[] = [];
  await mount(async (path, init) => {
    if (path === '/v1/actions') return { actions: [] };
    if (init) { sent.push(JSON.parse(String(init.body))); return { rule: { ...RULE, trigger: 'time', on: true }, key: null, address: null }; }
    return { rules: [], records: [], limits: LIMITS };
  });
  await press('New'); await press('At a reminder time');
  const input = async (node: Element, value: string) => act(async () => { const props = Object.entries(node).find(([key]) => key.startsWith('__reactProps'))![1] as any; props.onChange({ target: { value }, currentTarget: { value }, defaultPrevented: false }); });
  await input(host.querySelector('input')!, 'Passport');
  await input(host.querySelector('input[type="date"]')!, '2027-01-01');
  await input(host.querySelector('input[type="time"]')!, '09:30');
  await act(async () => { const form = el('event-rules.new')!; (Object.entries(form).find(([key]) => key.startsWith('__reactProps'))![1] as any).onSubmit({ preventDefault: () => undefined }); }); await settle();
  expect(sent[0].rule).toMatchObject({ name: 'Passport', trigger: 'time', action: 'notify', target: 'phone', date: '2027-01-01', time: '09:30' });
  expect(sent[0].rule.timezone).toBeTruthy();
  expect(screenWords('At a reminder time', true)).toBe('정한 시간에 알려 주기');
});

test('reminder days and conditional days stay independent in the form', async () => {
  const sent: any[] = [];
  await mount(async (path, init) => {
    if (path === '/v1/actions') return { actions: [] };
    if (init) { sent.push(JSON.parse(String(init.body))); return { rule: { ...RULE, trigger: 'time', on: true }, key: null, address: null }; }
    return { rules: [], records: [], limits: LIMITS, zone: 'UTC' };
  });
  await press('New'); await press('At a reminder time');
  const input = host.querySelector('input')!;
  await act(async () => { (Object.entries(input).find(([key]) => key.startsWith('__reactProps'))![1] as any).onChange({ target: { value: 'Passport' }, currentTarget: { value: 'Passport' } }); });
  await press('Reminder on selected days');
  const monday = el('event-rules.time')!.querySelectorAll('input[type=checkbox]')[1]!;
  await act(async () => { (Object.entries(monday).find(([key]) => key.startsWith('__reactProps'))![1] as any).onChange({ target: { checked: true } }); });
  const radio = el('event-rules.when')!.querySelectorAll('input[type=radio]')[1]!;
  await act(async () => { (Object.entries(radio).find(([key]) => key.startsWith('__reactProps'))![1] as any).onChange(); });
  await act(async () => { const form = el('event-rules.new')!; (Object.entries(form).find(([key]) => key.startsWith('__reactProps'))![1] as any).onSubmit({ preventDefault() {} }); }); await settle();
  expect(sent[0].rule.days).toEqual([1]);
  expect(sent[0].rule.more.when.days).toEqual([0, 1, 2, 3, 4, 5, 6]);
});

test('a rule selects an action and explicitly binds only named event fields', async () => {
  const sent: any[] = [];
  await mount(async (path, init) => {
    if (path === '/v1/actions') return { actions: [{ id: 'keep', kind: 'keep', title: { ko: '갈무리', en: 'Save action' } }] };
    if (init) { sent.push(JSON.parse(String(init.body))); return { rule: { ...RULE, action: 'run' }, key: 'key', address: null }; }
    return { rules: [], records: [], limits: LIMITS };
  });
  await press('New'); await press('Run an action from my list');
  expect(el('event-rules.action')!.textContent).toContain('Save action');
  const input = async (node: Element, value: string) => act(async () => { const props = Object.entries(node).find(([key]) => key.startsWith('__reactProps'))![1] as any; props.onChange({ target: { value }, currentTarget: { value }, defaultPrevented: false }); });
  await input(host.querySelector('input')!, 'Save it');
  await input(host.querySelector('input[placeholder="For example: message"]')!, 'message, url');
  const selects = () => [...el('event-rules.action')!.querySelectorAll('select')];
  const choose = async (select: HTMLSelectElement, value: string) => act(async () => { const props = Object.entries(select).find(([key]) => key.startsWith('__reactProps'))![1] as any; props.onChange({ target: { value } }); });
  await choose(selects()[0]!, 'keep');
  await choose(selects()[1]!, 'message'); await choose(selects()[2]!, 'url');
  await act(async () => { const form = el('event-rules.new')!; (Object.entries(form).find(([key]) => key.startsWith('__reactProps'))![1] as any).onSubmit({ preventDefault: () => undefined }); }); await settle();
  expect(sent[0].rule).toMatchObject({ action: 'run', actionId: 'keep', fields: ['message', 'url'], values: {}, bindings: { text: 'message', link: 'url' } });
});

test('an action list read failure cannot create a run rule', async () => {
  await mount(async (path) => { if (path === '/v1/actions') throw new Error('offline'); return { rules: [], records: [], limits: LIMITS }; });
  await press('New'); await press('Run an action from my list');
  expect(el('event-rules.action')!.textContent).toContain('Could not load actions. Close this form and try again.');
  expect([...host.querySelectorAll('button')].find((one) => one.textContent === 'Create')!.disabled).toBe(true);
});

test('a missing action is shown in English and has a Korean translation', async () => {
  await mount(async () => ({ rules: [], records: [{ id: 'e', rule: 'r', name: 'Rule', at: 1, state: 'failed', why: 'action-gone', text: '' }], limits: LIMITS }));
  expect(el('event-rules.records')!.textContent).toContain('Action is gone');
  expect(screenWords('Action is gone', true)).toBe('행동이 없어졌어요');
  expect(screenWords('Choose an action', true)).toBe('행동 고르기');
});

test('a question is answered with the very question that was shown', async () => {
  const sent: any[] = []; let state = 'asking';
  await mount(async (path, init) => {
    if (init) { sent.push([path, JSON.parse(String(init.body))]); state = 'done'; return {}; }
    if (path === '/v1/graph-approvals/event-rule-run/run-1') return { items: [{ graphId: 'event-rule-run', runId: 'run-1', nodeId: 'ask', since: 's1', message: 'Fix it?' }] };
    if (path !== '/v1/event-rules') throw new Error(`the page asked for ${path}`); // the list of all questions is old and shows one of several alike
    return { rules: [RULE], records: [{ id: 'e1', rule: 'r1', name: 'Alarm', at: 1, state, text: '', run: 'run-1' }], limits: LIMITS };
  });
  expect(el('event-rules.question')!.textContent).toContain('Fix it?');
  await press('Yes, this once');
  expect(sent).toEqual([['/v1/graph-approvals/event-rule-run/run-1', { decision: 'approved', nodeId: 'ask', since: 's1' }]]);
  expect(el('event-rules.question')).toBeNull();
});

test('an Elanous without this part shows nothing, a broken one says so', async () => {
  await mount(async () => { throw new Error('Not Found'); });
  expect(host.textContent).toBe('');
  await act(async () => { root.unmount(); }); root = (await import('react-dom/client')).createRoot(host);
  await mount(async () => { throw new Error('daemon offline'); });
  expect(el('event-rules.error')!.textContent).toContain('daemon offline');
});

test('a place is one name and one way, and nothing else is asked for', async () => {
  const sent: any[] = [], rule = { ...RULE, trigger: 'place', place: 'Office', way: 'left' };
  await mount(async (_path, init) => { if (!init) return { rules: [rule], records: [], limits: LIMITS }; sent.push(JSON.parse(String(init.body))); return { rule, key: 'the-secret-value', address: 'https://computer.example.ts.net/v1/event-rules/in' }; });
  expect(el('event-rules.list')!.textContent).toContain('When I leave: Office');
  await press('New'); await press('When I arrive or leave');
  expect(el('event-rules.new')!.textContent).toContain('Where the place is stays on your phone.');
  expect(el('event-rules.new')!.textContent).not.toContain('Values to show with it');
  expect([...host.querySelectorAll('button')].find((b) => b.textContent === 'Create')!.hasAttribute('disabled')).toBe(true);
  expect(sent).toEqual([]);
});

test('a rule of this computer is not tried until the person asks', async () => {
  const sent: any[] = []; let rules: any[] = []; const rule = { ...RULE, trigger: 'inside', inside: 'job_done' };
  await mount(async (_path, init) => {
    if (!init) return { rules, records: [], limits: LIMITS, inside: ['job_done', 'job_failed'] };
    const body = JSON.parse(String(init.body)); sent.push(body); rules = [rule];
    return body.do === 'add' ? { rule, key: null, address: null } : { rule, cases: [{ said: 'An ordinary event', takes: '', asks: null, same: false }] };
  });
  await press('New'); await press('When something ends in Elanous');
  expect(host.textContent).not.toContain('A server is in trouble');
  await press('A job I gave could not be done');
  const input = el('event-rules.new')!.querySelector('input')!, props = Object.entries(input).find(([key]) => key.startsWith('__reactProps'))![1] as any;
  await act(async () => { props.onChange({ target: { value: 'Tell me' }, currentTarget: { value: 'Tell me' }, nativeEvent: {} }); });
  const form = el('event-rules.new')!, submit = (Object.entries(form).find(([key]) => key.startsWith('__reactProps'))![1] as any).onSubmit;
  await act(async () => { submit({ preventDefault: () => undefined }); }); await settle(); await settle();
  expect(sent[0].rule).toMatchObject({ trigger: 'inside', inside: 'job_failed' }); expect(sent).toHaveLength(1);
  expect(el('event-rules.address')).toBeNull(); expect(el('event-rules.tried')).toBeNull();
  expect(el('event-rules.list')!.textContent).toContain('Off until you try it');
  await press('Try it');
  expect(sent[1]).toEqual({ do: 'try', id: 'r1' }); expect(el('event-rules.tried')).not.toBeNull();
  expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'New secret value')).toBe(false);
});

test('a rule set to the phone says so, and a computer no phone listens to says that too', async () => {
  await mount(async () => ({ rules: [{ ...RULE, target: 'phone' }], records: [], limits: LIMITS, inside: [], phones: 0 }));
  expect(el('event-rules.list')!.textContent).toContain('On my phone');
  await press('New'); expect(el('event-rules.no-phone')).toBeNull();
  await press('On my phone'); expect(el('event-rules.no-phone')!.textContent).toContain('No phone takes notices');
  await press('Put it into Saved'); expect(host.textContent).not.toContain('Where should it arrive?');
});

test('a page on a phone cannot allow what cannot be undone; it can still say no', async () => {
  let irreversible = true; const at = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!, labels = () => [...el('event-rules.question')!.querySelectorAll('button')].map((b) => b.textContent);
  const answers = async (path: string) => path === '/v1/graph-approvals/event-rule-run/run-1' ? { items: [{ graphId: 'event-rule-run', runId: 'run-1', nodeId: 'ask', since: 's1', message: 'Delete it?', irreversible }] }
    : { rules: [RULE], records: [{ id: 'e1', rule: 'r1', name: 'Alarm', at: 1, state: 'asking', text: '', run: 'run-1' }], limits: LIMITS };
  try {
    await mount(answers); expect(labels()).toEqual(['No', 'Yes, this once']); expect(el('event-rules.final')!.textContent).toBe('This cannot be undone.');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) Mobile' } });
    await act(async () => { root.render(null); }); await mount(answers); expect(labels()).toEqual(['No']); expect(el('event-rules.final')!.textContent).toContain('Elanous app');
    irreversible = false; await act(async () => { root.render(null); }); await mount(answers); expect(labels()).toEqual(['No', 'Yes, this once']); expect(el('event-rules.final')).toBeNull();
  } finally { Object.defineProperty(globalThis, 'navigator', at); }
});

test('the result comes only after one press at this very rule', async () => {
  const sent: any[] = []; let rule: any = { ...RULE, action: 'work', target: 'phone', sentence: 'Look', results: false };
  await mount(async (_path, init) => { if (init) { const body = JSON.parse(String(init.body)); sent.push(body); rule = { ...rule, results: body.do === 'results' }; } return { rules: [rule], records: [], limits: LIMITS, inside: [], phones: 1 }; });
  await press('New'); await press('Give Elanous a job'); expect(el('event-rules.results')).toBeNull();
  await press('On my phone'); expect((el('event-rules.results') as HTMLInputElement).checked).toBe(false); await press('Cancel'); expect(el('event-rules.new')).toBeNull();
  await press('Tell me the result too'); await settle(); expect(sent).toEqual([{ do: 'results', id: 'r1' }]);
  expect(el('event-rules.list')!.textContent).toContain('The result too'); await press('Without the result'); expect(sent[1]).toEqual({ do: 'no-results', id: 'r1' });
});

test('«Turn off» and «Turn on» of a rule are really sent', async () => {
  const sent: any[] = []; let rule: any = { ...RULE, tried: true, on: true };
  await mount(async (_path, init) => { if (init) { const body = JSON.parse(String(init.body)); sent.push(body); rule = { ...rule, on: body.do === 'on' }; } return { rules: [rule], records: [], limits: LIMITS }; });
  await press('Turn off'); await settle(); expect(sent).toEqual([{ do: 'off', id: 'r1' }]); expect(el('event-rules.list')!.querySelector('li')!.dataset.on).toBe('false');
  await press('Turn on'); await settle(); expect(sent[1]).toEqual({ do: 'on', id: 'r1' });
});

const WORKED = (work: object, state = 'done') => ({ rules: [{ ...RULE, action: 'work', sentence: 'Look', on: true, last: { at: 1, state } }], records: [{ id: 'e2', rule: 'r1', name: 'Orders', at: 2, state, text: 'order_number: 7', work: { asks: [], results: [], ...work } }, { id: 'e1', rule: 'other', name: 'Other', at: 1, state: 'done', text: '' }], limits: LIMITS });

test('a notice opens what came of the work: the answer itself, and the chat it can go on in', async () => {
  Object.assign(globalThis.window, { location: { search: '?rule=r1' } });
  const read: string[] = [];
  await mount(async () => WORKED({ session: 'talk 1', results: [{ kind: 'report', title: 'Look', url: '/v1/exec-requests/x/files/result.md' }, { kind: 'pdf', title: 'orders.pdf', url: '/v1/exec-requests/x/files/orders.pdf' }] }), async (path) => { read.push(path); return new Response('Three orders came in.'); });
  await settle();
  const ended = el('event-rules.ended')!;
  expect(ended.textContent).toContain('Three orders came in.'); expect(ended.textContent).toContain('order_number: 7'); expect(read).toEqual(['/v1/exec-requests/x/files/result.md']);
  expect([...ended.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/chat?session=talk%201']); expect([...ended.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['orders.pdf', 'Delete', 'Close']);
  await act(async () => { (Object.entries(ended.querySelector('a')!).find(([key]) => key.startsWith('__reactProps'))![1] as any).onClick({ defaultPrevented: true, preventDefault: () => undefined, currentTarget: ended.querySelector('a'), nativeEvent: {} }); }); expect(chosen).toBe('talk 1'); // the address alone opens the last chat: this page is already loaded
  await press('Close'); expect(el('event-rules.ended')).toBeNull(); await press('See the result'); expect(el('event-rules.ended')).not.toBeNull();
});

test('a result is deleted after one more press, and then it is not on the page', async () => {
  Object.assign(globalThis.window, { location: { search: '?rule=r1' } });
  const sent: unknown[] = []; let there = true;
  await mount(async (_path, init) => { if (init) { sent.push(JSON.parse(String(init.body))); there = false; return { ok: true }; } const all = WORKED({ session: 'talk 1', results: [{ kind: 'report', title: 'Look', url: '/v1/exec-requests/x/files/result.md' }] }); return there ? all : { ...all, records: all.records.slice(1) }; }, async () => new Response('Three orders came in.'));
  await settle(); const inside = (label: string) => act(async () => { const button = [...el('event-rules.ended')!.querySelectorAll('button')].filter((one) => one.textContent === label).at(-1)!; (Object.entries(button).find(([key]) => key.startsWith('__reactProps'))![1] as any).onClick({}); });
  await inside('Delete'); expect(sent).toEqual([]); expect(el('event-rules.forget')!.textContent).toContain('The conversation stays in the chat.');
  await inside('Keep'); expect(el('event-rules.forget')).toBeNull();
  await inside('Delete'); await inside('Delete'); await settle(); expect(sent).toEqual([{ do: 'forget', id: 'e2' }]);
  expect(el('event-rules.ended')).toBeNull(); expect(el('event-rules.records')!.textContent).not.toContain('Orders');
});

test('a record whose work is not here any more can still be deleted', async () => {
  Object.assign(globalThis.window, { location: { search: '' } }); const sent: unknown[] = [];
  await mount(async (_path, init) => { if (init) { sent.push(JSON.parse(String(init.body))); return { ok: true }; } return { rules: [], records: [{ id: 'e2', rule: 'r1', name: 'Orders', at: 2, state: 'done', text: '', why: 'work:gone' }, { id: 'e1', rule: 'r1', name: 'Other', at: 1, state: 'done', text: '', why: '' }], limits: LIMITS }; });
  expect(host.querySelectorAll('[data-el="event-rules.orphan"]').length).toBe(1);
  await press('Delete'); expect(sent).toEqual([]); await press('Delete'); expect(sent).toEqual([]);
  await press('Delete');
  expect(sent).toEqual([{ do: 'forget', id: 'e2' }]);
});

test('work that failed says so and why; a question in the middle of it is answered here', async () => {
  Object.assign(globalThis.window, { location: { search: '' } });
  await mount(async () => WORKED({ why: 'no brain is connected' }, 'failed'));
  expect(el('event-rules.ended')).toBeNull(); expect(el('event-rules.records')!.textContent).toContain('It could not be done'); await press('See why');
  expect(el('event-rules.ended')!.textContent).toContain('no brain is connected');
  await act(async () => { root.render(null); });
  await mount(async (path) => path === '/v1/graph-approvals/short-text/r9' ? { items: [{ graphId: 'short-text', runId: 'r9', nodeId: 'ok', since: 's', message: 'Is this text good?' }] } : WORKED({ asks: [{ graphId: 'short-text', runId: 'r9', message: 'Is this text good?' }] }, 'running'));
  expect(el('event-rules.question')!.textContent).toContain('Is this text good?'); expect(el('event-rules.records')!.textContent).toContain('Waiting for your answer');
});

test('who can reach the address is said before the rule is made, and one line is all there is to paste', async () => {
  let rule: any = { ...RULE, trigger: 'server', on: true, last: { at: 1, state: 'refused', why: 'unreadable' } };
  await mount(async (_path, init) => init ? { rule, key: 'the-secret-value', address: 'https://computer.example.ts.net/v1/event-rules/in' } : { rules: [rule], records: [], limits: LIMITS });
  expect(el('event-rules.list')!.textContent).toContain('it could not be read'); await act(async () => { root.render(null); }); rule = { ...rule, last: null };
  await mount(async (_path, init) => init ? { rule, key: 'the-secret-value', address: 'https://computer.example.ts.net/v1/event-rules/in' } : { rules: [rule], records: [], limits: LIMITS });
  expect(el('event-rules.list')!.textContent).toContain('Nothing has come in yet');
  await press('New'); expect(el('event-rules.reach')).toBeNull(); await press('When a server or a program tells it'); expect(el('event-rules.reach')!.textContent).toContain('cannot reach it yet'); await press('Cancel');
  await press('New secret value'); await press('Make a new one');
  expect(el('event-rules.address')!.querySelector('code')!.textContent).toBe('https://computer.example.ts.net/v1/event-rules/in/the-secret-value'); expect(el('event-rules.reach')).not.toBeNull();
});

test('short values for the AI are off until the person names them, and the last real value stands beside each name', async () => {
  const sent: any[] = []; let rule: any = { ...RULE, trigger: 'server', action: 'work', sentence: 'Look at this order', consent: 'ask', tried: true, on: true, fields: ['order_number', 'note'], tell: [],
    examples: { order_number: { value: '1042', told: true }, note: { value: 'please hurry', told: false } } };
  const record = { id: 'e1', rule: RULE.id, name: 'Orders', at: 1, state: 'done', text: 'order_number: 1042', told: { given: { order_number: '1042' }, left: ['note'] }, work: { asks: [], results: [] } };
  await mount(async (_path, init) => {
    if (!init) return { rules: [rule], records: [record], limits: { ...LIMITS, tell: 5 } };
    const body = JSON.parse(String(init.body)); sent.push(body); rule = { ...rule, tell: body.tell }; return { rule };
  });
  expect(el('event-rules.told')!.textContent).toBe('Told to the AI: order_number: 1042 · Not told to the AI: note');
  await press('Values for the AI');
  expect((el('event-rules.tell-on') as HTMLInputElement).checked).toBe(false);
  expect(el('event-rules.telling')).toBeNull();
  const props = (id: string) => Object.entries(el(id)!).find(([key]) => key.startsWith('__reactProps'))![1] as any;
  await act(async () => { props('event-rules.tell-on').onChange({ target: { checked: true } }); }); await settle();
  expect(el('event-rules.telling')!.textContent).toContain('Last value: 1042');
  expect(el('event-rules.telling')!.textContent).toContain('Not told, not a short code: please hurry');
  await act(async () => { props('event-rules.tell').onSubmit({ preventDefault: () => undefined }); }); await settle();
  expect(sent).toEqual([{ do: 'tell', id: RULE.id, tell: ['order_number', 'note'] }]);
  expect(el('event-rules.tell')).toBeNull();
  expect(el('event-rules.list')!.textContent).toContain('The AI sees: order_number, note');
});

test('ready examples hide unavailable mail, take one blank, try, and turn off until enabled', async () => {
  const sent: any[] = []; let rule: any = null;
  const ready = [
    { id: 'morning-reading', title: 'Read my board every morning', description: 'Start with the sentence you want Elanous to use.', blank: 'name', rule: { name: '', trigger: 'phone', action: 'work', sentence: 'Read my board and give me the short version', target: 'here', fields: [], lang: 'en' } },
    { id: 'office-arrival', title: 'When I arrive at the office', description: 'Choose the place your phone already knows.', blank: 'place', rule: { name: 'Office arrival', trigger: 'place', action: 'notify', way: 'arrived', place: '', target: 'here', lang: 'en' } },
    { id: 'server-sick', title: 'Tell me when a server is sick', description: 'Name this rule; the sender can add a short message later.', blank: 'name', rule: { name: '', trigger: 'server', action: 'work', sentence: 'Look at my server and tell me what needs attention', target: 'here', fields: ['message'], lang: 'en' } },
    { id: 'long-work', title: 'When a long job is finished', description: 'Give it a name and Elanous will keep the result here.', blank: 'name', rule: { name: '', trigger: 'inside', inside: 'job_done', action: 'notify', target: 'here', lang: 'en' } },
    { id: 'order-arrives', title: 'When an order arrives', description: 'Name the rule; the sender can include its order number.', blank: 'name', rule: { name: '', trigger: 'phone', action: 'notify', target: 'here', fields: ['order_number'], lang: 'en' } },
  ];
  await mount(async (_path, init) => {
    if (!init) return { rules: rule ? [rule] : [], records: [], limits: LIMITS, inside: ['job_done'], ready };
    const body = JSON.parse(String(init.body)); sent.push(body.do);
    if (body.do === 'add') { rule = { ...RULE, ...body.rule, id: 'r-ready', tried: false, on: false }; return { rule, key: 'ready-key', address: 'ready-address' }; }
    if (body.do === 'try') { rule = { ...rule, tried: true }; return { rule, cases: [{ said: 'An ordinary event', takes: '', asks: null, same: false }] }; }
    rule = { ...rule, on: body.do === 'on' }; return { rule };
  });
  expect(host.querySelector('[data-ready="parcel-mail"]')).toBeNull();
  expect(host.querySelectorAll('[data-ready]').length).toBe(5);
  await act(async () => { (host.querySelector('[data-ready="office-arrival"]') as HTMLButtonElement).click(); }); await settle();
  const form = el('event-rules.new')!;
  const place = form.querySelectorAll('input')[2]!;
  const props = Object.entries(place).find(([key]) => key.startsWith('__reactProps'))![1] as any;
  await act(async () => { props.onChange({ target: { value: 'Office' }, currentTarget: { value: 'Office' }, nativeEvent: {} }); }); await settle();
  expect(el('event-rules.new')).not.toBeNull(); expect([...host.querySelectorAll('button')].map((button) => button.textContent)).toContain('Create');
  const submit = (Object.entries(el('event-rules.new')!).find(([key]) => key.startsWith('__reactProps'))![1] as any).onSubmit;
  await act(async () => { submit({ preventDefault: () => undefined }); }); await settle(); await settle(); await press('Try it');
  expect(host.textContent).toContain('Off'); expect(host.textContent).toContain('Turn on');
  await press('Turn on');
  expect(sent).toEqual(['add', 'try', 'on']); expect(host.querySelector('[data-on="true"]')).not.toBeNull();
});

test('a new owner can take three ready examples and reopen the folded cards', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 402 }); Object.defineProperty(window, 'innerHeight', { configurable: true, value: 874 });
  const sent: any[] = []; let rules: any[] = [];
  const ready = [
    { id: 'morning-reading', title: 'Read my board every morning', description: 'Start with the sentence you want Elanous to use.', blank: 'name', rule: { name: '', trigger: 'phone', action: 'work', sentence: 'Read my board and give me the short version', target: 'here', fields: [], lang: 'en' } },
    { id: 'office-arrival', title: 'When I arrive at the office', description: 'Choose the place your phone already knows.', blank: 'place', rule: { name: 'Office arrival', trigger: 'place', action: 'notify', way: 'arrived', place: '', target: 'here', lang: 'en' } },
    { id: 'server-sick', title: 'Tell me when a server is sick', description: 'Name this rule; the sender can add a short message later.', blank: 'name', rule: { name: '', trigger: 'server', action: 'work', sentence: 'Look at my server and tell me what needs attention', target: 'here', fields: ['message'], lang: 'en' } },
  ];
  await mount(async (_path, init) => {
    if (!init) return { rules, records: [], limits: LIMITS, inside: ['job_done'], ready };
    const body = JSON.parse(String(init.body)); sent.push(body.do);
    if (body.do === 'add') { const made = { ...RULE, ...body.rule, id: `r${rules.length + 1}`, tried: false, on: false }; rules = [...rules, made]; return { rule: made, key: 'ready-key', address: 'ready-address' }; }
    const current = rules.at(-1)!; const next = { ...current, ...(body.do === 'try' ? { tried: true } : { on: true }) }; rules = rules.map((one) => one.id === current.id ? next : one);
    return body.do === 'try' ? { rule: next, cases: [{ said: 'An ordinary event', takes: '', asks: null, same: false }] } : { rule: next };
  });
  const fillAndSubmit = async (id: string, value: string) => {
    await act(async () => { (host.querySelector(`[data-ready="${id}"]`) as HTMLButtonElement).click(); }); await settle();
    const input = el('event-rules.new')!.querySelectorAll('input')[id === 'office-arrival' ? 2 : 0]!;
    const props = Object.entries(input).find(([key]) => key.startsWith('__reactProps'))![1] as any;
    await act(async () => { props.onChange({ target: { value }, currentTarget: { value }, nativeEvent: {} }); }); await settle();
    const submit = (Object.entries(el('event-rules.new')!).find(([key]) => key.startsWith('__reactProps'))![1] as any).onSubmit;
    await act(async () => { submit({ preventDefault: () => undefined }); }); await settle(); await settle(); await press('Try it'); await press('Turn on');
  };
  await fillAndSubmit('morning-reading', 'Morning board');
  await fillAndSubmit('office-arrival', 'Office');
  await fillAndSubmit('server-sick', 'Server watch');
  expect(sent).toEqual(['add', 'try', 'on', 'add', 'try', 'on', 'add', 'try', 'on']);
  expect(el('event-rules.ready')).toBeNull(); expect(host.textContent).toContain('예시 보기');
  await press('예시 보기'); expect(el('event-rules.ready')).not.toBeNull();
});

test('a proposed rule keeps the notice address and late setting while refusing invalid submissions', async () => {
  const sent: any[] = [];
  let unsupported = true;
  await mount(async (path, init) => {
    if (!init) return { rules: [], records: [], limits: LIMITS };
    const body = JSON.parse(String(init.body)); sent.push({ path, body });
    if (path.endsWith('/propose')) return { input: { name: 'Server notice', trigger: 'server', action: 'notify' }, summary: 'Server notice', missing: [], unsupported };
    return { rule: { ...RULE, name: 'Server notice' }, key: null, address: null, cases: [] };
  });
  await press('New');
  const props = (element: Element) => Object.entries(element).find(([key]) => key.startsWith('__reactProps'))![1] as any;
  const change = async (element: Element, value: string) => { await act(async () => { props(element).onChange({ target: { value }, currentTarget: { value }, nativeEvent: {} }); }); };
  await change(host.querySelector('input[placeholder="For example: when a job is done, tell me"]')!, 'when a server fails, tell me');
  await press('Understand this sentence');
  const submit = async () => { await act(async () => { props(el('event-rules.new')!).onSubmit({ preventDefault: () => undefined }); }); await settle(); };
  await change(el('event-rules.open')!, 'https://example.org/notice');
  await submit();
  expect(sent.filter((one) => one.path === '/v1/event-rules')).toEqual([]);
  unsupported = false;
  await press('Understand this sentence');
  await change(el('event-rules.open')!, 'javascript:alert(1)');
  await submit();
  expect(sent.filter((one) => one.path === '/v1/event-rules')).toEqual([]);
  await change(el('event-rules.open')!, 'https://example.org/notice');
  await change(host.querySelector('input[type="number"]')!, '10');
  await submit();
  expect(sent.filter((one) => one.path === '/v1/event-rules')[0].body.rule).toMatchObject({ name: 'Server notice', more: { late: 10, open: 'https://example.org/notice' } });
  expect(screenWords('Open this address when I press the notice (optional)', true)).toBe('알림을 누르면 이 주소 열기 (선택)');
  expect(screenWords('Describe it in one sentence', true)).toBe('한 문장으로 알려 주세요');
});

test('a sentence proposal retains the newer late limit validation and sends it on creation', async () => {
  const sent: any[] = [];
  await mount(async (path, init) => {
    if (!init) return { rules: [], records: [], limits: LIMITS };
    const body = JSON.parse(String(init.body)); sent.push({ path, body });
    if (path.endsWith('/propose')) return { input: { name: 'Server notice', trigger: 'server', action: 'notify' }, summary: 'Server notice', missing: [] };
    return { rule: { ...RULE, name: 'Server notice' }, key: null, address: null, cases: [] };
  });
  await press('New');
  const props = (element: Element) => Object.entries(element).find(([key]) => key.startsWith('__reactProps'))![1] as any;
  const sentence = host.querySelector('input[placeholder="For example: when a job is done, tell me"]')!;
  await act(async () => { props(sentence).onChange({ target: { value: 'when a server fails, tell me' }, currentTarget: { value: 'when a server fails, tell me' }, nativeEvent: {} }); });
  await press('Understand this sentence');
  expect(el('event-rules.understanding')!.textContent).toContain('Server notice');
  expect(sent[0]).toEqual({ path: '/v1/event-rules/propose', body: { sentence: 'when a server fails, tell me' } });
  const late = host.querySelector('input[type="number"]')!;
  await act(async () => { props(late).onChange({ target: { value: '61' }, currentTarget: { value: '61' }, nativeEvent: {} }); });
  expect([...host.querySelectorAll('button')].find((b) => b.textContent === 'Create')!.disabled).toBe(true);
  await act(async () => { props(late).onChange({ target: { value: '10' }, currentTarget: { value: '10' }, nativeEvent: {} }); });
  await act(async () => { props(el('event-rules.new')!).onSubmit({ preventDefault: () => undefined }); }); await settle();
  expect(sent[1].body.rule).toMatchObject({ name: 'Server notice', trigger: 'server', action: 'notify', more: { late: 10 } });
});

test('a rule can rest for today only, shows midnight return, and resting records can be retried', async () => {
  const sent: any[] = [];
  let rule: any = { ...RULE, tried: true, on: true };
  await mount(async (_path, init) => {
    if (!init) return { rules: [rule], records: [{ id: 'ev1', rule: 'r1', name: 'Rule', at: 1, state: 'resting', text: 'msg: hi', retryable: true }], limits: LIMITS };
    const body = JSON.parse(String(init.body));
    sent.push(body);
    if (body.do === 'rest') rule = { ...rule, more: { restUntil: body.until } };
    if (body.do === 'unrest') rule = { ...rule, more: {} };
    return { rule };
  });
  expect(el('event-rules.rest')!.textContent).toBe('Rest today only');
  expect(el('event-rules.records')!.textContent).toContain('Not done: resting today');
  expect(el('event-rules.again')!.textContent).toBe('Do now');
  await press('Rest today only');
  expect(sent[0].do).toBe('rest');
  expect(sent[0].id).toBe('r1');
  expect(typeof sent[0].until).toBe('number');
  expect(el('event-rules.list')!.textContent).toContain('Back at midnight');
  expect(el('event-rules.rest')!.getAttribute('aria-pressed')).toBe('true');
  await press('Rest today only');
  expect(sent[1]).toEqual({ do: 'unrest', id: 'r1' });
  expect(el('event-rules.rest')!.getAttribute('aria-pressed')).toBe('false');
});

test('a condition is configured in the real form and its trial reports the result', async () => {
  const sent: any[] = [];
  await mount(async (_path, init) => {
    if (!init) return { rules: [], records: [], limits: LIMITS, zone: 'Asia/Seoul' };
    const body = JSON.parse(String(init.body)); sent.push(body);
    if (body.do === 'add') return { rule: RULE, key: 'key', address: null };
    return { rule: RULE, cases: [{ said: 'An ordinary event', takes: '', asks: null, same: false, condition: 'comparison:0' }] };
  });
  await press('New');
  const change = async (node: Element, value: string) => act(async () => { const props = Object.entries(node).find(([key]) => key.startsWith('__reactProps'))![1] as any; props.onChange({ target: { value }, currentTarget: { value } }); });
  await change(host.querySelector('input')!, 'Shop');
  await change(host.querySelector('input[placeholder="For example: message"]')!, 'total');
  const radio = el('event-rules.when')!.querySelectorAll('input[type=radio]')[1]!;
  await act(async () => { (Object.entries(radio).find(([key]) => key.startsWith('__reactProps'))![1] as any).onChange(); });
  expect(el('event-rules.when')!.textContent).toContain('Asia/Seoul');
  await press('Add comparison');
  const selects = el('event-rules.when')!.querySelectorAll('select');
  await change(selects[0]!, 'total'); await change(selects[1]!, 'more');
  const value = [...el('event-rules.when')!.querySelectorAll('input')].find((element) => element.parentElement?.textContent?.includes('Value to compare'))!;
  await change(value, '100000');
  await act(async () => { const form = el('event-rules.new')!; (Object.entries(form).find(([key]) => key.startsWith('__reactProps'))![1] as any).onSubmit({ preventDefault() {} }); }); await settle();
  expect(sent[0].rule.more.when).toEqual({ days: [0, 1, 2, 3, 4, 5, 6], time: { start: '09:00', end: '18:00' }, comparisons: [{ field: 'total', op: 'more', value: '100000' }] });
  await press('Try it');
  expect(el('event-rules.tried')!.textContent).toContain('Condition did not match: comparison 1');
  expect(el('event-rules.tried')!.textContent).toContain('Nothing happens.');
});

test('a removed rule choice displays its error and keeps the question', async () => {
  const sent: unknown[] = [];
  await mount(async (path, init) => {
    if (init) { sent.push(JSON.parse(String(init.body))); throw new Error('choice-gone'); }
    if (path === '/v1/graph-approvals/event-rule-run/run-1') return { items: [{ graphId: 'event-rule-run', runId: 'run-1', nodeId: 'ask', since: 's1', message: 'Choose', irreversible: false, choices: [{ key: 'Keep', exit: 'ok' }, { key: 'Ignore', exit: 'ok' }] }] };
    return { rules: [RULE], records: [{ id: 'e1', rule: 'r1', name: 'Alarm', at: 1, state: 'asking', text: '', run: 'run-1' }], limits: LIMITS };
  });
  await press('Keep');
  expect(sent).toEqual([{ decision: 'approved', choice: 'Keep', nodeId: 'ask', since: 's1' }]);
  expect(host.textContent).toContain('이 답은 이제 없어요');
  expect(el('event-rules.question')?.textContent).toContain('Keep');
});
