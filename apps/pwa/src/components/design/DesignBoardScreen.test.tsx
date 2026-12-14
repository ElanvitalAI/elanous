// DESIGN-BOARD-FLOW-WIREFRAME — the board screen over the /v1/design/boards client: loads ?id=, an unknown id says
// «보드를 찾을 수 없음» with a link to /design, a frame click reports (boardId, frameId), an edit is PUT back.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { createDesignBoard, type DesignBoard } from '../../../../../src/design/design-model';

const saved = {
  window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
  HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event,
  act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT,
};
let root: import('react-dom/client').Root;
let host: HTMLElement;

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  globalThis.window = window as unknown as Window & typeof globalThis;
  globalThis.document = window.document as unknown as Document;
  globalThis.navigator = window.navigator as Navigator;
  globalThis.HTMLElement = window.HTMLElement as typeof HTMLElement;
  globalThis.Node = window.Node as typeof Node;
  globalThis.Event = window.Event as typeof Event;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  const g = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node'] as const) {
    if (saved[key] === undefined) delete g[key]; else g[key] = saved[key];
  }
  globalThis.Event = saved.Event;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = saved.act;
});

const board: DesignBoard = createDesignBoard({
  id: 'b1', projectId: 'p', title: 'Signup flow', activeDevice: 'mobile',
  steps: [
    { id: 'a', title: 'Landing', kind: 'screen', frameId: 'fa', nextStepIds: ['b'] },
    { id: 'b', title: 'Join', kind: 'screen', frameId: null, nextStepIds: [] },
  ],
  frames: [{ id: 'fa', title: 'Landing screen', stepId: 'a', device: 'mobile', width: 390, height: 844, layers: [] }],
});

function fakeClient(stored: Map<string, DesignBoard>, calls: { method: string; path: string }[]) {
  return {
    async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
      const method = init?.method ?? 'GET';
      calls.push({ method, path });
      const id = decodeURIComponent(path.split('/').pop()!);
      if (method === 'PUT') {
        const next = JSON.parse(String(init!.body)) as DesignBoard;
        stored.set(id, next);
        return Response.json({ ok: true, board: next });
      }
      const hit = stored.get(id);
      return hit ? Response.json({ ok: true, board: hit }) : Response.json({ ok: false, reason: 'not-found' }, { status: 404 });
    },
  };
}

async function mount(id: string | null, client: ReturnType<typeof fakeClient>, onOpenFrame: (b: string, f: string) => void = () => {}) {
  const { DesignBoardScreen } = await import('./DesignBoardScreen');
  await act(async () => { root.render(<DesignBoardScreen id={id} client={client} onOpenFrame={onOpenFrame} />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const click = async (el: Element | null) => {
  expect(el).not.toBeNull();
  await act(async () => { el!.dispatchEvent(new window.Event('click', { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

test('an unknown id says the board was not found and links back to /design', async () => {
  await mount('nope', fakeClient(new Map(), []));
  const box = host.querySelector('[data-el="design.board.not-found"]');
  expect(box?.textContent).toContain('보드를 찾을 수 없음');
  expect(host.querySelector('[data-el="design.board.back-home"]')?.getAttribute('href')).toBe('/design');
});

test('no id at all is the same not-found screen, without a request', async () => {
  const calls: { method: string; path: string }[] = [];
  await mount(null, fakeClient(new Map([['b1', board]]), calls));
  expect(host.querySelector('[data-el="design.board.not-found"]')?.textContent).toContain('보드를 찾을 수 없음');
  expect(calls).toEqual([]);
});

test('loads the board, a frame click reports board and frame, making a wireframe PUTs the linked board', async () => {
  const stored = new Map([['b1', board]]);
  const calls: { method: string; path: string }[] = [];
  const opened: string[] = [];
  await mount('b1', fakeClient(stored, calls), (b, f) => opened.push(`${b}/${f}`));
  expect(host.querySelector('h1')?.textContent).toBe('Signup flow');

  await click(host.querySelector('[data-el="design.board.frame"][data-frame-id="fa"]'));
  expect(opened).toEqual(['b1/fa']);

  await click(host.querySelector('[data-el="design.board.make-wireframe"][data-step-id="b"]'));
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /v1/design/boards/b1', 'PUT /v1/design/boards/b1']);
  const after = stored.get('b1')!;
  expect(after.steps.find((s) => s.id === 'b')?.frameId).toBe('b-frame');
  expect(after.frames.find((f) => f.id === 'b-frame')?.stepId).toBe('b');
  expect(host.querySelectorAll('[data-el="design.board.make-wireframe"]')).toHaveLength(0);
});

test('system application is blocked while an edit is saving or awaiting retry', async () => {
  let finish!: (response: Response) => void;
  let puts = 0;
  const calls: string[] = [];
  const client = {
    async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${path}`);
      if (method === 'PUT') {
        puts++;
        if (puts === 1) return new Promise<Response>((resolve) => { finish = resolve; });
        return Response.json({ ok: true, board: JSON.parse(String(init?.body)) });
      }
      return Response.json({ ok: true, board });
    },
  };
  await mount('b1', client);
  await click(host.querySelector('[data-el="design.board.make-wireframe"][data-step-id="b"]'));
  const apply = host.querySelector('button[type="submit"]') as HTMLButtonElement;
  expect(apply.disabled).toBe(true);
  await act(async () => { finish(Response.json({ ok: false, reason: 'failed' }, { status: 500 })); });
  expect(apply.disabled).toBe(true);
  expect(host.querySelector('[data-frame-id="b-frame"]')).not.toBeNull();
  await click(host.querySelector('[data-el="design.board.retry"]'));
  expect(apply.disabled).toBe(false);
  expect(calls.filter((call) => call.startsWith('PUT '))).toHaveLength(2);
});

test('an in-flight system application blocks edits until the applied board arrives', async () => {
  let finish!: (response: Response) => void;
  const calls: string[] = [];
  const client = {
    async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
      const method = init?.method ?? 'GET';
      calls.push(method);
      if (method === 'POST') return new Promise<Response>((resolve) => { finish = resolve; });
      if (method === 'PUT') return Response.json({ ok: true, board: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true, board });
    },
  };
  await mount('b1', client);
  await act(async () => { host.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
  await click(host.querySelector('[data-el="design.board.make-wireframe"][data-step-id="b"]'));
  expect(calls).toEqual(['GET', 'POST']);
  expect(host.querySelector('[data-frame-id="b-frame"]')).toBeNull();
  await act(async () => { finish(Response.json({ ok: true, board: { ...board, title: 'Applied' } })); });
  await click(host.querySelector('[data-el="design.board.make-wireframe"][data-step-id="b"]'));
  expect(calls).toEqual(['GET', 'POST', 'PUT']);
  expect(host.querySelector('[data-frame-id="b-frame"]')).not.toBeNull();
});

test('wireframe saves retain the loaded server revision', async () => {
  let current = { ...board, revision: 'rev-1' };
  const revisions: unknown[] = [];
  const client = {
    async fetchResponse(_path: string, init?: RequestInit): Promise<Response> {
      if (init?.method !== 'PUT') return Response.json({ ok: true, board: current });
      const incoming = JSON.parse(String(init.body));
      revisions.push(incoming.revision);
      if (incoming.revision !== current.revision) return Response.json({ ok: false, reason: 'stale-revision' }, { status: 409 });
      current = { ...incoming, revision: 'rev-2' };
      return Response.json({ ok: true, board: current });
    },
  };
  await mount('b1', client);
  await click(host.querySelector('[data-el="design.board.make-wireframe"][data-step-id="b"]'));
  expect(revisions).toEqual(['rev-1']);
  expect(current.revision).toBe('rev-2');
  expect(current.frames.some((frame) => frame.id === 'b-frame')).toBe(true);
});

import { testDesktopDeviceIds } from '../../../../../test/design-device-frames-regression';
testDesktopDeviceIds();
