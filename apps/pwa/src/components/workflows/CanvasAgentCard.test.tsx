import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { CanvasAgentCard } from './CanvasAgentCard';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { handleDesktopElanCards } from '../../../../../src/nexus/api/desktop-elan-cards';
import type { CanvasGraphSource } from './canvas-view-adapter';

for (const seed of ['alpha', 'beta', 'gamma']) {
  test(`seed ${seed}: card expands its supervised graph and unit`, () => {
    const input = {
      yaml: `apiVersion: elanous/loop-agent@3\nidentity: { id: ${seed} }\nsupervises: [{ graph: flow }]`,
      graphs: { flow: { nodes: [{ node_id: 'start', call: 'entry@1' }, { node_id: 'done' }], edges: [{ from: 'start', to: 'done' }] } },
      units: { 'entry@1': { nodes: [{ node_id: 'inner' }] } },
    };
    let tree!: ReactTestRenderer;
    act(() => { tree = create(<CanvasAgentCard input={input} />); });
    try {
      expect(tree.root.findAllByProps({ 'data-canvas-node': 'start' })).toHaveLength(0);
      act(() => tree.root.findByProps({ 'aria-expanded': false }).props.onClick());
      expect(tree.root.findAllByProps({ 'data-canvas-edge': 'start->done' })).toHaveLength(1);
      expect(tree.root.findAllByProps({ 'data-canvas-node': 'inner' })).toHaveLength(0);
      act(() => tree.root.findByProps({ 'data-canvas-node': 'start' }).props.onClick());
      expect(tree.root.findAllByProps({ 'data-canvas-node': 'inner' })).toHaveLength(1);
      act(() => tree.root.findByProps({ 'data-canvas-node': 'start' }).props.onClick());
      expect(tree.root.findAllByProps({ 'data-canvas-node': 'inner' })).toHaveLength(0);
    } finally { act(() => tree.unmount()); }
  });
}

test('resident API supplies only the canvas declaration and preserves status fields', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-agent-'));
  try {
    const agent = join(root, 'agents', 'sample');
    mkdirSync(agent, { recursive: true });
    mkdirSync(join(root, 'triggers'), { recursive: true });
    mkdirSync(join(root, 'triggers', 'units'), { recursive: true });
    writeFileSync(join(root, 'triggers', 'units', 'entry.yaml'), readFileSync('graphs/units/entry/entry.yaml', 'utf8'));
    writeFileSync(join(root, 'triggers', 'flow.yaml'), 'nodes: [{ node_id: start, kind: subgraph, call: entry@1 }, { node_id: done, kind: gate }]\nedges: [{ from: start, to: done }]\nsecret: private-graph-value\n');
    writeFileSync(join(agent, 'agent.yaml'), `apiVersion: elanous/loop-agent@3\nidentity: { id: sample }\nmanifest: { name: Sample }\nelan: {}\ngoal: Watch\nsupervises: [{ graph: flow, file: triggers/flow.yaml }]\nsecrets: { token: private-value }\n`);
    const response = handleDesktopElanCards(new Request('http://device'), { agentsDir: join(root, 'agents'), stateRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    const body = await response.json() as { cards: Array<{ canvas: string; canvasGraphs: Record<string, unknown>; canvasUnits: Record<string, { nodes: Array<{ node_id: string }> }>; id: string; supervises: string; lastAction: string | null; nextCheck: unknown }> };
    expect(body.cards[0]?.id).toBe('sample');
    expect(body.cards[0]?.supervises).toBe('Watch');
    expect(body.cards[0]?.lastAction).toBeNull();
    expect(body.cards[0]?.nextCheck).toBeNull();
    expect(parse(body.cards[0]!.canvas)).toEqual({ apiVersion: 'elanous/loop-agent@3', identity: { id: 'sample' }, manifest: { name: 'Sample' }, supervises: [{ graph: 'flow' }] });
    expect(body.cards[0]!.canvasGraphs.flow).toEqual({ nodes: [{ node_id: 'start', kind: 'subgraph', call: 'entry@1' }, { node_id: 'done', kind: 'gate' }], edges: [{ from: 'start', to: 'done' }] });
    expect(body.cards[0]!.canvasUnits['entry@1']?.nodes.map(node => node.node_id)).toContain('intake');
    expect(JSON.stringify(body)).not.toContain('private-value');
    expect(JSON.stringify(body)).not.toContain('private-graph-value');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('agent and graph node identities do not share expansion state', () => {
  const input = {
    yaml: 'apiVersion: elanous/loop-agent@3\nidentity: { id: same }\nsupervises: [{ graph: first }, { graph: second }]',
    graphs: {
      first: { nodes: [{ node_id: 'same', call: 'one@1' }] },
      second: { nodes: [{ node_id: 'same', call: 'two@1' }] },
    },
    units: { 'one@1': { nodes: [{ node_id: 'inner-one' }] }, 'two@1': { nodes: [{ node_id: 'inner-two' }] } },
  };
  let tree!: ReactTestRenderer;
  act(() => { tree = create(<CanvasAgentCard input={input} />); });
  try {
    act(() => tree.root.findByProps({ 'aria-expanded': false }).props.onClick());
    expect(tree.root.findAllByProps({ 'data-canvas-node': 'inner-one' })).toHaveLength(0);
    expect(tree.root.findAllByProps({ 'data-canvas-node': 'inner-two' })).toHaveLength(0);
    const first = tree.root.findByProps({ 'aria-label': 'first' });
    act(() => first.findByProps({ 'data-canvas-node': 'same' }).props.onClick());
    expect(tree.root.findAllByProps({ 'data-canvas-node': 'inner-one' })).toHaveLength(1);
    expect(tree.root.findAllByProps({ 'data-canvas-node': 'inner-two' })).toHaveLength(0);
    expect(tree.root.findByProps({ 'aria-label': 'second' }).findByProps({ 'data-canvas-node': 'same' }).props['aria-expanded']).toBe(false);
  } finally { act(() => tree.unmount()); }
});

test('API v2 terminal and dependencies survive through rendered layout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-v2-'));
  let tree: ReactTestRenderer | undefined;
  try {
    mkdirSync(join(root, 'agents', 'sample'), { recursive: true });
    mkdirSync(join(root, 'graphs'), { recursive: true });
    writeFileSync(join(root, 'agents', 'sample', 'agent.yaml'), 'apiVersion: elanous/loop-agent@3\nidentity: { id: sample }\nelan: {}\nsupervises: [{ graph: flow, file: graphs/flow.yaml }]\n');
    writeFileSync(join(root, 'graphs', 'flow.yaml'), 'apiVersion: elanous.dev/graph/v2\nnodes: [{ id: start, type: store }, { id: middle, type: store, depends_on: [start] }]\nedges: [{ from: middle, to: done }]\nterminal: [done]\n');
    const response = handleDesktopElanCards(new Request('http://device'), { agentsDir: join(root, 'agents'), stateRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    const { cards } = await response.json() as { cards: Array<{ canvas: string; canvasGraphs: Record<string, CanvasGraphSource>; canvasUnits: Record<string, CanvasGraphSource> }> };
    const card = cards[0]!;
    expect(card.canvasGraphs.flow.apiVersion).toBe('elanous.dev/graph/v2');
    expect(card.canvasGraphs.flow.terminal).toEqual(['done']);
    expect(card.canvasGraphs.flow.nodes[1].depends_on).toEqual(['start']);
    act(() => { tree = create(<CanvasAgentCard input={{ yaml: card.canvas, graphs: card.canvasGraphs, units: card.canvasUnits }} />); });
    act(() => tree!.root.findByProps({ 'aria-expanded': false }).props.onClick());
    expect(tree!.root.findAllByProps({ 'data-canvas-edge': 'start->middle' })).toHaveLength(1);
    expect(tree!.root.findAllByProps({ 'data-canvas-edge': 'middle->done' })).toHaveLength(1);
    const start = tree!.root.findByProps({ 'data-canvas-node': 'start' }).props.style.left;
    const middle = tree!.root.findByProps({ 'data-canvas-node': 'middle' }).props.style.left;
    const done = tree!.root.findByProps({ 'data-canvas-node': 'done' }).props.style.left;
    expect(start).toBeLessThan(middle);
    expect(middle).toBeLessThan(done);
  } finally { if (tree) act(() => tree!.unmount()); rmSync(root, { recursive: true, force: true }); }
});

test('repository v3 agent without elan status metadata appears with its supervised graph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-repository-agent-'));
  try {
    const agent = join(root, 'loop-agents', 'bottleneck-doctor');
    mkdirSync(agent, { recursive: true });
    mkdirSync(join(root, 'triggers'), { recursive: true });
    // The repository definitions were removed in LEAD-CONSOLIDATE-9. Keep their
    // relevant original fields as a stable regression fixture, without elan metadata.
    writeFileSync(join(agent, 'agent.yaml'), 'apiVersion: elanous/loop-agent@3\nmode: resident\nmanifest: { name: bottleneck-doctor }\nidentity: { id: bottleneck-doctor }\nsupervises: [{ graph: bottleneck-doctor, file: triggers/bottleneck-doctor.yaml }]\n');
    writeFileSync(join(root, 'triggers', 'bottleneck-doctor.yaml'), 'graph_id: bottleneck-doctor\nentry_node: observe\nterminal_nodes: [done, failed]\nnodes: [{ node_id: observe, kind: observe }, { node_id: rank, kind: "kit:bottleneck-doctor" }, { node_id: done, kind: gate }, { node_id: failed, kind: gate }]\nedges: [{ from: observe, map: { ok: rank, fail: failed, error: failed } }]\n');
    const response = handleDesktopElanCards(new Request('http://device'), { agentsDir: join(root, 'loop-agents'), stateRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    const body = await response.json() as { cards: Array<{ id: string; canvas: string; canvasGraphs: Record<string, CanvasGraphSource>; canvasUnits: Record<string, CanvasGraphSource> }> };
    const card = body.cards.find(item => item.id === 'bottleneck-doctor');
    expect(card?.canvasGraphs?.['bottleneck-doctor']?.nodes.length).toBeGreaterThan(0);
    let tree!: ReactTestRenderer;
    act(() => { tree = create(<CanvasAgentCard input={{ yaml: card!.canvas, graphs: card!.canvasGraphs, units: card!.canvasUnits }} />); });
    try {
      act(() => tree.root.findByProps({ 'aria-expanded': false }).props.onClick());
      expect(tree.root.findAllByProps({ 'aria-label': 'bottleneck-doctor' })).toHaveLength(1);
      expect(tree.root.findAllByProps({ 'data-canvas-node': 'observe' })).toHaveLength(1);
    } finally { act(() => tree.unmount()); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ordinary declarations without elan metadata remain excluded', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-ordinary-'));
  try {
    for (const [id, yaml] of [
      ['ordinary', 'name: ordinary\nmode: resident\n'],
      ['nonresident', 'apiVersion: elanous/loop-agent@3\nmode: manual\nidentity: { id: nonresident }\n'],
    ]) {
      const dir = join(root, 'agents', id!);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'agent.yaml'), yaml!);
    }
    const response = handleDesktopElanCards(new Request('http://device'), { agentsDir: join(root, 'agents'), stateRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    expect(await response.json()).toEqual({ cards: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const seed of ['no-supervises', 'empty-list', 'blank-graph']) {
  test(`E1 seed ${seed}: an Elan that supervises no graph renders a card with no expand control and no error`, () => {
    const supervises = seed === 'no-supervises' ? '' : seed === 'empty-list' ? '\nsupervises: []' : "\nsupervises: [{ graph: '' }]";
    const input = { yaml: `apiVersion: elanous/loop-agent@3\nidentity: { id: lone }\nmanifest: { name: Lone }${supervises}`, graphs: {} };
    let tree!: ReactTestRenderer;
    act(() => { tree = create(<CanvasAgentCard input={input} />); });
    try {
      expect(tree.root.findAllByProps({ 'data-canvas-agent': 'lone' })).toHaveLength(1);
      expect(tree.root.findAll(node => node.props['aria-expanded'] !== undefined)).toHaveLength(0);
      expect(tree.root.findAllByProps({ role: 'status' })).toHaveLength(0);
      expect(JSON.stringify(tree.toJSON())).toContain('Lone');
    } finally { act(() => tree.unmount()); }
  });
}

test('E1 through the real Elan cards API: an Elan with no supervised graph renders a card with no expand control and no error', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-agent-lone-'));
  try {
    const agent = join(root, 'agents', 'lone');
    mkdirSync(agent, { recursive: true });
    writeFileSync(join(agent, 'agent.yaml'), 'apiVersion: elanous/loop-agent@3\nidentity: { id: lone }\nmanifest: { name: Lone }\nelan: {}\ngoal: Stay idle\n');
    const response = handleDesktopElanCards(new Request('http://device'), { agentsDir: join(root, 'agents'), stateRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    const body = await response.json() as { cards: Array<{ id: string; canvas?: string; canvasGraphs?: Record<string, CanvasGraphSource>; canvasUnits?: Record<string, CanvasGraphSource> }> };
    const card = body.cards.find(item => item.id === 'lone');
    expect(card?.canvas).toBeDefined();
    let tree!: ReactTestRenderer;
    act(() => { tree = create(<CanvasAgentCard input={{ yaml: card!.canvas!, graphs: card!.canvasGraphs ?? {}, units: card!.canvasUnits ?? {} }} />); });
    try {
      expect(tree.root.findAllByProps({ 'data-canvas-agent': 'lone' })).toHaveLength(1);
      expect(tree.root.findAll(node => node.props['aria-expanded'] !== undefined)).toHaveLength(0);
      expect(tree.root.findAllByProps({ role: 'status' })).toHaveLength(0);
    } finally { act(() => tree.unmount()); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
