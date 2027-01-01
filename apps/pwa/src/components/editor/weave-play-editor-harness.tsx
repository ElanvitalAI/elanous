// WEAVE-PLAY-CANVAS — the real `/editor` page (app/editor/page.tsx) with only the daemon faked: the user clicks
// «실행 그래프 목록» → the weave in the list → «캔버스에서 편집», then the toolbar's Play elements. The NexusClient is
// the real one; its fetch serves one «mine» graph and the Play routes from `fakePlayDoor`. Badges are read off the
// rendered canvas node cards (`data-testid="canvas-node-<id>"` · `data-run-status`).
// Shared by WeavePlayEditor.test.tsx and the sim scene graph/WEAVE-PLAY-CANVAS.
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient } from '@tanstack/react-query';
import { createNexusClient, type GraphKindEntry } from '@/nexus/client';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import EditorPage from '@/app/editor/page';
import { MiniMap, ReactFlow } from '@xyflow/react';
import { GraphCanvasEditor } from './GraphCanvasEditor';
import { FAKE_GRAPH_ID, type FakePlayDoor } from './weave-play-fake';
import { text } from './weave-play-test-harness';

/** The fake weave in loader YAML (the canvas opens it exactly like a saved «mine» graph). */
export const FAKE_GRAPH_YAML = `graph_id: ${FAKE_GRAPH_ID}
entry_node: intake
terminal_nodes: [publish, escalate]
nodes:
  - node_id: intake
    kind: agent
    recipe: cmd:intake
  - node_id: draft
    kind: agent
    recipe: cmd:draft
    with: { tone: formal, maxWords: 120 }
  - node_id: review
    kind: agent
    recipe: cmd:review
  - node_id: publish
    kind: agent
    recipe: cmd:publish
  - node_id: escalate
    kind: agent
    recipe: cmd:escalate
edges:
  - { from: intake, to: draft }
  - { from: draft, to: review }
  - { from: review, on: outcome, map: { pass: publish, fail: escalate } }
`;

export const FAKE_GRAPH_DETAIL = {
  id: FAKE_GRAPH_ID, source: 'mine', editable: true, graph_hash: 'h', entry_node: 'intake', terminal_nodes: ['publish', 'escalate'],
  nodes: ['intake', 'draft', 'review', 'publish', 'escalate'].map((node_id) => ({ node_id, kind: 'agent', recipe: `cmd:${node_id}`, max_visits: 1 })),
  edges: [{ from: 'intake', to: 'draft' }, { from: 'draft', to: 'review' }, { from: 'review', on: 'outcome', map: { pass: 'publish', fail: 'escalate' } }],
};

const PALETTE: GraphKindEntry[] = ['agent', 'capability', 'gate'].map((kind) => ({ graph: 'harness', kind, plugin: null, description: kind, schema: {}, core: true }));

/** Swap the daemon behind the editor: another graph (id ⊕ loader YAML ⊕ detail) and/or a real Play door handler. */
export interface EditorDaemon {
  readonly graphId: string;
  readonly yaml: string;
  readonly detail: unknown;
  /** Answers the Play routes (e.g. the core door `handleWeavePlay`); absent = the fake door. */
  readonly play?: (method: string, pathname: string, req: Request) => Promise<Response>;
  /** Real graph API for integration/simulation; omitted by the isolated fake-door tests. */
  readonly graphs?: (pathname: string) => Response;
  readonly runFeed?: (pathname: string) => Response;
  readonly graphRun?: (method: string, pathname: string) => Response;
  readonly onSave?: (body: unknown) => void;
}

function fetchFor(door: FakePlayDoor | null, daemon: EditorDaemon): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
    if (path === `/v1/graphs/${daemon.graphId}/v2/apply` && method === 'POST') { daemon.onSave?.(body); return Response.json({ hash: 'saved' }); }
    const play = /^\/v1\/graphs\/([^/]+)\/play(?:\/(.+))?$/.exec(path);
    if (play && daemon.play) return daemon.play(method, url.pathname, new Request(url, { method, ...(typeof init?.body === 'string' ? { body: init.body } : {}) }));
    if (play && door) {
      const [, id, rest] = play;
      if (!rest && method === 'POST') return Response.json(await door.client.playWeave(id!, body as never));
      if (rest === 'assumptions' && method === 'GET') return Response.json(await door.client.getWeavePlayAssumptions(id!));
      if (rest === 'assumptions' && method === 'PUT') return Response.json(await door.client.putWeavePlayAssumptions(id!, body as never));
      if (rest && method === 'GET') return Response.json(await door.client.getWeavePlay(id!, rest));
    }
    if (daemon.graphs && method === 'GET' && (path === '/v1/graphs' || path === `/v1/graphs/${daemon.graphId}` || path === `/v1/graphs/${daemon.graphId}/yaml`)) return daemon.graphs(url.pathname);
    if (path === '/v1/graphs' && method === 'GET') return Response.json({ graphs: [{ id: daemon.graphId, source: 'mine', editable: true, nodeCount: 5 }] });
    if (path === `/v1/graphs/${daemon.graphId}` && method === 'GET') return Response.json(daemon.detail);
    if (path === `/v1/graphs/${daemon.graphId}/yaml` && method === 'GET') return Response.json({ id: daemon.graphId, source: 'mine', editable: true, yaml: daemon.yaml });
    if (path === `/v1/graphs/${daemon.graphId}/yaml` && method === 'PUT') { daemon.onSave?.(body); return Response.json({ id: daemon.graphId, source: 'mine', editable: true, saved: true, version: 2 }); }
    if (/^\/v1\/graphs\/[^/]+\/(?:run|runs\/[^/]+)$/.test(path) && daemon.graphRun) return daemon.graphRun(method, path);
    if (/^\/v1\/graphs\/[^/]+\/run-feed(?:\/[^/]+)?$/.test(path) && daemon.runFeed) return daemon.runFeed(url.pathname);
    if (/^\/v1\/graphs\/[^/]+\/run-feed$/.test(path)) return Response.json({ runs: [] });
    if (path === '/v1/graph/kinds') return Response.json({ kinds: PALETTE.filter((entry) => url.searchParams.get('graph') === entry.graph) });
    if (path === '/v1/graphs/validate') return Response.json({ ok: true, issues: [] });
    if (path === '/v1/workflows/runs/pending') return Response.json({ pending: [] });
    if (path === '/v1/workflows/runs') return Response.json({ runs: [] });
    return Response.json({ graphs: [], workflows: [] });
  }) as typeof fetch;
}

export interface EditorHarness {
  readonly root: ReactTestInstance;
  /** The canvas node cards' run state (what the user sees as badges). */
  badges(): Record<string, string>;
  el(dataEl: string): ReactTestInstance;
  all(dataEl: string): ReactTestInstance[];
  click(node: ReactTestInstance): Promise<void>;
  clickCanvasNode(id: string): Promise<void>;
  change(node: ReactTestInstance, value: string): Promise<void>;
  settle(ms?: number): Promise<void>;
  waitFor(check: () => boolean, label?: string, timeoutMs?: number): Promise<void>;
  dropChaos(card: string, node: string): Promise<void>;
  refreshOperator(): Promise<void>;
  pressPlayKeys(): Promise<void>;
  unmount(): Promise<void>;
}

const activeKeyListeners = new Set<(event: KeyboardEvent) => void>();

export async function dispatchEditorKey(
  key: string,
  opts: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; targetTag?: string } = {},
): Promise<boolean> {
  let prevented = false;
  const event = {
    key,
    metaKey: opts.metaKey ?? false,
    ctrlKey: opts.ctrlKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    altKey: opts.altKey ?? false,
    target: { tagName: opts.targetTag ?? 'DIV' },
    preventDefault: () => { prevented = true; },
  } as unknown as KeyboardEvent;
  await act(async () => { for (const listener of [...activeKeyListeners]) listener(event); });
  // Allow the keyboard handler’s asynchronous React updates to settle before assertions.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  return prevented;
}

export function byTestId(root: ReactTestInstance, testId: string): ReactTestInstance {
  const found = root.findAll((n) => n.props['data-testid'] === testId && typeof n.type === 'string');
  if (found.length !== 1) throw new Error(`data-testid=${testId}: ${found.length}`);
  return found[0]!;
}

export function canvasNodesOf(root: ReactTestInstance): Array<{ id: string; type?: string; position: { x: number; y: number }; selected?: boolean; style?: { opacity?: number } }> {
  const flow = root.findByType(GraphCanvasEditor).findByType(ReactFlow);
  return (flow.props.nodes as Array<{ id: string; type?: string; position: { x: number; y: number }; selected?: boolean; style?: { opacity?: number } }>)
    .filter((n) => n.type === 'canvas');
}

export function hasMinimap(root: ReactTestInstance): boolean {
  const flow = root.findByType(GraphCanvasEditor).findByType(ReactFlow);
  const children = [flow.props.children].flat(Infinity) as Array<{ type?: unknown } | null | undefined | boolean>;
  return children.some((child) => child && typeof child === 'object' && child.type === MiniMap);
}

/** Mount GraphEditor, open the fake weave in the run-graph canvas (as «저장됨»), wait for the assumption sets. */
export async function mountEditor(door: FakePlayDoor | null, daemon: EditorDaemon = { graphId: FAKE_GRAPH_ID, yaml: FAKE_GRAPH_YAML, detail: FAKE_GRAPH_DETAIL }, operator?: () => Promise<boolean>): Promise<EditorHarness> {
  const waitForOperatorControls = operator === undefined;
  const readOp = operator ?? (async () => true);
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const priorAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  const priorFetch = globalThis.fetch;
  const restoreGlobals = () => {
    activeKeyListeners.clear();
    globalThis.fetch = priorFetch;
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (priorAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', priorAct);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  };
  globalThis.fetch = (async () => Response.json({ operator: await readOp() })) as unknown as typeof fetch;
  const listeners = new Map<string, Set<(event: StorageEvent) => void>>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: { location: { protocol: 'http:', host: 'localhost' }, addEventListener(name: string, listener: (event: StorageEvent) => void) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(listener); if (name === 'keydown') activeKeyListeners.add(listener as unknown as (event: KeyboardEvent) => void); }, removeEventListener(name: string, listener: (event: StorageEvent) => void) { listeners.get(name)?.delete(listener); if (name === 'keydown') activeKeyListeners.delete(listener as unknown as (event: KeyboardEvent) => void); }, history: { replaceState() {} } },
  });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
  let inFlight = 0;
  const rawFetch = fetchFor(door, daemon);
  const trackedFetch = (async (...args: Parameters<typeof fetch>) => {
    inFlight++;
    try { return await rawFetch(...args); }
    finally { inFlight--; }
  }) as typeof fetch;
  const client = createNexusClient({ baseUrl: 'http://localhost', fetchImpl: trackedFetch });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree: ReactTestRenderer | undefined;
  const settle = async (ms = 5) => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); }); };
  const all = (dataEl: string) => tree!.root.findAll((n) => n.props['data-el'] === dataEl && typeof n.type === 'string');
  const isPlaying = () => all('weave.play.status').some((n) => text(n).includes('도는 중'));
  const waitFor = async (check: () => boolean, label = 'editor condition', timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
      await settle(5);
    }
  };
  const waitRequests = async (label: string) => {
    await settle(5);
    await waitFor(() => inFlight === 0 && !isPlaying(), label);
    await settle(5);
    if (inFlight > 0 || isPlaying()) {
      await waitFor(() => inFlight === 0 && !isPlaying(), label);
      await settle(5);
    }
  };
  const hasButton = (label: string) => tree!.root.findAll((n) => n.type === 'button' && text(n).includes(label)).length > 0;
  const button = (label: string) => {
    const found = tree!.root.findAll((n) => n.type === 'button' && text(n).includes(label));
    if (found.length === 0) throw new Error(`button «${label}» not on screen`);
    return found[0]!;
  };
  try {
    await act(async () => { tree = create(<NexusProvider client={client} queryClient={queryClient}><EditorPage /></NexusProvider>); });
    await waitFor(() => hasButton('Run graphs'), 'button «Run graphs»');
    await act(async () => { button('Run graphs').props.onClick(); });
    await waitFor(() => hasButton(daemon.graphId), `button «${daemon.graphId}»`);
    await act(async () => { button(daemon.graphId).props.onClick(); });
    await waitFor(() => hasButton('캔버스에서 편집'), 'button «캔버스에서 편집»');
    await act(async () => { button('캔버스에서 편집').props.onClick(); });
    await waitFor(
      () => inFlight === 0 && tree!.root.findAll((n) => n.props['aria-label'] === '그래프 id' && n.props.value === daemon.graphId).length > 0,
      `canvas graph «${daemon.graphId}»`,
    );
    if (waitForOperatorControls) {
      await waitFor(
        () => inFlight === 0 && all('weave.play.set').length === 1 && (all('weave.play.set')[0]!.findAllByType('option').length > 0 || all('weave.play.set-error').length > 0),
        'weave play controls and assumption sets',
      );
    }
    await settle(5);
  } catch (error) {
    if (tree) { try { await act(async () => { tree!.unmount(); }); } catch { /* ignore unmount error during failed setup */ } }
    restoreGlobals();
    throw error;
  }
  const mountedTree = tree!;
  return {
    root: mountedTree.root,
    badges: () => Object.fromEntries(mountedTree.root
      .findAll((n) => typeof n.type === 'string' && typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('canvas-node-'))
      .flatMap((n) => (n.props['data-run-status'] ? [[String(n.props['data-testid']).slice('canvas-node-'.length), String(n.props['data-run-status'])]] : []))),
    el: (dataEl) => { const found = all(dataEl); if (found.length !== 1) throw new Error(`${dataEl}: ${found.length}`); return found[0]!; },
    all,
    click: async (node) => { await act(async () => { node.props.onClick(); }); await waitRequests('click'); },
    clickCanvasNode: async (id) => {
      const flow = mountedTree.root.findByType(GraphCanvasEditor).findByType(ReactFlow);
      const node = (flow.props.nodes as Array<{ id: string }>).find(item => item.id === id);
      if (!node) throw new Error(`canvas node not found: ${id}`);
      await act(async () => flow.props.onNodeClick({}, node));
      await waitRequests('clickCanvasNode');
    },
    change: async (node, value) => { await act(async () => { node.props.onChange({ target: { value } }); }); await settle(); },
    settle,
    waitFor,
    dropChaos: async (card, node) => {
      await waitRequests('before dropChaos');
      const data = new Map<string, string>();
      const dataTransfer = { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? '', get types() { return [...data.keys()]; }, effectAllowed: '', dropEffect: '' };
      const target = mountedTree.root.findAll(n => typeof n.type === 'string' && n.props['data-testid'] === `canvas-node-${node}`);
      if (target.length !== 1) throw new Error(`canvas node ${node}: ${target.length}`);
      await act(async () => {
        all(`weave.play.card.${card}`)[0]!.props.onDragStart({ dataTransfer });
        target[0]!.props.onDragOver({ dataTransfer, preventDefault() {} });
        target[0]!.props.onDrop({ dataTransfer, preventDefault() {}, stopPropagation() {} });
      });
      await waitRequests(`dropChaos(${card}, ${node})`);
    },
    refreshOperator: async () => { await act(async () => { for (const listener of listeners.get('storage') ?? []) listener({ key: null } as StorageEvent); }); await waitRequests('refreshOperator'); },
    pressPlayKeys: async () => { await act(async () => {
      for (const key of ['Enter', ' ', 'p', 'P']) for (const ctrlKey of [false, true]) for (const metaKey of [false, true]) {
        const event = { key, ctrlKey, metaKey, altKey: false, shiftKey: false, target: { tagName: 'DIV' }, preventDefault() {} };
        for (const listener of listeners.get('keydown') ?? []) listener(event as unknown as StorageEvent);
      }
    }); await settle(); },
    unmount: async () => {
      try { await act(async () => { mountedTree.unmount(); }); }
      finally { restoreGlobals(); }
    },
  };
}
