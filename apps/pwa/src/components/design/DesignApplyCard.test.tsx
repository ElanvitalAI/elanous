import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { DesignApplyCard } from './DesignApplyCard';

const originals = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
  HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event,
  act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;

beforeEach(async () => {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  globalThis.window = window as unknown as Window & typeof globalThis;
  globalThis.document = window.document as unknown as Document;
  globalThis.navigator = window.navigator as Navigator;
  globalThis.HTMLElement = window.HTMLElement as typeof HTMLElement;
  globalThis.Node = window.Node as typeof Node;
  globalThis.Event = window.Event as typeof Event;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
    if (originals[key] === undefined) delete (globalThis as unknown as Record<string, unknown>)[key];
    else (globalThis as unknown as Record<string, unknown>)[key] = originals[key];
  }
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.act;
});

const ready = (id: string) => Response.json({ ok: true, status: 'ready', id, file: 'app.css', diff: `diff-${id}` });
const q = (name: string) => host.querySelector(`[data-el="design.canvas.apply.${name}"]`);
async function click(name: string) {
  expect(q(name)).not.toBeNull();
  await act(async () => { q(name)!.dispatchEvent(new window.Event('click', { bubbles: true })); });
}

test('English code review shows no fixed Korean', async () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  const client = { fetchResponse: async () => ready('card') };
  await act(async () => root.render(<DesignApplyCard client={client} boardId="board" dataEl="button" properties={{ fill: 'red' }} disabled={false} />));
  await click('preview');
  expect(q('confirm')?.getAttribute('aria-label')).toBe('Review code changes');
  expect(q('approve')?.textContent).toBe('Approve and create goal');
  expect(q('reject')?.textContent).toBe('Reject');
  expect(host.textContent).not.toMatch(/[가-힣]/u);
});

test('Korean code review retains Korean', async () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'ko-KR' });
  const client = { fetchResponse: async () => ready('card') };
  await act(async () => root.render(<DesignApplyCard client={client} boardId="board" dataEl="button" properties={{ fill: 'red' }} disabled={false} />));
  await click('preview');
  expect(q('confirm')?.getAttribute('aria-label')).toBe('코드 변경 확인');
  expect(q('approve')?.textContent).toBe('승인하고 골 생성');
});

test('refreshes only after successful CSS write and reports the measured value', async () => {
  let refreshes = 0;
  let fail = false;
  const client = { fetchResponse: async (_path: string, init?: RequestInit) => {
    const action = JSON.parse(String(init?.body)).action;
    if (action === 'preview') return ready('card');
    return fail ? Response.json({ ok: false, reason: 'conflict' }, { status: 409 }) : Response.json({ ok: true, status: 'applied' });
  } };
  const render = async (radius: string) => act(async () => root.render(<DesignApplyCard client={client} boardId="board" dataEl="button" properties={{ 'border-radius': radius }} disabled={false} refreshComputed={async () => { refreshes++; return '16px'; }} />));
  await render('16px');
  await click('preview'); await click('write');
  expect(refreshes).toBe(1);
  expect(host.textContent).toContain('Preview: 16px');
  fail = true;
  await render('24px');
  await click('preview'); await click('write');
  expect(refreshes).toBe(1);
  expect(host.textContent).toContain('conflict');
});

test('clears temporary browser styles after a failed write and reports a clear failure', async () => {
  let clearWorks = true;
  let clears = 0;
  const client = { fetchResponse: async (_path: string, init?: RequestInit) => JSON.parse(String(init?.body)).action === 'preview'
    ? ready('card') : Response.json({ ok: false, reason: 'conflict' }, { status: 409 }) };
  await act(async () => root.render(<DesignApplyCard client={client} boardId="board" dataEl="button" properties={{ 'border-radius': '16px' }} disabled={false}
    preview={async () => true} clearPreview={async () => { clears++; return clearWorks; }} />));
  await click('preview'); await click('write');
  expect(clears).toBe(1);
  expect(host.textContent).toContain('conflict');
  clearWorks = false;
  await click('preview'); await click('write');
  expect(clears).toBe(2);
  expect(host.textContent).toContain('temporary browser preview could not be cleared');
});

test('reload restores the approval receipt and keeps conditional rollback available', async () => {
  const storage = new Map<string, string>();
  Object.defineProperty(window, 'sessionStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  } });
  const calls: string[] = [];
  const client = { fetchResponse: async (_path: string, init?: RequestInit) => {
    const action = JSON.parse(String(init?.body)).action;
    calls.push(action);
    if (action === 'preview') return ready('receipt');
    if (action === 'approve') return Response.json({ ok: true, status: 'approved', goalFile: 'goal.md' });
    if (action === 'status') return Response.json({ ok: true, status: 'approved', goalFile: 'goal.md', applied: true });
    return Response.json({ ok: true, status: 'rolled-back' });
  } };
  const card = <DesignApplyCard client={client} boardId="board" dataEl="button" properties={{ fill: 'red' }} disabled={false} />;
  await act(async () => root.render(card));
  await click('preview');
  await click('approve');
  expect(storage.get('design-apply:board')).toBe('receipt');
  await act(async () => root.unmount());
  root = (await import('react-dom/client')).createRoot(host);
  await act(async () => root.render(card));
  expect(host.textContent).toContain('goal.md');
  expect(host.textContent).toContain('Conditionally roll back CSS');
  await act(async () => host.querySelector('button:last-of-type')?.dispatchEvent(new window.Event('click', { bubbles: true })));
  expect(calls).toEqual(['preview', 'approve', 'status', 'rollback']);
  expect(storage.has('design-apply:board')).toBe(false);
  delete (window as unknown as { sessionStorage?: Storage }).sessionStorage;
});

test('editing properties invalidates an existing approval; equivalent values retain it', async () => {
  const calls: Array<Record<string, unknown>> = [];
  const client = { fetchResponse: async (_path: string, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)));
    return ready(`preview-${calls.length}`);
  } };
  const render = async (properties: Record<string, string>, disabled = false, boardId = 'board', dataEl = 'button') => {
    await act(async () => root.render(<DesignApplyCard client={client} boardId={boardId} dataEl={dataEl} properties={properties} disabled={disabled} />));
  };
  await render({ fill: 'red', radius: '4' });
  await click('preview');
  expect(q('confirm')?.textContent).toContain('diff-preview-1');
  await render({ radius: '4', fill: 'red' });
  expect(q('approve')).not.toBeNull();
  await render({ fill: 'blue', radius: '4' });
  expect(q('approve')).toBeNull();
  await render({ fill: 'red', radius: '4' });
  expect(q('approve')).toBeNull();
  expect(calls).toHaveLength(1);
  await click('preview');
  await click('approve');
  expect(calls[2]).toEqual({ action: 'approve', id: 'preview-2' });
});

test('lost approval response recovers its receipt rather than inviting a new preview', async () => {
  const calls: string[] = [];
  const client = { fetchResponse: async (_path: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push(body.action);
    if (body.action === 'preview') return ready('original');
    if (body.action === 'status') return Response.json({ ok: true, status: 'approved', goalFile: 'docs/goals/one.md' });
    if (calls.filter(action => action === 'approve').length === 1) throw new Error('response lost');
    return Response.json({ ok: false, reason: 'confirmation closed or expired' }, { status: 409 });
  } };
  await act(async () => root.render(<DesignApplyCard client={client} boardId="board" dataEl="button" properties={{ fill: 'red' }} disabled={false} />));
  await click('preview');
  await click('approve');
  expect(q('approve')).not.toBeNull();
  await click('approve');
  expect(host.textContent).toContain('docs/goals/one.md');
  expect(calls).toEqual(['preview', 'approve', 'approve', 'status']);
});

test('an unavailable approval receipt blocks a new preview and permits checking again', async () => {
  let statusCalls = 0;
  const client = { fetchResponse: async (_path: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.action === 'preview') return ready('uncertain');
    if (body.action === 'approve') return Response.json({ ok: false, reason: 'confirmation closed or expired' }, { status: 409 });
    statusCalls++;
    return statusCalls === 1 ? Response.json({ ok: false }, { status: 409 }) : Response.json({ ok: true, status: 'approved', goalFile: 'docs/goals/found.md' });
  } };
  await act(async () => root.render(<DesignApplyCard client={client} boardId="board" dataEl="button" properties={{ fill: 'red' }} disabled={false} />));
  await click('preview');
  await click('approve');
  expect(q('preview')).toBeNull();
  expect((q('approve') as HTMLButtonElement).disabled).toBe(true);
  expect(q('status')).not.toBeNull();
  await click('status');
  expect(host.textContent).toContain('docs/goals/found.md');
});

test('a delayed preview is discarded after edits, even if values return to their original state', async () => {
  let resolve!: (response: Response) => void;
  const calls: Array<Record<string, unknown>> = [];
  const client = { fetchResponse: (_path: string, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)));
    return calls.length === 1 ? new Promise<Response>(r => { resolve = r; }) : Promise.resolve(ready('fresh'));
  } };
  const render = async (fill: string, boardId = 'board', dataEl = 'button', disabled = false) => {
    await act(async () => root.render(<DesignApplyCard client={client} boardId={boardId} dataEl={dataEl} properties={{ fill }} disabled={disabled} />));
  };
  await render('red');
  await click('preview');
  await render('blue');
  await render('red');
  await act(async () => { resolve(ready('stale')); });
  expect(q('approve')).toBeNull();
  await click('preview');
  expect(q('confirm')?.textContent).toContain('diff-fresh');
  await render('red', 'other-board');
  expect(q('approve')).toBeNull();
  await click('preview');
  await render('red', 'other-board', 'other-element');
  expect(q('approve')).toBeNull();
  await click('preview');
  await render('red', 'other-board', 'other-element', true);
  expect(q('approve')).toBeNull();
  expect(calls.every(call => call.action === 'preview')).toBe(true);
});
