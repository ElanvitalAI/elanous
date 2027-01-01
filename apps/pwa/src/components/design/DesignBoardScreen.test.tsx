// DESIGN-BOARD-FLOW-WIREFRAME — the board screen over the /v1/design/boards client: loads ?id=, an unknown id says
// «보드를 찾을 수 없음» with a link to /design, a frame click reports (boardId, frameId), an edit is PUT back.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { handleDesignBoards } from '../../../../../src/nexus/api/design-boards';
import { runUndoRows } from '../../../../../src/rtcu/run-undo';
import { createDesignBoard, type DesignBoard } from '../../../../../src/design/design-model';
import { testDesktopDeviceIds } from '../../../../../test/design-device-frames-regression';
import { DesignCanvasEditor } from './DesignCanvasEditor';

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

const THEMES = [{ id: 'minimal', name: 'Minimal', category: 'c', swatch: { bg: '#ffffff', fg: '#111111', accent: '#111111' }, fonts: { display: 'serif', body: 'serif' } }];
/** The theme list is read once beside the board; it is not one of the calls these tests count. */
function withThemes<C extends { fetchResponse(path: string, init?: RequestInit): Promise<Response> }>(client: C): C {
  return { ...client, fetchResponse: async (path: string, init?: RequestInit) => path.endsWith('?themes=1') ? Response.json({ ok: true, themes: THEMES }) : client.fetchResponse(path, init) };
}

async function mount(id: string | null, client: ReturnType<typeof fakeClient>, onOpenFrame: (b: string, f: string) => void = () => {}, runId?: string) {
  const { DesignBoardScreen } = await import('./DesignBoardScreen');
  await act(async () => { root.render(<DesignBoardScreen id={id} client={withThemes(client)} onOpenFrame={onOpenFrame} runId={runId} />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const click = async (el: Element | null) => {
  expect(el).not.toBeNull();
  await act(async () => { el!.dispatchEvent(new window.Event('click', { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

test('English board not-found state has no fixed Korean', async () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  await mount('nope', fakeClient(new Map(), []));
  const box = host.querySelector('[data-el="design.board.not-found"]');
  expect(box?.textContent).toContain('Board not found');
  expect(box?.textContent).toContain('There is no board with id «nope» in this project.');
  expect(box?.textContent).not.toMatch(/[가-힣]/u);
});

test('an unknown id says the board was not found and links back to /design', async () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  await mount('nope', fakeClient(new Map(), []));
  const box = host.querySelector('[data-el="design.board.not-found"]');
  expect(box?.textContent).toContain('Board not found');
  expect(host.querySelector('[data-el="design.board.back-home"]')?.getAttribute('href')).toBe('/design');
});

test('no id at all is the same not-found screen, without a request', async () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  const calls: { method: string; path: string }[] = [];
  await mount(null, fakeClient(new Map([['b1', board]]), calls));
  expect(host.querySelector('[data-el="design.board.not-found"]')?.textContent).toContain('Board not found');
  expect(calls).toEqual([]);
});

test('a Korean reader sees the board not-found words in Korean', async () => {
  Object.defineProperty(globalThis.navigator, 'language', { value: 'ko-KR', configurable: true });
  await mount('nope', fakeClient(new Map(), []));
  expect(host.querySelector('[data-el="design.board.not-found"]')?.textContent).toContain('보드를 찾을 수 없음');
  expect(host.querySelector('[data-el="design.board.not-found"]')?.textContent).toContain('id «nope» 인 보드가 이 프로젝트에 없습니다.');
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
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /v1/design/boards/b1', 'POST /v1/design/boards/b1', 'PUT /v1/design/boards/b1']);
  const after = stored.get('b1')!;
  expect(after.steps.find((s) => s.id === 'b')?.frameId).toBe('b-frame');
  expect(after.frames.find((f) => f.id === 'b-frame')?.stepId).toBe('b');
  expect(host.querySelectorAll('[data-el="design.board.make-wireframe"]')).toHaveLength(0);
});

test('a run-scoped board screen saves its edit through the server into that run ledger', async () => {
  const project = mkdtempSync(join(tmpdir(), 'design-run-screen-'));
  const ledger = join(project, 'ledger');
  try {
    const deps = { undoRoot: ledger, resolveRepository: () => ({ repoRoot: project, repoSource: 'config' as const }) };
    const call = (path: string, init?: RequestInit) => handleDesignBoards(new Request(`http://test${path}`, init), path, deps);
    expect((await call('/v1/design/boards', { method: 'POST', body: JSON.stringify(board) })).status).toBe(201);
    await mount('b1', { fetchResponse: call }, () => {}, 'screen-run');
    await click(host.querySelector('[data-el="design.board.make-wireframe"][data-step-id="b"]'));
    expect(runUndoRows(ledger, 'screen-run').map(row => [row.kind, row.target])).toEqual([['canvas', 'b1']]);
    const saved = await (await call('/v1/design/boards/b1')).json();
    expect(saved.board.steps.find((step: { id: string }) => step.id === 'b').frameId).toBe('b-frame');
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test('one press on a theme card changes the saved board and what is drawn', async () => {
  const project = mkdtempSync(join(tmpdir(), 'design-theme-screen-'));
  try {
    const deps = { resolveRepository: () => ({ repoRoot: project, repoSource: 'config' as const }) };
    const calls: string[] = [];
    const call = (path: string, init?: RequestInit) => { calls.push(`${init?.method ?? 'GET'} ${path} ${init?.method === 'POST' ? String(init.body) : ''}`); return handleDesignBoards(new Request(`http://test${path}`, init), path, deps); };
    const layers = [{ id: 'go', name: 'Go', kind: 'button' as const, text: 'Go', tokenRefs: {}, bounds: { x: 0, y: 0, width: 100, height: 40 } }];
    expect((await call('/v1/design/boards', { method: 'POST', body: JSON.stringify({ ...board, frames: [{ ...board.frames[0]!, layers }] }) })).status).toBe(201);
    await mount('b1', { fetchResponse: call });
    const before = host.querySelector('[data-el="design.board.thumb"]')!.outerHTML;
    await click(host.querySelector('[data-el="design.palette.theme.minimal"]'));
    expect(calls).toContain('POST /v1/design/boards/b1 {"systemId":"minimal"}');
    const saved = (await (await call('/v1/design/boards/b1')).json()).board as DesignBoard;
    expect(saved.frames[0]!.layers[0]!.tokenRefs).toEqual({ fill: '--accent', foreground: '--accent-on' });
    expect(host.querySelector('[data-el="design.board.thumb"]')!.outerHTML).not.toBe(before);
    expect(host.querySelector('[data-shape="action"]')!.getAttribute('style')).toContain(`background-color:${saved.themeTokens['--accent']}`);
  } finally { rmSync(project, { recursive: true, force: true }); }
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
  const theme = () => host.querySelector('[data-el="design.palette.theme.minimal"]') as HTMLButtonElement;
  expect(theme().disabled).toBe(true);
  await act(async () => { finish(Response.json({ ok: false, reason: 'failed' }, { status: 500 })); });
  expect(theme().disabled).toBe(true);
  expect(host.querySelector('[data-frame-id="b-frame"]')).not.toBeNull();
  await click(host.querySelector('[data-el="design.board.retry"]'));
  expect(theme().disabled).toBe(false);
  expect(calls.filter((call) => call.startsWith('PUT '))).toHaveLength(2);
});

test('an in-flight system application blocks edits until the applied board arrives', async () => {
  let finish!: (response: Response) => void;
  const calls: string[] = [];
  const client = {
    async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
      const method = init?.method ?? 'GET';
      if (init?.body && JSON.parse(String(init.body)).action === 'design-order-list') return Response.json({ ok: true, orders: [] });
      calls.push(method);
      if (method === 'POST') return new Promise<Response>((resolve) => { finish = resolve; });
      if (method === 'PUT') return Response.json({ ok: true, board: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true, board });
    },
  };
  await mount('b1', client);
  await click(host.querySelector('[data-el="design.palette.theme.minimal"]'));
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

const alternative = (label: string) => ({
  label,
  design: {
    ...board,
    title: `Draft ${label}`,
    frames: board.frames.map((frame) => ({ ...frame, title: `Landing ${label}` })),
  },
});

async function importComparison(payload: unknown) {
  const input = host.querySelector('[data-el="design.compare.import"]') as HTMLInputElement;
  expect(input).not.toBeNull();
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new File([JSON.stringify(payload)], 'comparison.json', { type: 'application/json' })],
  });
  await act(async () => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
}

test('the normal board screen imports two draft previews and PUTs only the chosen draft with the loaded revision', async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'design-comparison-'));
  try {
    const deps = { resolveRepository: () => ({ repoRoot, repoSource: 'config' as const }) };
    const call = (path: string, init?: RequestInit) =>
      handleDesignBoards(new Request(`http://test${path}`, init), path, deps);
    const collection = '/v1/design/boards';
    const path = `${collection}/b1`;
    const a = alternative('A');
    const b = alternative('B');
    const created = await call(collection, { method: 'POST', body: JSON.stringify(board) });
    expect(created.status).toBe(201);
    const { board: loaded } = await created.json();
    const writes: { path: string; body: unknown }[] = [];
    await mount('b1', {
      fetchResponse(path, init) {
        if (init?.method === 'PUT') writes.push({ path, body: JSON.parse(String(init.body)) });
        return call(path, init);
      },
    });

    await importComparison({ alternatives: [b, a], receipt: { verdict: 'b-better' } });
    const card = host.querySelector('[data-el="design.compare.card"]')!;
    expect(Array.from(card.querySelectorAll('article h3'), (title) => title.textContent)).toEqual(['A · Draft A', 'B · Draft B']);
    expect(card.querySelectorAll('[data-el="design.board.thumb"]')).toHaveLength(2);
    expect(card.querySelector('[data-el="design.compare.badge"]')?.textContent).toContain('b-better');
    expect(writes).toEqual([]);
    expect((await (await call(path)).json()).board).toEqual(loaded);

    await click(card.querySelector('[data-el="design.compare.pick.A"]'));
    expect(writes).toEqual([{
      path,
      body: { ...a.design, revision: loaded.revision, updatedAt: expect.any(String) },
    }]);
    expect((await (await call(path)).json()).board).toMatchObject({ title: 'Draft A', frames: a.design.frames });
    const { boards } = await (await call(collection)).json();
    expect(boards.map(({ title }: { title: string }) => title)).toEqual(['Draft A']);
    expect(host.querySelector('h1')?.textContent).toBe('Draft A');
    expect(host.querySelector('[data-el="design.compare.pick.B"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Saved design A.');
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test('an unmeasured comparison stays selectable and a failed PUT can be retried', async () => {
  let finish!: (response: Response) => void;
  const writes: DesignBoard[] = [];
  await mount('b1', {
    async fetchResponse(_path, init) {
      if (init?.method !== 'PUT') return Response.json({ ok: true, board });
      const incoming = JSON.parse(String(init.body));
      writes.push(incoming);
      if (writes.length === 1) return new Promise<Response>((resolve) => { finish = resolve; });
      return Response.json({ ok: true, board: incoming });
    },
  });
  const b = alternative('B');
  await importComparison({ alternatives: [alternative('A'), b], receipt: { verdict: 'error' } });
  expect(host.querySelector('[data-el="design.compare.badge"]')?.textContent).toContain('Not measured');
  await click(host.querySelector('[data-el="design.compare.pick.B"]'));
  const other = host.querySelector<HTMLButtonElement>('[data-el="design.compare.pick.A"]')!;
  expect(other.disabled).toBe(true);
  await click(other);
  expect(writes.map((draft) => draft.title)).toEqual(['Draft B']);
  await act(async () => { finish(Response.json({ ok: false, reason: 'offline' }, { status: 503 })); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('offline');
  expect(host.querySelector('h1')?.textContent).toBe(board.title);
  await click(host.querySelector('[data-el="design.compare.pick.B"]'));
  expect(writes.map((draft) => draft.frames)).toEqual([b.design.frames, b.design.frames]);
  expect(host.querySelector('h1')?.textContent).toBe('Draft B');
});

test('drafts for a different board cannot become save candidates', async () => {
  const calls: { method: string; path: string }[] = [];
  const a = alternative('A');
  await mount('b1', fakeClient(new Map([['b1', board]]), calls));
  await importComparison({ alternatives: [{ ...a, design: { ...a.design, id: 'other' } }, alternative('B')] });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('The current board and project must match');
  expect(host.querySelector('[data-el="design.compare.card"]')).toBeNull();
  expect(calls.map((call) => call.method)).toEqual(['GET', 'POST']);
});
test('Windows screen measurement shows pending, size, and an honest reason', async () => {
  let finish!: (response: Response) => void;
  const base = fakeClient(new Map([['b1', board]]), []);
  const actions: string[] = [];
  const client = { fetchResponse(path: string, init?: RequestInit) {
    if (init?.method !== 'POST') return base.fetchResponse(path, init);
    actions.push(JSON.parse(String(init.body)).action);
    return new Promise<Response>(resolve => { finish = resolve; });
  } };
  await mount('b1', client);
  await click(host.querySelector('[data-el="design.board.measure-windows"]'));
  expect(host.querySelector('[data-el="design.board.windows-status"]')?.textContent).toBe('Measuring Windows screen…');
  await act(async () => { finish(Response.json({ ok: true, windowsScreen: { measured: true, width: 1366, height: 768 } })); });
  expect(host.querySelector('[data-el="design.board.windows-status"]')?.textContent).toBe('Windows screen: 1366 × 768');
  await click(host.querySelector('[data-el="design.board.measure-windows"]'));
  await act(async () => { finish(Response.json({ ok: true, windowsScreen: { measured: false, reason: 'No Windows virtual PC is available to measure.' } })); });
  expect(host.querySelector('[data-el="design.board.windows-status"]')?.textContent).toBe('No Windows virtual PC is available to measure.');
  expect(actions).toEqual(['design-order-list', 'measure-windows-screen', 'measure-windows-screen']);
});
testDesktopDeviceIds();

test('a removed layer on another existing frame remains visible in the editor without saving', async () => {
  const initial = createDesignBoard({ ...board, frames: [board.frames[0]!, { ...board.frames[0]!, id: 'other', stepId: null, layers: [] }],
    layerNotes: [{ id: 'missing', frameId: 'other', layerId: 'gone', text: 'Other frame request', status: 'open' }] });
  const writes: DesignBoard[] = [];
  await act(async () => { root.render(<DesignCanvasEditor board={initial} frameId="fa" applyClient={fakeClient(new Map(), [])} onSave={next => { writes.push(next); }} />); });
  expect(host.querySelector('[data-el="design.note.open"]')?.textContent).toContain('Other frame request');
  expect(host.querySelector('[data-el="design.note.open"]')?.textContent).toContain('Layer was removed.');
  expect(writes).toEqual([]);
});

test('removed notes from another frame preserve the moment note replacement control', async () => {
  const initial = createDesignBoard({ ...board, frames: [board.frames[0]!, { ...board.frames[0]!, id: 'other', stepId: null, layers: [] }],
    layerNotes: [{ id: 'missing', frameId: 'other', layerId: 'gone', text: 'Other frame request', status: 'open' }],
    momentNotes: [{ id: 'moment', cutId: 'gone-cut', momentSeconds: 0, text: 'Moment request', status: 'open' }] });
  const writes: DesignBoard[] = [];
  await act(async () => { root.render(<DesignCanvasEditor board={initial} frameId="fa" applyClient={fakeClient(new Map(), [])} onSave={next => { writes.push(next); }} />); });
  const notes = Array.from(host.querySelectorAll('[data-el="design.note.open"]'));
  expect(notes).toHaveLength(2);
  expect(notes[0]?.textContent).toContain('Other frame request');
  expect(notes[0]?.textContent).toContain('Layer was removed.');
  expect(notes[1]?.textContent).toContain('Moment request');
  expect(notes[1]?.textContent).toContain('Cut was removed.');
  expect(notes[1]?.textContent).toContain('Replace note with text above');
  expect(notes[1]?.textContent).toContain('Do note');
  expect(writes).toEqual([]);
});

test('removed target notes remain visible on a board without frames without writing', async () => {
  const empty = createDesignBoard({ id: 'empty', projectId: 'p', title: 'Empty', frames: [],
    layerNotes: [{ id: 'l', frameId: 'gone-frame', layerId: 'gone-layer', text: 'Layer request', status: 'open' }],
    momentNotes: [{ id: 'm', cutId: 'gone-cut', momentSeconds: 0, text: 'Cut request', status: 'open' }] });
  const stored = new Map([['empty', empty]]);
  const calls: { method: string; path: string }[] = [];
  await mount('empty', fakeClient(stored, calls));
  const notice = host.querySelector('[data-el="design.note.removed"]');
  expect(notice?.textContent).toContain('Layer request Layer was removed.');
  expect(notice?.textContent).toContain('Cut request Cut was removed.');
  expect(calls.filter(call => call.method === 'PUT')).toEqual([]);
  expect(stored.get('empty')).toEqual(empty);
});

test('missing frame omits removed-target notice when all open notes still have valid targets', async () => {
  const valid = createDesignBoard({ ...board,
    frames: [{ ...board.frames[0]!, layers: [{ id: 'valid-layer', kind: 'text', name: 'Valid', bounds: { x: 0, y: 0, width: 100, height: 20 }, text: 'hi', tokenRefs: {} }] }],
    layerNotes: [{ id: 'ok-layer', frameId: 'fa', layerId: 'valid-layer', text: 'Valid layer note', status: 'open' }],
    momentNotes: [] });
  const writes: DesignBoard[] = [];
  await act(async () => { root.render(<DesignCanvasEditor board={valid} frameId="missing-frame" applyClient={fakeClient(new Map(), [])} onSave={next => { writes.push(next); }} />); });
  expect(host.querySelector('[data-el="design.canvas.missing"]')?.textContent).toContain('Frame not found (missing-frame)');
  expect(host.querySelector('[data-el="design.note.removed"]')).toBeNull();
  expect(writes).toEqual([]);
});

test('missing frame shows removed-target notice only for open notes with missing targets without saving', async () => {
  const mixed = createDesignBoard({ ...board,
    frames: [{ ...board.frames[0]!, layers: [{ id: 'valid-layer', kind: 'text', name: 'Valid', bounds: { x: 0, y: 0, width: 100, height: 20 }, text: 'hi', tokenRefs: {} }] }],
    layerNotes: [
      { id: 'gone-open', frameId: 'fa', layerId: 'gone-layer', text: 'Open removed layer', status: 'open' },
      { id: 'gone-done', frameId: 'fa', layerId: 'gone-layer-2', text: 'Done removed layer', status: 'done' },
    ],
    momentNotes: [
      { id: 'cut-open', cutId: 'gone-cut', momentSeconds: 0, text: 'Open removed cut', status: 'open' },
      { id: 'cut-done', cutId: 'gone-cut-2', momentSeconds: 1, text: 'Done removed cut', status: 'done' },
    ] });
  const writes: DesignBoard[] = [];
  await act(async () => { root.render(<DesignCanvasEditor board={mixed} frameId="missing-frame" applyClient={fakeClient(new Map(), [])} onSave={next => { writes.push(next); }} />); });
  const notice = host.querySelector('[data-el="design.note.removed"]')?.textContent ?? '';
  expect(notice).toContain('Open removed layer Layer was removed.');
  expect(notice).toContain('Open removed cut Cut was removed.');
  expect(notice).not.toContain('Done removed layer');
  expect(notice).not.toContain('Done removed cut');
  expect(writes).toEqual([]);
});
