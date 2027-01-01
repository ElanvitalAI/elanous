import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { ReactFlow } from '@xyflow/react';
import { createNexusClient, type GraphKindEntry, type NexusClient } from '@/nexus/client';
import { GraphCanvasEditor, type GraphCanvasContext } from './GraphCanvasEditor';
import { addNode, emptyGraph } from './graph-canvas-model';
import { GraphWizardChat } from './GraphWizardChat';
import { useWizardCanvas } from './use-wizard-canvas';
import type { WizardClient } from './graph-wizard';

/** GRAPH-WIZARD review must-fix ①: the chat ↔ canvas wiring is exercised through the REAL `GraphCanvasEditor`
 *  and the same `useWizardCanvas` hook `GraphEditor` uses — not a stand-in canvas. */

const T1 = `graph_id: ai-news
entry_node: fetch
terminal_nodes: [send]
nodes:
  - node_id: fetch
    kind: agent
    recipe: cmd:fetch
  - node_id: send
    kind: agent
    recipe: cmd:send
edges:
  - from: fetch
    to: send
`;
const T2 = T1.replace('terminal_nodes: [send]', 'terminal_nodes: [send]').replace(`  - node_id: send`, `  - node_id: approve
    kind: hitl
    recipe: cmd:approve
  - node_id: send`).replace(`  - from: fetch
    to: send`, `  - from: fetch
    to: approve
  - from: approve
    to: send`);

const palette: GraphKindEntry[] = ['agent', 'hitl'].map((kind) => ({ graph: 'harness', kind, plugin: null, description: '', schema: {}, core: true }));

const noop = () => {};
const createNodeMock = () => ({
  closest: () => null, querySelector: () => null, querySelectorAll: () => [], contains: () => false, getRootNode: () => null,
  focus: noop, blur: noop, scrollTo: noop, addEventListener: noop, removeEventListener: noop, setAttribute: noop,
  getBoundingClientRect: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }),
  clientWidth: 1000, clientHeight: 600, offsetWidth: 1000, offsetHeight: 600, style: {}, ownerDocument: globalThis.document,
});

function setup(replies: Array<{ status: number; body: unknown }>, wizardMode = false, installedPacks?: Array<{ id: string; title: string }>) {
  const calls: Array<Record<string, unknown>> = [];
  const saves: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/v1/graphs/wizard')) {
      calls.push(JSON.parse(String(init?.body ?? '{}')));
      const reply = replies.shift()!;
      return new Response(JSON.stringify(await reply.body), { status: reply.status });
    }
    if (String(url).endsWith('/yaml') && init?.method === 'PUT') {
      saves.push(JSON.parse(String(init.body ?? '{}')));
      return new Response(JSON.stringify({ id: 'ai-news', source: 'mine', editable: true, saved: true, version: 2 }), { status: 200 });
    }
    if (String(url).endsWith('/v1/graphs') && init?.method === 'POST') {
      saves.push(JSON.parse(String(init.body ?? '{}')));
      return new Response(JSON.stringify({ id: 'ai-news', source: 'mine', editable: true, saved: true, version: 1 }), { status: 201 });
    }
    if (String(url).endsWith('/v1/graphs')) return new Response(JSON.stringify({ graphs: [] }), { status: 200 });
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  const nexus = createNexusClient({ baseUrl: 'http://daemon', fetchImpl });
  const wizardClient: WizardClient = { graphWizard: (body, opts) => nexus.graphWizard!(body, opts) };
  const seen: { context: GraphCanvasContext | null } = { context: null };
  function Editor({ client }: { client: NexusClient }) {
    const wizard = useWizardCanvas(50);
    return <>
      <GraphCanvasEditor palette={palette} client={client} wizardMode={wizardMode}
        {...(wizard.replace ? { replace: wizard.replace } : {})}
        {...(wizard.highlight ? { highlight: wizard.highlight } : {})}
        nodeLabels={wizard.labels}
        installedPacks={installedPacks}
        {...(wizard.steps ? { wizardSteps: wizard.steps } : {})}
        onChange={(context) => { wizard.onChange(context); seen.context = context; }} />
      <GraphWizardChat client={wizardClient} current={wizard.current} laid={wizard.laid} onApply={wizard.apply} onRestore={wizard.restore} />
    </>;
  }
  let root!: ReturnType<typeof create>;
  act(() => { root = create(<Editor client={nexus} />, { createNodeMock }); });
  return { root, calls, seen, saves };
}

const text = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(text).join('');
const buttons = (root: ReactTestInstance, label: string) => root.findAllByType('button').filter((button) => text(button) === label);
async function say(root: ReactTestInstance, prompt: string) {
  const chat = root.findByProps({ 'data-testid': 'graph-wizard-chat' });
  await act(async () => { chat.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: prompt } }); });
  await act(async () => { chat.findByType('form').props.onSubmit({ preventDefault() {} }); await Bun.sleep(10); });
}

describe('GRAPH-WIZARD chat ↔ real canvas', () => {
  // ReactFlow's d3 transition may run after unmount. Keep the DOM shims until
  // its scheduled work settles, then restore the exact previous globals.
  const g = globalThis as Record<string, unknown>;
  const keys = ['IS_REACT_ACT_ENVIRONMENT', 'window', 'ResizeObserver', 'requestAnimationFrame', 'SVGElement'] as const;
  let originals: Map<string, PropertyDescriptor | undefined>;
  beforeEach(() => {
    originals = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(g, key)]));
    g.IS_REACT_ACT_ENVIRONMENT = true;
    if (typeof g.requestAnimationFrame !== 'function') g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
    if (typeof g.ResizeObserver !== 'function') g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    if (typeof g.SVGElement !== 'function') g.SVGElement = class SVGElementStub {};
    g.window = { setTimeout, clearTimeout, requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0), cancelAnimationFrame: (id: number) => clearTimeout(id), addEventListener: noop, removeEventListener: noop, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) };
  });
  afterEach(async () => {
    await Bun.sleep(850);
    for (const key of keys) {
      const previous = originals.get(key);
      if (previous && !('value' in previous && previous.value === undefined)) Object.defineProperty(g, key, previous);
      else delete g[key];
    }
  });

  test('box selection updates the chat range without selecting outside nodes', async () => {
    const { root, seen } = setup([]);
    await act(async () => { root.root.findByProps({ 'aria-label': 'AI agent 노드 추가' }).props.onClick(); });
    await act(async () => { root.root.findByProps({ 'aria-label': 'AI agent 노드 추가' }).props.onClick(); });
    await act(async () => { root.root.findByProps({ 'aria-label': 'AI agent 노드 추가' }).props.onClick(); });
    const flow = () => root.root.findByType(ReactFlow);
    expect(flow().props.selectionOnDrag).toBe(true);
    const ids = seen.context!.graph.nodes.map(node => node.id);
    await act(async () => { flow().props.onNodesChange([{ type: 'select', id: ids[0], selected: true }, { type: 'select', id: ids[1], selected: true }, { type: 'select', id: ids[2], selected: false }]); });
    expect(seen.context!.selectedNodeIds).toEqual([ids[0], ids[1]]);
    expect(flow().props.nodes.find((node: { id: string }) => node.id === ids[2]).selected).toBe(false);
    act(() => { root.unmount(); });
  });

  test('unit card click opens its breadcrumb and group box while the folded view rejects edits', async () => {
    let graph = emptyGraph('unit-demo');
    graph = addNode(graph, { kind: 'agent', id: 'plan' }).graph;
    graph = addNode(graph, { kind: 'agent', id: 'build' }).graph;
    graph = addNode(graph, { kind: 'agent', id: 'ship' }).graph;
    graph = { ...graph, nodes: graph.nodes.map((node) => ({ ...node, extra: { group: node.id === 'ship' ? 'delivery' : 'work' } })) };
    let current: GraphCanvasContext | null = null;
    let root!: ReturnType<typeof create>;
    act(() => { root = create(<GraphCanvasEditor palette={palette} client={null} initialGraph={graph} onChange={(value) => { current = value; }} />, { createNodeMock }); });
    const toggle = root.root.findByProps({ 'data-testid': 'toggle-units' });
    act(() => { toggle.props.onClick(); });
    const flow = root.root.findByType(ReactFlow);
    expect(flow.props.nodes.some((node: { id: string }) => node.id === 'group:work')).toBe(true);
    expect(root.root.findByProps({ 'aria-label': '그래프 id' }).props.disabled).toBe(true);
    const paletteButton = root.root.findByProps({ 'aria-label': 'AI agent 노드 추가' });
    expect(paletteButton.props.disabled).toBe(true);
    act(() => { paletteButton.props.onClick(); });
    expect(current!.graph.nodes).toHaveLength(3);

    act(() => { flow.props.onNodeClick({}, { id: 'group:work', type: 'canvas' }); });
    expect(text(root.root.findByProps({ 'data-testid': 'unit-breadcrumb' }))).toContain('work');
    expect(root.root.findByType(ReactFlow).props.nodes.some((node: { type: string; data: { group?: string } }) =>
      node.type === 'groupBox' && node.data.group === 'work')).toBe(true);
    expect(root.root.findByType(ReactFlow).props.nodes.some((node: { id: string }) => node.id === 'group:delivery')).toBe(true);
    act(() => { root.root.findByProps({ 'aria-label': '그래프 캔버스' }).props.onDrop({
      dataTransfer: { getData: () => 'agent' }, preventDefault: noop, clientX: 20, clientY: 20,
    }); });
    act(() => { root.root.findByType(ReactFlow).props.onNodeClick({}, { id: 'plan', type: 'canvas' }); });
    expect(current!.graph.nodes).toHaveLength(3);
    expect(root.root.findAll((node) => node.type === 'aside' && node.props['aria-label'] === '속성')).toHaveLength(0);
    act(() => { root.unmount(); });
  });

  test('create → edit lands on the canvas (its YAML goes back as currentYaml) → undo restores it', async () => {
    const { root, calls, seen } = setup([
      { status: 200, body: { ok: true, yaml: T1, base: 'daily-digest', issues: [], attempts: 1, summary: '노드 2개 추가' } },
      { status: 200, body: { ok: true, yaml: T2, base: 'daily-digest', issues: [], attempts: 1, summary: '승인 노드 추가' } },
    ]);
    await say(root.root, '매일 아침 AI 뉴스 요약해서 텔레그램으로');
    expect(calls[0]!.currentYaml).toBeUndefined();
    expect(seen.context!.graph.nodes.map((node) => node.id)).toEqual(['fetch', 'send']);
    expect(seen.context!.graphId).toBe('ai-news');
    const afterT1 = seen.context!;

    await say(root.root, '보내기 전에 내가 승인하게 해줘');
    expect(calls[1]!.currentYaml).toBe(afterT1.yaml);
    expect(seen.context!.graph.nodes.map((node) => node.id)).toEqual(['fetch', 'approve', 'send']);
    // The canvas paints the new node as «just added».
    expect(JSON.stringify(root.toJSON())).toContain('graph-wizard-new');
    await act(async () => { await Bun.sleep(80); });
    expect(JSON.stringify(root.toJSON())).not.toContain('graph-wizard-new');

    await act(async () => { buttons(root.root, '되돌리기')[1]!.props.onClick(); await Bun.sleep(5); });
    expect(seen.context!.yaml).toBe(afterT1.yaml);
    expect(seen.context!.graph.nodes.map((node) => node.id)).toEqual(['fetch', 'send']);
    act(() => root.unmount());
  });

  test('wizard mode gives the canvas the width: no properties panel until something is selected; hand mode keeps it', async () => {
    const wizard = setup([], true);
    expect(wizard.root.root.findAll((node) => node.type === 'aside' && node.props['aria-label'] === '속성')).toHaveLength(0);
    act(() => wizard.root.unmount());
    const hand = setup([], false);
    expect(hand.root.root.findAll((node) => node.type === 'aside' && node.props['aria-label'] === '속성')).toHaveLength(1);
    act(() => hand.root.unmount());
  });

  test('v2 reply: Korean labels title the cards (id underneath) and the bubble says why the base was picked', async () => {
    const { root } = setup([
      { status: 200, body: { ok: true, yaml: T1, base: 'wizard-collect-summarize-send', baseReason: '수집→요약→발송 흐름과 가장 가깝다', issues: [], attempts: 1, summary: '노드 2개 추가', labels: { fetch: '뉴스 수집', send: '텔레그램 발송' } } },
    ]);
    await say(root.root, '매일 아침 AI 뉴스 요약해서 텔레그램으로');
    const tree = JSON.stringify(root.toJSON());
    expect(tree).toContain('뉴스 수집');
    expect(tree).toContain('텔레그램 발송');
    expect(text(root.root.findByProps({ 'data-testid': 'wizard-base' }))).toBe('기반: wizard-collect-summarize-send — 이유 수집→요약→발송 흐름과 가장 가깝다');
    act(() => root.unmount());
  });

  for (const word of ['undo', '되돌려 줘']) test(`«${word}» puts the card's old name back on the canvas, not only its content`, async () => {
    const { root } = setup([
      { status: 200, body: { ok: true, yaml: T1, issues: [], summary: '노드 2개 추가', labels: { fetch: '뉴스 수집', send: '텔레그램 발송' } } },
      { status: 200, body: { ok: true, yaml: T1.replace('cmd:fetch', 'cmd:reply'), issues: [], summary: '바꿈', labels: { fetch: '영어 답장 초안' } } },
    ]);
    const cards = () => root.root.findByType(ReactFlow).props.nodes.map((node: { data: unknown }) => JSON.stringify(node.data)).join();
    await say(root.root, '매일 아침 AI 뉴스 요약해서 텔레그램으로');
    expect(cards()).toContain('뉴스 수집');
    await say(root.root, '영어 답장 초안으로 바꿔 줘');
    expect(cards()).toContain('영어 답장 초안');
    await say(root.root, word);
    expect(cards()).toContain('뉴스 수집');
    expect(cards()).toContain('텔레그램 발송');
    expect(cards()).not.toContain('영어 답장 초안');
    act(() => root.unmount());
  });

  test('undo after a refused request leaves the canvas alone; two undos take back two changes, one each; then nothing is left to undo', async () => {
    const T3 = T1.replace('cmd:fetch', 'cmd:second');
    const refused = { ok: true, yaml: T1, issues: [] };
    const { root, seen, calls } = setup([{ status: 200, body: { ok: true, yaml: T1, issues: [] } }, { status: 200, body: { ok: true, yaml: T3, issues: [] } }, { status: 200, body: refused }]);
    const chat = () => text(root.root.findByProps({ 'data-testid': 'graph-wizard-chat' }));
    const recipe = () => seen.context!.graph.nodes.find((node) => node.id === 'fetch')?.recipe;
    await say(root.root, 'undo');
    expect(chat()).toContain('Nothing to undo.');
    await say(root.root, 'create');
    await say(root.root, 'second');
    refused.yaml = seen.context!.yaml.replace('cmd:send', 'cmd:other');
    await act(async () => { root.root.findByType(ReactFlow).props.onNodeClick({}, { id: 'fetch', type: 'canvas' }); });
    await say(root.root, 'touch send');
    expect(chat()).toContain('적용하지 않았습니다');
    await say(root.root, '되돌려 줘');
    expect(recipe()).toBe('cmd:second');
    expect(chat()).toContain('Your last request did not change the canvas');
    await say(root.root, '되돌려 줘');
    expect(recipe()).toBe('cmd:fetch');
    await say(root.root, '되돌려 줘');
    expect(seen.context!.graph.nodes).toHaveLength(0);
    await say(root.root, '되돌려 줘');
    expect(chat().split('Nothing to undo.')).toHaveLength(3);
    expect(calls).toHaveLength(3);
    act(() => root.unmount());
  });

  test('an undo that emptied the canvas can be put back, step by step, with the card names', async () => {
    const { root, seen } = setup([
      { status: 200, body: { ok: true, yaml: T1, issues: [], labels: { fetch: '뉴스 수집' } } },
      { status: 200, body: { ok: true, yaml: T1.replace('cmd:fetch', 'cmd:second'), issues: [], labels: { fetch: '두 번째' } } },
    ]);
    const cards = () => root.root.findByType(ReactFlow).props.nodes.map((node: { data: unknown }) => JSON.stringify(node.data)).join();
    const press = async () => { await act(async () => { buttons(root.root, 'Put it back')[0]!.props.onClick(); await Bun.sleep(20); }); };
    await say(root.root, 'create');
    await say(root.root, 'second');
    await say(root.root, 'undo');
    await say(root.root, 'undo');
    expect(seen.context!.graph.nodes).toHaveLength(0);
    await press();
    expect(cards()).toContain('뉴스 수집');
    await press();
    expect(cards()).toContain('두 번째');
    expect(seen.context!.graph.nodes.find((node) => node.id === 'fetch')!.recipe).toBe('cmd:second');
    expect(buttons(root.root, 'Put it back')).toHaveLength(0);
    act(() => root.unmount());
  });

  test('an older daemon without labels/baseReason: ids stay the titles and no base line is shown', async () => {
    const { root } = setup([{ status: 200, body: { ok: true, yaml: T1, base: 'daily-digest', issues: [], attempts: 1, summary: '노드 2개 추가' } }]);
    await say(root.root, '매일 아침 AI 뉴스 요약해서 텔레그램으로');
    expect(root.root.findAllByProps({ 'data-testid': 'wizard-base' })).toHaveLength(0);
    expect(JSON.stringify(root.toJSON())).not.toContain('뉴스 수집');
    act(() => root.unmount());
  });

  test('«저장» sends the wizard steps with the YAML (the server keeps them so «실행» runs real steps)', async () => {
    const steps = { fetch: { label: '뉴스 수집', step: 'web-search', arg: '오늘 AI 뉴스', retries: 2 }, send: { label: '텔레그램 발송', step: 'telegram-send' } };
    const { root, saves, seen } = setup([{ status: 200, body: { ok: true, yaml: T1, issues: [], attempts: 1, summary: '노드 2개 추가', steps } }]);
    await say(root.root, '매일 아침 AI 뉴스 요약해서 텔레그램으로');
    const save = root.root.findAllByType('button').find((button) => text(button) === '저장')!;
    await act(async () => { save.props.onClick(); await Bun.sleep(20); });
    expect(saves).toHaveLength(1);
    expect(saves[0]).toEqual({ id: 'ai-news', yaml: seen.context!.yaml, steps });
    act(() => root.unmount());
  });

  test('the knowledge node form changes the pack saved with its runnable step', async () => {
    const oldPack = 'pack:fab-knowledge@1.0.0';
    const nextPack = 'pack:fab-knowledge@2.0.0';
    const steps = { fetch: { label: '팩 검색', step: 'knowledge-rag', arg: oldPack } };
    const { root, saves } = setup([{ status: 200, body: { ok: true, yaml: T1, issues: [], steps } }], false,
      [{ id: oldPack, title: '공정 1' }, { id: nextPack, title: '공정 2' }]);
    await say(root.root, '팩 근거로 지침 작성');
    const canvas = root.root.findByType(GraphCanvasEditor);
    await act(async () => { canvas.findAll((item) => typeof item.props.onNodeClick === 'function')[0]!.props.onNodeClick({}, { id: 'fetch' }); });
    const select = root.root.findByProps({ 'aria-label': '지식(RAG) 팩' });
    expect(select.props.value).toBe(oldPack);
    await act(async () => { select.props.onChange({ target: { value: nextPack } }); });
    expect(root.root.findByProps({ 'aria-label': '지식(RAG) 팩' }).props.value).toBe(nextPack);
    expect(root.root.findAllByType('button').find((button) => text(button) === '저장')!.props.disabled).toBe(false);
    const save = root.root.findAllByType('button').find((button) => text(button) === '저장')!;
    await act(async () => { save.props.onClick(); await Bun.sleep(20); });
    expect(saves[0]?.steps).toEqual({ fetch: { ...steps.fetch, arg: nextPack } });
    act(() => root.unmount());
  });

  test('steps follow the turn: a reply without steps saves none; undo puts the earlier turn\'s steps back', async () => {
    const steps = { fetch: { label: '뉴스 수집', step: 'web-search', arg: '오늘 AI 뉴스' } };
    const { root, saves } = setup([
      { status: 200, body: { ok: true, yaml: T1, issues: [], attempts: 1, summary: 'T1', steps } },
      { status: 200, body: { ok: true, yaml: T2, issues: [], attempts: 1, summary: 'T2' } },
    ]);
    await say(root.root, '첫 말');
    await say(root.root, '둘째 말');
    const save = () => root.root.findAllByType('button').find((button) => text(button) === '저장')!;
    await act(async () => { save().props.onClick(); await Bun.sleep(20); });
    expect(saves.at(-1)!.steps).toBeUndefined();
    await act(async () => { buttons(root.root, '되돌리기')[1]!.props.onClick(); await Bun.sleep(20); });
    await act(async () => { save().props.onClick(); await Bun.sleep(20); });
    expect(saves).toHaveLength(2);
    expect(saves.at(-1)!.steps).toEqual(steps);
    act(() => root.unmount());
  });

  test('a pointed card takes precedence over a previously selected card', async () => {
    const { root, seen } = setup([{ status: 200, body: { ok: true, yaml: T1, issues: [] } }]);
    await say(root.root, 'create');
    await act(async () => { root.root.findByType(ReactFlow).props.onNodeClick({}, { id: 'fetch', type: 'canvas' }); });
    expect(seen.context!.selectedNodeIds).toEqual(['fetch']);
    await act(async () => { root.root.findByType(ReactFlow).props.onNodeMouseEnter({}, { id: 'send', type: 'canvas' }); });
    expect(seen.context!.selectedNodeIds).toEqual(['send']);
    await act(async () => { root.root.findByType(ReactFlow).props.onNodeMouseLeave(); });
    expect(seen.context!.selectedNodeIds).toEqual(['fetch']);
    act(() => root.unmount());
  });

  test('undo after dragging a card of the first draft keeps the canvas and says why', async () => {
    const { root, seen } = setup([{ status: 200, body: { ok: true, yaml: T1, issues: [] } }]);
    await say(root.root, 'create');
    await act(async () => { root.root.findByType(ReactFlow).props.onNodesChange([{ type: 'position', id: 'send', position: { x: 713, y: 519 }, dragging: true }]); });
    const kept = seen.context!.graph;
    await say(root.root, '되돌려 줘');
    expect(seen.context!.graph).toEqual(kept);
    const chat = text(root.root.findByProps({ 'data-testid': 'graph-wizard-chat' }));
    expect(chat).toContain('You changed this by hand after I made it');
    expect(chat).not.toContain('Undone.');
    act(() => root.unmount());
  });

  test('a card rested on stays the target while the pointer moves to the chat; passing over it does not', async () => {
    const edit = { ok: true, yaml: T1, issues: [] };
    const { root, seen, calls } = setup([{ status: 200, body: { ok: true, yaml: T1, issues: [] } }, { status: 200, body: edit }]);
    await say(root.root, 'create');
    edit.yaml = seen.context!.yaml.replace('cmd:fetch', 'cmd:updated');
    const canvas = () => root.root.findByType(ReactFlow).props;
    await act(async () => { canvas().onNodeMouseEnter({}, { id: 'send', type: 'canvas' }); });
    await act(async () => { canvas().onNodeMouseLeave(); });
    expect(seen.context!.selectedNodeIds).toEqual([]);
    const rest = async (id: string, drag = false) => {
      await act(async () => { canvas().onNodeMouseEnter({}, { id, type: 'canvas' }); if (drag) canvas().onNodeDragStart(); await Bun.sleep(450); });
      await act(async () => { canvas().onNodeMouseLeave(); });
    };
    await rest('send', true);
    expect(seen.context!.selectedNodeIds).toEqual([]);
    await rest('send');
    expect(seen.context!.selectedNodeIds).toEqual(['send']);
    await act(async () => { canvas().onPaneClick(); });
    expect(seen.context!.selectedNodeIds).toEqual([]);
    await rest('fetch');
    await say(root.root, 'change this one');
    expect(calls[1]!.prompt).toContain('선택 범위 노드: fetch');
    expect(seen.context!.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:updated');
    expect(seen.context!.graph.nodes.find(node => node.id === 'send')!.recipe).toBe('cmd:send');
    expect(seen.context!.selectedNodeIds).toEqual([]);
    act(() => root.unmount());
  });

  test('an answer that leaves the graph as it was is not an undoable change', async () => {
    const { root, seen } = setup([
      { status: 200, body: { ok: true, yaml: T1, issues: [] } },
      { status: 200, body: { ok: true, yaml: T1, issues: [], summary: 'That card is outside the selection, so nothing changed.' } },
    ]);
    await say(root.root, 'create');
    const before = seen.context!.yaml;
    await say(root.root, 'delete the other card');
    expect(buttons(root.root, '되돌리기')).toHaveLength(1);
    await say(root.root, '되돌려 줘');
    expect(seen.context!.yaml).toBe(before);
    expect(text(root.root.findByProps({ 'data-testid': 'graph-wizard-chat' }))).not.toContain('되돌렸습니다');
    act(() => root.unmount());
  });

  test('hovering a card hands its measured size back, so the card is not hidden and the pointer stays on it', async () => {
    const { root } = setup([{ status: 200, body: { ok: true, yaml: T1, issues: [] } }]);
    await say(root.root, 'create');
    const flow = () => root.root.findByType(ReactFlow);
    const card = () => flow().props.nodes!.find(node => node.id === 'fetch')!;
    await act(async () => { flow().props.onNodesChange!([{ type: 'dimensions', id: 'fetch', dimensions: { width: 180, height: 88 } }]); });
    await act(async () => { flow().props.onNodeMouseEnter!({} as never, card()); });
    expect(card().measured).toEqual({ width: 180, height: 88 });
    act(() => root.unmount());
  });

  test('a card placed by hand stays there through every later request', async () => {
    const { root, seen } = setup(['cmd:send', 'cmd:one', 'cmd:two'].map((recipe) => ({ status: 200, body: { ok: true, yaml: T1.replace('cmd:send', recipe), issues: [] } })));
    await say(root.root, 'create');
    await act(async () => { root.root.findByType(ReactFlow).props.onNodesChange!([{ type: 'position', id: 'send', position: { x: 713, y: 519 }, dragging: true }]); });
    for (const words of ['first change', 'second change']) {
      await say(root.root, words);
      expect(seen.context!.graph.nodes.find(node => node.id === 'send')).toMatchObject({ x: 713, y: 519 });
    }
    act(() => root.unmount());
  });

  test('selected card voice edit changes only that card and spoken undo restores it', async () => {
    let recognizer: FakeRecognition;
    class FakeRecognition {
      processLocally = false;
      onresult: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() { recognizer = this; }
      start() {}
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
      hear(value: string) {
        this.onresult?.({ results: [{ 0: { transcript: value }, isFinal: true, length: 1 }] });
        this.onend?.();
      }
    }
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'SpeechRecognition');
    Object.defineProperty(globalThis, 'SpeechRecognition', { value: FakeRecognition, configurable: true });
    try {
      const edit = { ok: true, yaml: T1, issues: [] };
      const { root, seen, calls } = setup([
        { status: 200, body: { ok: true, yaml: T1, issues: [] } },
        { status: 200, body: edit },
        { status: 200, body: edit },
      ]);
      await say(root.root, 'create');
      edit.yaml = seen.context!.yaml.replace('cmd:fetch', 'cmd:updated');
      await act(async () => { root.root.findByType(ReactFlow).props.onNodeMouseEnter({}, { id: 'fetch', type: 'canvas' }); });
      await act(async () => { root.root.findByProps({ 'aria-label': 'Edit card by voice' }).props.onClick(); });
      await act(async () => { root.root.findByType(ReactFlow).props.onNodeMouseLeave(); });
      await act(async () => { recognizer!.hear('fetch 바꿔'); await Bun.sleep(30); });
      expect(calls[1]!.prompt).toContain('선택 범위 노드: fetch');
      expect(seen.context!.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:updated');
      expect(seen.context!.graph.nodes.find(node => node.id === 'send')!.recipe).toBe('cmd:send');
      await act(async () => { root.root.findByProps({ 'aria-label': 'Edit card by voice' }).props.onClick(); recognizer!.hear('되돌려'); await Bun.sleep(30); });
      expect(calls).toHaveLength(2);
      expect(seen.context!.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:fetch');
      expect(seen.context!.graph.nodes.find(node => node.id === 'send')!.recipe).toBe('cmd:send');
      await act(async () => { root.root.findByType(ReactFlow).props.onNodeClick({}, { id: 'fetch', type: 'canvas' }); });
      await say(root.root, 'fetch 바꿔');
      expect(calls).toHaveLength(3);
      expect(calls[2]!.prompt).toContain('선택 범위 노드: fetch');
      expect(seen.context!.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:updated');
      expect(seen.context!.graph.nodes.find(node => node.id === 'send')!.recipe).toBe('cmd:send');
      act(() => root.unmount());
    } finally {
      if (previous) Object.defineProperty(globalThis, 'SpeechRecognition', previous);
      else delete (globalThis as Record<string, unknown>).SpeechRecognition;
    }
  });

  test('a delayed scoped reply preserves an outside node dragged while waiting and undo preserves it too', async () => {
    let finish!: (value: unknown) => void;
    const delayed = new Promise<unknown>(resolve => { finish = resolve; });
    const { root, seen } = setup([
      { status: 200, body: { ok: true, yaml: T1, issues: [] } },
      { status: 200, body: delayed },
    ]);
    await say(root.root, 'create');
    await act(async () => { root.root.findByType(ReactFlow).props.onNodeClick({}, { id: 'fetch', type: 'canvas' }); });
    const yaml = seen.context!.yaml;
    const chat = root.root.findByProps({ 'data-testid': 'graph-wizard-chat' });
    await act(async () => { chat.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: 'edit fetch' } }); });
    await act(async () => { chat.findByType('form').props.onSubmit({ preventDefault() {} }); await Bun.sleep(5); });
    await act(async () => { root.root.findByType(ReactFlow).props.onNodesChange([{ type: 'position', id: 'send', position: { x: 713, y: 519 }, dragging: true }]); });
    expect(seen.context!.yaml).toBe(yaml);
    expect(seen.context!.graph.nodes.find(node => node.id === 'send')).toMatchObject({ x: 713, y: 519 });
    await act(async () => { finish({ ok: true, yaml: yaml.replace('cmd:fetch', 'cmd:updated'), issues: [] }); await Bun.sleep(30); });
    expect(seen.context!.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:updated');
    expect(seen.context!.graph.nodes.find(node => node.id === 'send')).toMatchObject({ x: 713, y: 519 });
    await act(async () => { buttons(root.root, '되돌리기')[1]!.props.onClick(); await Bun.sleep(20); });
    expect(seen.context!.graph.nodes.find(node => node.id === 'send')).toMatchObject({ x: 713, y: 519 });
    act(() => root.unmount());
  });

  test('a scoped reply that changes an outside step is refused with the count; in-scope and omitted steps apply and save', async () => {
    const steps = { fetch: { label: 'Fetch', step: 'web-search', arg: 'original' }, send: { label: 'Send', step: 'web-search', arg: 'outside' } };
    const outside = { ok: true, yaml: T1, issues: [], steps: { fetch: { ...steps.fetch, arg: 'updated' }, send: { ...steps.send, arg: 'modified' } } };
    const changed = { ok: true, yaml: T1, issues: [], steps: { fetch: { ...steps.fetch, arg: 'updated' }, send: steps.send } };
    const omitted = { ok: true, yaml: T1, issues: [] };
    const { root, saves, seen } = setup([
      { status: 200, body: { ok: true, yaml: T1, issues: [], steps } },
      { status: 200, body: outside },
      { status: 200, body: changed },
      { status: 200, body: omitted },
    ]);
    await say(root.root, 'initial');
    outside.yaml = seen.context!.yaml;
    changed.yaml = seen.context!.yaml;
    omitted.yaml = seen.context!.yaml;
    const canvas = root.root.findByType(GraphCanvasEditor);
    await act(async () => { canvas.findAll((item) => typeof item.props.onNodeClick === 'function')[0]!.props.onNodeClick({}, { id: 'fetch' }); });
    await say(root.root, 'scoped change touching send');
    expect(text(root.root.findByProps({ 'data-testid': 'graph-wizard-chat' }))).toContain('고른 카드 말고 «send»도 바꾸려 해서 적용하지 않았습니다');
    const save = () => root.root.findAllByType('button').find((button) => text(button) === '저장')!;
    await act(async () => { save().props.onClick(); await Bun.sleep(20); });
    expect(saves.at(-1)!.steps).toEqual(steps);
    await say(root.root, 'scoped change');
    await act(async () => { save().props.onClick(); await Bun.sleep(20); });
    expect(saves.at(-1)!.steps).toEqual({ fetch: { ...steps.fetch, arg: 'updated' }, send: steps.send });
    await say(root.root, 'scoped without steps');
    await act(async () => { save().props.onClick(); await Bun.sleep(20); });
    expect(saves.at(-1)!.steps).toEqual({ fetch: { ...steps.fetch, arg: 'updated' }, send: steps.send });
    act(() => root.unmount());
  });

  test('while a scoped remake waits for its restore, another request cannot start (one request, its reply wins)', async () => {
    const scopedReply = { ok: true, yaml: T1, issues: [] };
    const remadeReply = { ok: true, yaml: T1, issues: [] };
    const intruderReply = { ok: true, yaml: T1, issues: [] };
    const { root, seen, calls } = setup([
      { status: 200, body: { ok: true, yaml: T1, issues: [] } },
      { status: 200, body: scopedReply },
      { status: 200, body: remadeReply },
      { status: 200, body: intruderReply },
    ]);
    await say(root.root, 'create');
    scopedReply.yaml = seen.context!.yaml.replace('cmd:fetch', 'cmd:scoped');
    remadeReply.yaml = seen.context!.yaml.replace('cmd:fetch', 'cmd:remade');
    intruderReply.yaml = seen.context!.yaml.replace('cmd:send', 'cmd:intruder');
    await act(async () => { root.root.findByType(ReactFlow).props.onNodeClick({}, { id: 'fetch', type: 'canvas' }); });
    await say(root.root, 'edit fetch');
    const before = calls.length;
    const chat = root.root.findByProps({ 'data-testid': 'graph-wizard-chat' });
    await act(async () => {
      buttons(root.root, '다시 만들기').at(-1)!.props.onClick();
      chat.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: 'intrude' } });
      chat.findByType('form').props.onSubmit({ preventDefault() {} });
      await Bun.sleep(20);
    });
    for (let i = 0; i < 50 && seen.context!.graph.nodes.find(node => node.id === 'fetch')!.recipe !== 'cmd:remade'; i++) await act(async () => { await Bun.sleep(20); });
    expect(calls.length - before).toBe(1);
    expect(seen.context!.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:remade');
    expect(seen.context!.graph.nodes.find(node => node.id === 'send')!.recipe).toBe('cmd:send');
    act(() => root.unmount());
  });

  test('remaking an applied scoped turn restores first and applies again (no stale-canvas refusal)', async () => {
    const scopedReply = { ok: true, yaml: T1, issues: [] };
    const remadeReply = { ok: true, yaml: T1, issues: [] };
    const { root, seen } = setup([
      { status: 200, body: { ok: true, yaml: T1, issues: [] } },
      { status: 200, body: scopedReply },
      { status: 200, body: remadeReply },
    ]);
    await say(root.root, 'create');
    scopedReply.yaml = seen.context!.yaml.replace('cmd:fetch', 'cmd:scoped');
    remadeReply.yaml = seen.context!.yaml.replace('cmd:fetch', 'cmd:remade');
    await act(async () => { root.root.findByType(ReactFlow).props.onNodeClick({}, { id: 'fetch', type: 'canvas' }); });
    await say(root.root, 'edit fetch');
    expect(seen.context!.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:scoped');
    await act(async () => { buttons(root.root, '다시 만들기').at(-1)!.props.onClick(); await Bun.sleep(20); });
    for (let i = 0; i < 50 && seen.context!.graph.nodes.find(node => node.id === 'fetch')!.recipe !== 'cmd:remade'; i++) await act(async () => { await Bun.sleep(20); });
    const chatText = text(root.root.findByProps({ 'data-testid': 'graph-wizard-chat' }));
    expect(chatText).not.toContain('캔버스가 바뀌어');
    expect(chatText).not.toContain('적용하지 않았습니다');
    expect(seen.context!.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:remade');
    act(() => root.unmount());
  });

  test('a 422 draft still lands on the canvas', async () => {
    const { root, seen } = setup([
      { status: 422, body: { ok: false, yaml: T1, base: null, issues: ['끝 노드 없음'], attempts: 3, summary: '초안 — 검증 실패' } },
    ]);
    await say(root.root, 'PR 리뷰하고 문제 없으면 머지');
    expect(seen.context!.graph.nodes).toHaveLength(2);
    expect(text(root.root.findByProps({ 'data-testid': 'wizard-issues' }))).toContain('끝 노드 없음');
    act(() => root.unmount());
  });
});
