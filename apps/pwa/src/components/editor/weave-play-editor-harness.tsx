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
  change(node: ReactTestInstance, value: string): Promise<void>;
  settle(ms?: number): Promise<void>;
  dropChaos(card: string, node: string): Promise<void>;
  refreshOperator(): Promise<void>;
  pressPlayKeys(): Promise<void>;
  unmount(): Promise<void>;
}

/** Mount GraphEditor, open the fake weave in the run-graph canvas (as «저장됨»), wait for the assumption sets. */
export async function mountEditor(door: FakePlayDoor | null, daemon: EditorDaemon = { graphId: FAKE_GRAPH_ID, yaml: FAKE_GRAPH_YAML, detail: FAKE_GRAPH_DETAIL }, operator: () => Promise<boolean> = async () => true): Promise<EditorHarness> {
  const g = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
  const hadWindow = 'window' in g;
  const priorWindow = g.window;
  const priorFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ operator: await operator() })) as unknown as typeof fetch;
  const listeners = new Map<string, Set<(event: StorageEvent) => void>>();
  g.window = { location: { protocol: 'http:', host: 'localhost' }, addEventListener(name: string, listener: (event: StorageEvent) => void) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(listener); }, removeEventListener(name: string, listener: (event: StorageEvent) => void) { listeners.get(name)?.delete(listener); }, history: { replaceState() {} } };
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const client = createNexusClient({ baseUrl: 'http://localhost', fetchImpl: fetchFor(door, daemon) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree!: ReactTestRenderer;
  const settle = async (ms = 5) => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); }); };
  const button = (label: string) => {
    const found = tree.root.findAll((n) => n.type === 'button' && text(n).includes(label));
    if (found.length === 0) throw new Error(`button «${label}» not on screen`);
    return found[0]!;
  };
  await act(async () => { tree = create(<NexusProvider client={client} queryClient={queryClient}><EditorPage /></NexusProvider>); });
  await settle(10);
  await act(async () => { button('실행 그래프 목록').props.onClick(); });
  await settle(20);
  await act(async () => { button(daemon.graphId).props.onClick(); });
  await settle(20);
  // The real graph API reads YAML from disk, unlike the in-memory fixture.
  // Wait for the detail query to settle before looking for its edit action.
  for (let i = 0; i < 100 && !tree.root.findAll((n) => n.type === 'button' && text(n).includes('캔버스에서 편집')).length; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
  await act(async () => { button('캔버스에서 편집').props.onClick(); });
  await settle(20);
  const all = (dataEl: string) => tree.root.findAll((n) => n.props['data-el'] === dataEl && typeof n.type === 'string');
  return {
    root: tree.root,
    badges: () => Object.fromEntries(tree.root
      .findAll((n) => typeof n.type === 'string' && typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('canvas-node-'))
      .flatMap((n) => (n.props['data-run-status'] ? [[String(n.props['data-testid']).slice('canvas-node-'.length), String(n.props['data-run-status'])]] : []))),
    el: (dataEl) => { const found = all(dataEl); if (found.length !== 1) throw new Error(`${dataEl}: ${found.length}`); return found[0]!; },
    all,
    click: async (node) => { await act(async () => { node.props.onClick(); }); await settle(); },
    change: async (node, value) => { await act(async () => { node.props.onChange({ target: { value } }); }); await settle(); },
    settle,
    dropChaos: async (card, node) => {
      const data = new Map<string, string>();
      const dataTransfer = { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? '', get types() { return [...data.keys()]; }, effectAllowed: '', dropEffect: '' };
      const target = tree.root.findAll(n => typeof n.type === 'string' && n.props['data-testid'] === `canvas-node-${node}`);
      if (target.length !== 1) throw new Error(`canvas node ${node}: ${target.length}`);
      await act(async () => {
        all(`weave.play.card.${card}`)[0]!.props.onDragStart({ dataTransfer });
        target[0]!.props.onDragOver({ dataTransfer, preventDefault() {} });
        target[0]!.props.onDrop({ dataTransfer, preventDefault() {}, stopPropagation() {} });
      });
      await settle(50);
    },
    refreshOperator: async () => { await act(async () => { for (const listener of listeners.get('storage') ?? []) listener({ key: null } as StorageEvent); }); await settle(); },
    pressPlayKeys: async () => { await act(async () => {
      for (const key of ['Enter', ' ', 'p', 'P']) for (const ctrlKey of [false, true]) for (const metaKey of [false, true]) {
        const event = { key, ctrlKey, metaKey, altKey: false, shiftKey: false, target: { tagName: 'DIV' }, preventDefault() {} };
        for (const listener of listeners.get('keydown') ?? []) listener(event as unknown as StorageEvent);
      }
    }); await settle(); },
    unmount: async () => {
      await act(async () => { tree.unmount(); });
      globalThis.fetch = priorFetch;
      if (hadWindow) g.window = priorWindow; else delete g.window;
    },
  };
}
