// WEAVE-FREEZE-APPEND (PWA) — the real WorkflowsPanel path: open a stored v2 graph → run-end strip → [굳히기] → [적용]
// → the panel reopens the new version asynchronously. An edit typed while that reopen is in flight is never overwritten
// (train review #45430: «openV2 지연 중 편집 → 응답 뒤에도 편집이 화면에 남는가»), and a clean draft does move to the new version.
import { afterAll, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { QueryClient } from '@tanstack/react-query';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import type { NexusClient, WeaveFreezeDoorResponse } from '@/nexus/client';

// React Flow loops under react-test-renderer once a graph has nodes (WorkflowGraph.test.tsx · #23099); this scene is
// about the panel's reopen/draft state, so the canvas is a stub and the YAML textarea is the edited surface.
// Every other export stays real, and the real module is put back after this file (mock.module is process-wide).
const realWorkflowGraph = { ...(await import('./WorkflowGraph')) };
mock.module('./WorkflowGraph', () => ({ ...realWorkflowGraph, WorkflowGraph: () => null }));
afterAll(() => { mock.module('./WorkflowGraph', () => realWorkflowGraph); });
const { WorkflowsPanel } = await import('./WorkflowsPanel');

const globals = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousWindow = globals.window;
const previousAct = globals.IS_REACT_ACT_ENVIRONMENT;
globals.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => {
  if (previousWindow === undefined) delete globals.window; else globals.window = previousWindow;
  if (previousAct === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT; else globals.IS_REACT_ACT_ENVIRONMENT = previousAct;
});

const v2 = (purpose: string) => `apiVersion: elanous.dev/graph/v2\ngraph: { id: g, version: 1.0.0, layer: flow, purpose: ${purpose} }\nentry: a\nnodes:\n  - { id: a, type: notify }\nedges: []\n`;
const STORED = v2('stored');
const FROZEN = v2('frozen');

const strip: Extract<WeaveFreezeDoorResponse, { choice: 'strip' }> = {
  ok: true, choice: 'strip', canonHash: 'h0', refused: [],
  strip: {
    graphId: 'g', runId: 'r1', title: '이 런에서 생긴 변경 1', choices: ['once', 'freeze', 'discard'], defaultChoice: 'once',
    changes: [{ kind: 'node-added', eventId: 'x-add', node: 'x', type: 'gate', reason: 'x needed', by: 'loop:k', discardedBefore: false }],
  },
};

function daemon() {
  let reads = 0;
  let releaseReopen!: () => void;
  const reopenHeld = new Promise<void>((resolve) => { releaseReopen = resolve; });
  const known: Record<string, unknown> = {
    baseUrl: 'http://localhost:9999',
    workflowsEventsUrl: () => null,
    getWorkflows: async () => ({ workflows: [] }),
    getWorkflowRuns: async () => ({ runs: [] }),
    getPendingApprovals: async () => ({ pending: [] }),
    listGraphsV2: async () => ({ graphs: [{ id: 'g', hash: 'h0000000000000000' }] }),
    getGraphV2: async () => {
      reads += 1;
      if (reads === 1) return { id: 'g', hash: 'h0000000000000000', yaml: STORED };
      await reopenHeld; // the reopen after [적용] is slow — the person keeps typing meanwhile
      return { id: 'g', hash: 'h1111111111111111', yaml: FROZEN };
    },
    getWeaveFreeze: async () => strip,
    postWeaveFreeze: async (_id: string, _run: string, body: { choice: string }) => body.choice === 'freeze'
      ? { ok: true, choice: 'freeze', digest: 'd1', proposal: { choice: 'freeze', graphId: 'g', runId: 'r1', baseYaml: STORED, nextYaml: FROZEN, issues: [], applicable: true } }
      : { ok: true, choice: 'apply', hash: 'h1111111111111111', seq: 1, why: 'freeze run r1' },
  };
  // Any other read the panel makes on mount answers empty (this scene is about the v2 freeze path only).
  const asked = new Set<string>();
  const client = new Proxy(known, {
    get: (t, k) => {
      if (typeof k !== 'string' || k === 'then' || k === 'toJSON' || k === '$$typeof') return undefined;
      if (k in t) return t[k];
      asked.add(k);
      return async () => ({});
    },
  }) as unknown as NexusClient;
  return { client, releaseReopen, reads: () => reads, asked };
}

const text = (node: ReactTestInstance): string => node.children.map((c) => typeof c === 'string' ? c : text(c)).join('');
const flush = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const buttonByText = (root: ReactTestInstance, label: string) => root.findAllByType('button').find((b) => text(b).trim() === label);

async function openFreezeAndApply(editBeforeApply?: string) {
  globals.window = {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    localStorage: { getItem: () => null, setItem: () => {} },
    addEventListener: () => {}, removeEventListener: () => {},
  };
  const d = daemon();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(<NexusProvider client={d.client} queryClient={queryClient}><WorkflowsPanel /></NexusProvider>); });
  await flush();
  await act(async () => { r.root.findAllByType('button').find((b) => b.props.title === 'g@h00000000000')!.props.onClick(); });
  await flush();
  await act(async () => { buttonByText(r.root, 'YAML')!.props.onClick(); });
  const textarea = () => r.root.findByType('textarea');
  expect(textarea().props.value).toBe(STORED);
  await act(async () => { r.root.findByProps({ 'aria-label': 'Run ID' }).props.onChange({ target: { value: 'r1' } }); });
  await act(async () => { r.root.findAllByType('form').find((f) => f.findAllByProps({ 'aria-label': 'Run ID' }).length > 0)!.props.onSubmit({ preventDefault() {} }); });
  await flush();
  await act(async () => { buttonByText(r.root, '굳히기')!.props.onClick(); });
  await flush();
  // Optionally the person edits the unsaved draft *before* pressing [적용] on the strip.
  if (editBeforeApply !== undefined) await act(async () => { textarea().props.onChange({ target: { value: editBeforeApply } }); });
  await act(async () => { buttonByText(r.root, '적용')!.props.onClick(); });
  await flush();
  // A clean draft reopens the new version (read 2 held); a draft with unapplied edits is not reopened at all.
  expect(d.reads()).toBe(editBeforeApply === undefined ? 2 : 1);
  return { r, d, textarea, queryClient };
}

test('an edit typed while the post-freeze reopen is in flight stays on screen; the new version is not forced over it', async () => {
  const { r, d, textarea, queryClient } = await openFreezeAndApply();
  const edited = STORED.replace('type: notify', 'type: notify, label: mine');
  await act(async () => { textarea().props.onChange({ target: { value: edited } }); });
  await act(async () => { d.releaseReopen(); });
  await flush();
  expect(textarea().props.value).toBe(edited);
  expect(r.root.findAllByProps({ role: 'alert' }).map(text).join(' ')).toContain('The saved graph has a new version. Your draft is kept');
  act(() => r.unmount());
  queryClient.clear();
});

test('with no edit meanwhile the panel moves to the frozen version', async () => {
  const { r, d, textarea, queryClient } = await openFreezeAndApply();
  await act(async () => { d.releaseReopen(); });
  await flush();
  expect(textarea().props.value).toBe(FROZEN);
  expect(r.root.findAllByProps({ role: 'alert' }).map(text).join(' ')).not.toContain('Your draft is kept');
  act(() => r.unmount());
  queryClient.clear();
});

test('an unsaved edit made before [적용] stays on screen with the keep-draft notice; the panel does not reopen over it', async () => {
  const edited = STORED.replace('type: notify', 'type: notify, label: before-apply');
  const { r, d, textarea, queryClient } = await openFreezeAndApply(edited);
  await act(async () => { d.releaseReopen(); });
  await flush();
  expect(d.reads()).toBe(1);
  expect(textarea().props.value).toBe(edited);
  expect(r.root.findAllByProps({ role: 'alert' }).map(text).join(' ')).toMatch(/The saved graph is now version .* Your draft is kept/);
  act(() => r.unmount());
  queryClient.clear();
});

test('a save the daemon refuses is told by the step’s name; the draft stays on screen', async () => {
  globals.window = {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    localStorage: { getItem: () => null, setItem: () => {} }, addEventListener: () => {}, removeEventListener: () => {},
  };
  const d = daemon();
  const refusal = Object.assign(new Error('nexus 422 on /v1/graphs/g/v2/apply: {"ok":false}'), {
    status: 422, body: { issues: [{ check: 'owner-words', path: 'nodes[0].type', message: 'x' }] },
  });
  const client = new Proxy(d.client, { get: (t, k) => k === 'applyGraphV2' ? async () => { throw refusal; } : Reflect.get(t, k) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(<NexusProvider client={client} queryClient={queryClient}><WorkflowsPanel /></NexusProvider>); });
  await flush();
  await act(async () => { r.root.findAllByType('button').find((b) => b.props.title === 'g@h00000000000')!.props.onClick(); });
  await flush();
  await act(async () => { buttonByText(r.root, 'YAML')!.props.onClick(); });
  const edited = STORED.replace('id: a, type', 'id: a, label: mine, type');
  await act(async () => { r.root.findByType('textarea').props.onChange({ target: { value: edited } }); });
  await act(async () => { buttonByText(r.root, 'Save')!.props.onClick(); });
  await flush();
  const alert = r.root.findAllByProps({ role: 'alert' }).map(text).join(' ');
  expect(alert).toMatch(/: a$/);
  expect(alert).not.toContain('nexus');
  expect(r.root.findByType('textarea').props.value).toBe(edited);
  act(() => r.unmount());
  queryClient.clear();
});
