import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { QueryClient } from '@tanstack/react-query';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import type { NexusClient } from '@/nexus/client';
import { WorkflowsPanel } from './WorkflowsPanel';

const yaml = 'apiVersion: elanous.dev/graph/v2\ngraph: { id: draft-graph, version: 1.0.0, layer: flow, purpose: test }\nentry: a\nnodes:\n  - { id: a, type: notify }\nedges: []\n';
const text = (node: ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : text(child)).join('');
// Let React settle the queued workflow updates before the harness observes the rendered state.
const flush = async () => { await act(async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)); }); };

/** Real workflow draft page, with the daemon and browser events as the only fakes. */
export async function exerciseWorkflowPlayOperator() {
  const globals = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousWindow = globals.window;
  const previousFetch = globalThis.fetch;
  const previousAct = globals.IS_REACT_ACT_ENVIRONMENT;
  const listeners = new Map<string, Set<(event: never) => void>>();
  let operator = false;
  let requests = 0;
  let lastRequest: unknown;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  globals.window = {
    location: { protocol: 'http:', host: 'localhost' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener(name: string, fn: (event: never) => void) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(fn); },
    removeEventListener(name: string, fn: (event: never) => void) { listeners.get(name)?.delete(fn); },
  };
  globalThis.fetch = (async () => Response.json({ operator })) as unknown as typeof fetch;
  const known: Record<string, unknown> = {
    baseUrl: 'http://localhost', workflowsEventsUrl: () => null,
    getWorkflows: async () => ({ workflows: [] }), getWorkflowRuns: async () => ({ runs: [] }),
    getPendingApprovals: async () => ({ pending: [] }), listGraphsV2: async () => ({ graphs: [] }),
    getGraphAuthorDraft: async () => ({ draftId: 'draft-1', request: 'Open screen', draftYaml: yaml, screenRun: { run: 'r' } }),
    getGraphV2: async () => { throw Object.assign(new Error('not found'), { status: 404 }); },
    playWeave: async (id: string, body: unknown) => { requests++; lastRequest = { id, body }; return { ok: true, play: { playId: 'p1', status: 'done', steps: [] } }; },
  };
  const client = new Proxy(known, { get(target, key) {
    if (typeof key !== 'string' || key === 'then' || key === 'toJSON' || key === '$$typeof') return undefined;
    return key in target ? target[key] : async () => ({});
  } }) as unknown as NexusClient;
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree!: ReturnType<typeof create>;
  const buttons = () => tree.root.findAll(n => n.type === 'button' && text(n).trim() === 'Play');
  const keys = async () => { await act(async () => {
    for (const key of ['Enter', ' ', 'p', 'P']) for (const ctrlKey of [false, true]) for (const metaKey of [false, true]) {
      const event = { key, ctrlKey, metaKey, altKey: false, shiftKey: false, target: { tagName: 'DIV' }, preventDefault() {} };
      for (const listener of listeners.get('keydown') ?? []) listener(event as never);
    }
  }); await flush(); };
  const refresh = async () => { await act(async () => { for (const listener of listeners.get('storage') ?? []) listener({ key: null } as never); }); await flush(); };
  try {
    await act(async () => { tree = create(<NexusProvider client={client} queryClient={queries}><WorkflowsPanel weaveDraftId="draft-1" GraphComponent={() => <></>} /></NexusProvider>); });
    await flush();
    const customer = { buttons: buttons().length, draft: tree.root.findAllByProps({ 'aria-label': 'Draft of graph.yaml v2' }).length };
    await keys();
    const customerKeyRequests = requests;
    operator = true; await refresh();
    const operatorButtons = buttons().length;
    await keys();
    const operatorKeyRequests = requests;
    if (buttons().length === 1) { await act(async () => { buttons()[0]!.props.onClick(); }); await flush(); }
    const result = { customer, customerKeyRequests, operatorButtons, operatorKeyRequests, requests, lastRequest,
      status: tree.root.findAllByProps({ role: 'status' }).map(text).some(s => s.includes('Play: done')) };
    operator = false; await refresh();
    return { ...result, afterDemotion: buttons().length, statusAfterDemotion: tree.root.findAllByProps({ role: 'status' }).map(text).some(s => s.includes('Play: done')) };
  } finally {
    if (tree) await act(async () => tree.unmount());
    queries.clear(); globalThis.fetch = previousFetch;
    if (previousWindow === undefined) delete globals.window; else globals.window = previousWindow;
    if (previousAct === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT; else globals.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
}
