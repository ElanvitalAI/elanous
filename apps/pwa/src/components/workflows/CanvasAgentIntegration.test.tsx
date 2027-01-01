import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient } from '@tanstack/react-query';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GraphEditor } from '../editor/GraphEditor';
import { ChatMessageView } from '../chat/ChatMessage';
import { CanvasCell } from './CanvasAgentCatalog';
import { workflowText } from '../../../../../src/ui/workflow-brand';
import { cellLabel, CANVAS_CELL_ID, loadCellLayoutPolicy, openCell, readCellState } from '../../lib/cell-layout';
import layoutPack from '../../../../../graphs/policies/desktop-layout.yaml';
import { DaemonContext } from '../providers/DaemonProvider';
import { NexusProvider } from '../../nexus/hooks/use-nexus-context';
import { createNexusClient } from '../../nexus/client';
import { handleDesktopElanCards } from '../../../../../src/nexus/api/desktop-elan-cards';

test('workbench editor expands the real API projection and its resolved unit', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = mkdtempSync(join(tmpdir(), 'canvas-workbench-'));
  const previousWindow = globalThis.window;
  Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {}, history: { replaceState() {} } } });
  let tree: ReactTestRenderer | undefined;
  try {
    const agent = join(root, 'agents', 'sample');
    mkdirSync(agent, { recursive: true });
    mkdirSync(join(root, 'triggers', 'units'), { recursive: true });
    writeFileSync(join(agent, 'agent.yaml'), 'apiVersion: elanous/loop-agent@3\nmode: resident\naudience: product\nidentity: { id: sample }\nelan: {}\nsupervises: [{ graph: flow, file: triggers/flow.yaml }]\n');
    writeFileSync(join(root, 'triggers', 'flow.yaml'), 'nodes: [{ node_id: start, kind: subgraph, call: entry@1 }, { node_id: done, kind: gate }]\nedges: [{ from: start, to: done }]\n');
    writeFileSync(join(root, 'triggers', 'units', 'entry.yaml'), readFileSync('graphs/units/entry/entry.yaml', 'utf8'));
    const response = handleDesktopElanCards(new Request('http://device'), { agentsDir: join(root, 'agents'), stateRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    const result = await response.json();
    expect(response.status).toBe(200);
    expect(result.cards.map((card: { id: string; audience: string }) => [card.id, card.audience])).toEqual([['sample', 'product']]);
    const daemon = { config: { baseUrl: 'http://device', token: '' }, client: { fetchJson: async () => result } };
    const client = createNexusClient({ baseUrl: 'http://device', fetchImpl: (async () => Response.json({ kinds: [], graphs: [], workflows: [] })) as unknown as typeof fetch });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon as never}><NexusProvider client={client} queryClient={queryClient}><GraphEditor /></NexusProvider></DaemonContext.Provider>); });
    const card = tree!.root.findByProps({ 'data-canvas-agent': 'sample' });
    expect(card.findAllByProps({ 'data-canvas-node': 'start' })).toHaveLength(0);
    await act(async () => card.findByProps({ 'aria-expanded': false }).props.onClick());
    expect(card.findAllByProps({ 'data-canvas-edge': 'start->done' })).toHaveLength(1);
    await act(async () => card.findByProps({ 'data-canvas-node': 'start' }).props.onClick());
    expect(card.findAllByProps({ 'data-canvas-node': 'intake' })).toHaveLength(1);
  } finally {
    if (tree) await act(async () => tree!.unmount());
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.assign(globalThis, { window: previousWindow });
    rmSync(root, { recursive: true, force: true });
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  }
});

test('widget@1 resolves identity.id from the real API when the directory differs', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = mkdtempSync(join(tmpdir(), 'canvas-identity-'));
  let tree: ReactTestRenderer | undefined;
  try {
    const dir = join(root, 'agents', 'folder');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'agent.yaml'), 'apiVersion: elanous/loop-agent@3\nmode: resident\nidentity: { id: agent }\nelan: {}\nsupervises: []\n');
    const response = handleDesktopElanCards(new Request('http://device'), { agentsDir: join(root, 'agents'), stateRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.cards[0].id).toBe('folder');
    const daemon = { config: { baseUrl: 'http://device', token: '' }, client: { fetchJson: async () => result } };
    const client = createNexusClient({ baseUrl: 'http://device', fetchImpl: (async () => Response.json({})) as unknown as typeof fetch });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const message = { id: 'message', role: 'assistant' as const, text: '```canvas-widget\n{"contract":"widget@1","agent":"agent"}\n```', timestamp: 0 };
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon as never}><NexusProvider client={client} queryClient={queryClient}><ChatMessageView message={message} /></NexusProvider></DaemonContext.Provider>); });
    expect(tree!.root.findAllByProps({ 'data-canvas-agent': 'agent' })).toHaveLength(1);
  } finally {
    if (tree) await act(async () => tree!.unmount());
    rmSync(root, { recursive: true, force: true });
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  }
});

test('widget@1 assistant card shares the adapter while user text stays code', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const canvas = 'apiVersion: elanous/loop-agent@3\nidentity: { id: sample }\nsupervises: [{ graph: flow }]';
  const daemon = { config: { baseUrl: 'http://device', token: '' }, client: { fetchJson: async () => ({ cards: [{ id: 'sample', canvas, canvasGraphs: { flow: { nodes: [{ node_id: 'start' }] } } }] }) } };
  const client = createNexusClient({ baseUrl: 'http://device', fetchImpl: (async () => Response.json({})) as unknown as typeof fetch });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const text = '```canvas-widget\n{"contract":"widget@1","agent":"sample"}\n```';
  const message = { id: 'message', role: 'assistant' as const, text, timestamp: 0 };
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon as never}><NexusProvider client={client} queryClient={queryClient}><ChatMessageView message={message} /></NexusProvider></DaemonContext.Provider>); });
    const card = tree!.root.findByProps({ 'data-canvas-agent': 'sample' });
    await act(async () => card.findByProps({ 'aria-expanded': false }).props.onClick());
    expect(card.findAllByProps({ 'data-canvas-node': 'start' })).toHaveLength(1);
    await act(async () => tree!.update(<DaemonContext.Provider value={daemon as never}><NexusProvider client={client} queryClient={queryClient}><ChatMessageView message={{ ...message, role: 'user' }} /></NexusProvider></DaemonContext.Provider>));
    expect(tree!.root.findAllByProps({ 'data-canvas-agent': 'sample' })).toHaveLength(0);
    expect(JSON.stringify(tree!.toJSON())).toContain('widget@1');
  } finally {
    if (tree) await act(async () => tree!.unmount());
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  }
});

test('the Workbench canvas cell (desktop cell kind canvas) draws and expands the same adapter card from the real API', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = mkdtempSync(join(tmpdir(), 'canvas-cell-'));
  let tree: ReactTestRenderer | undefined;
  try {
    // The cell is a real cell kind: the layout policy accepts it, a saved layout keeps it, and its header says the brand.
    const policy = loadCellLayoutPolicy(layoutPack);
    expect(policy.cells.kinds).toContain('canvas');
    const opened = openCell(readCellState(null, policy, kind => `${kind}-1`), { id: CANVAS_CELL_ID, kind: 'canvas' }, policy);
    const reread = readCellState(JSON.stringify(opened), policy, kind => `${kind}-2`);
    const cell = reread.cells.find(c => c.id === CANVAS_CELL_ID);
    expect(cell?.kind).toBe('canvas');
    expect(cellLabel(cell!, () => '')).toBe(workflowText('workflow.brand'));

    const agent = join(root, 'agents', 'sample');
    mkdirSync(agent, { recursive: true });
    mkdirSync(join(root, 'triggers', 'units'), { recursive: true });
    writeFileSync(join(agent, 'agent.yaml'), 'apiVersion: elanous/loop-agent@3\nmode: resident\naudience: product\nidentity: { id: sample }\nelan: {}\nsupervises: [{ graph: flow, file: triggers/flow.yaml }]\n');
    writeFileSync(join(root, 'triggers', 'flow.yaml'), 'nodes: [{ node_id: start, kind: subgraph, call: entry@1 }, { node_id: done, kind: gate }]\nedges: [{ from: start, to: done }]\n');
    writeFileSync(join(root, 'triggers', 'units', 'entry.yaml'), readFileSync('graphs/units/entry/entry.yaml', 'utf8'));
    const result = await handleDesktopElanCards(new Request('http://device'), { agentsDir: join(root, 'agents'), stateRoot: root, authorize: () => true, ownerProof: () => true, federation: true }).json();
    const daemon = { config: { baseUrl: 'http://device', token: '' }, client: { fetchJson: async () => result } };
    const client = createNexusClient({ baseUrl: 'http://device', fetchImpl: (async () => Response.json({})) as unknown as typeof fetch });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon as never}><NexusProvider client={client} queryClient={queryClient}><CanvasCell /></NexusProvider></DaemonContext.Provider>); });
    const card = tree!.root.findByProps({ 'data-canvas-agent': 'sample' });
    expect(card.findAllByProps({ 'data-canvas-node': 'start' })).toHaveLength(0);
    await act(async () => card.findByProps({ 'aria-expanded': false }).props.onClick());
    expect(card.findAllByProps({ 'data-canvas-edge': 'start->done' })).toHaveLength(1);
    await act(async () => card.findByProps({ 'data-canvas-node': 'start' }).props.onClick());
    expect(card.findAllByProps({ 'data-canvas-node': 'intake' })).toHaveLength(1);
  } finally {
    if (tree) await act(async () => tree!.unmount());
    rmSync(root, { recursive: true, force: true });
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  }
});

test('the canvas cell of a person without Elan cards shows the Weave editor, not a blank page', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const daemon = { config: { baseUrl: 'http://device', token: '' }, client: { fetchJson: async () => ({ cards: [] }) } } as never;
  const client = createNexusClient({ baseUrl: 'http://device', token: '' } as never);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<DaemonContext.Provider value={daemon}><NexusProvider client={client} queryClient={new QueryClient()}><CanvasCell empty={<p>weave editor</p>} /></NexusProvider></DaemonContext.Provider>);
  });
  expect(JSON.stringify(tree.toJSON())).toContain('weave editor');
  await act(async () => { tree.unmount(); });
});

test('standalone Weave catalog restores HQ cards only with Advanced, from the real route', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = mkdtempSync(join(tmpdir(), 'canvas-standalone-'));
  const previousWindow = globalThis.window;
  let advanced = false;
  let listener: (() => void) | undefined;
  Object.assign(globalThis, { window: {
    localStorage: { getItem: (key: string) => key === 'elanous.desktop.advanced' && advanced ? '1' : null },
    addEventListener: (event: string, fn: () => void) => { if (event === 'elanous:nav-prefs') listener = fn; },
    removeEventListener() {},
  } });
  let tree: ReactTestRenderer | undefined;
  try {
    for (const [id, audience] of [['staff', 'hq'], ['personal', 'product']]) {
      const dir = join(root, 'agents', id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'agent.yaml'), `apiVersion: elanous/loop-agent@3\nmode: resident\naudience: ${audience}\nidentity: { id: ${id} }\nelan: {}\nsupervises: []\n`);
    }
    const paths: string[] = [];
    const daemon = { config: { baseUrl: 'http://device', token: '' }, client: { fetchJson: async (path: string) => {
      paths.push(path);
      return handleDesktopElanCards(new Request(`http://device${path}`), { agentsDir: join(root, 'agents'), stateRoot: root, authorize: () => true, ownerProof: () => false, federation: false }).json();
    } } };
    const client = createNexusClient({ baseUrl: 'http://device', fetchImpl: (async () => Response.json({})) as unknown as typeof fetch });
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon as never}><NexusProvider client={client} queryClient={new QueryClient()}><CanvasCell /></NexusProvider></DaemonContext.Provider>); });
    expect(paths).toEqual(['/v1/desktop/elan-cards?view=catalog']);
    expect(tree!.root.findAllByProps({ 'data-canvas-agent': 'personal' })).toHaveLength(1);
    expect(tree!.root.findAllByProps({ 'data-canvas-agent': 'staff' })).toHaveLength(0);
    await act(async () => { advanced = true; listener?.(); });
    expect(tree!.root.findAllByProps({ 'data-canvas-agent': 'staff' })).toHaveLength(1);
    await act(async () => { advanced = false; listener?.(); });
    expect(tree!.root.findAllByProps({ 'data-canvas-agent': 'staff' })).toHaveLength(0);
  } finally {
    if (tree) await act(async () => tree!.unmount());
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.assign(globalThis, { window: previousWindow });
    rmSync(root, { recursive: true, force: true });
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  }
});
