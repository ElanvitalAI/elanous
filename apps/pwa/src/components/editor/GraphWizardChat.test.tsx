import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { createNexusClient } from '@/nexus/client';
import { isQuiet } from '@/lib/quiet-surface';
import { applyCanvasRunSteps, fromYaml, toYaml, type CanvasGraph } from './graph-canvas-model';
import { GraphWizardChat, GraphWizardEntry, type CanvasSnapshot } from './GraphWizardChat';
import { askWizard, mergeWizardGraph, userMovedNodes, wizardPhase, wizardRequest, WIZARD_UNSUPPORTED, type WizardClient, type WizardDiff } from './graph-wizard';
import type { RunStep } from '../../../../../src/self-implement/run-step-projection';

const CREATE_YAML = `graph_id: news-digest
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

const EDIT_YAML = `graph_id: news-digest
entry_node: fetch
terminal_nodes: [send]
nodes:
  - node_id: fetch
    kind: agent
    recipe: cmd:fetch
  - node_id: summarize
    kind: agent
    recipe: cmd:summarize
  - node_id: send
    kind: agent
    recipe: cmd:send
edges:
  - from: fetch
    to: summarize
  - from: summarize
    to: send
`;

type Call = { url: string; body: Record<string, unknown> };
type Reply = { status: number; body: unknown } | 'hang';

function mockFetch(replies: Reply[]) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    const reply = replies.shift() ?? { status: 500, body: {} };
    if (reply === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const nexus = createNexusClient({ baseUrl: 'http://daemon', fetchImpl });
  const client: WizardClient = { graphWizard: (body, opts) => nexus.graphWizard!(body, opts) };
  return { calls, client };
}

/** A stand-in canvas: keeps the graph the chat pushed, like GraphEditor → GraphCanvasEditor does. */
function harness(replies: Reply[], initialPrompt?: string, packId?: string) {
  const { calls, client } = mockFetch(replies);
  const state: { graph: CanvasGraph | null; added: WizardDiff | null; restores: number } = { graph: null, added: null, restores: 0 };
  const current = (): CanvasSnapshot | null => state.graph ? { graph: state.graph, yaml: toYaml(state.graph) } : null;
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(<GraphWizardChat client={client} current={current}
      onApply={(graph, added) => { state.graph = graph; state.added = added; }}
      onRestore={(graph) => { state.graph = graph; state.restores += 1; }}
      {...(initialPrompt ? { initialPrompt } : {})} {...(packId ? { packId } : {})} />);
  });
  return { calls, state, root };
}

const text = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(text).join('');
const buttons = (root: ReactTestInstance, label: string) => root.findAllByType('button').filter((button) => text(button) === label);

async function say(root: ReactTestInstance, prompt: string) {
  await act(async () => { root.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: prompt } }); });
  await act(async () => { root.findByType('form').props.onSubmit({ preventDefault() {} }); await Bun.sleep(5); });
}

describe('GRAPH-WIZARD chat', () => {
  beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
  afterEach(() => { delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT; });

  test('selected knowledge pack is sent with the wizard request, not added to ordinary requests', async () => {
    const { calls, root } = harness([{ status: 200, body: { ok: true, yaml: CREATE_YAML, issues: [] } }], undefined, 'pack:fab-knowledge@1.0.0');
    await say(root.root, '식각 지침');
    expect(calls[0]!.body).toEqual({ prompt: '식각 지침', kind: 'harness', packId: 'pack:fab-knowledge@1.0.0' });
    act(() => root.unmount());
  });

  test('create → edit grows the same canvas (current YAML + history sent), then undo puts the previous canvas back', async () => {
    const { calls, state, root } = harness([
      { status: 200, body: { ok: true, id: 'news-digest', yaml: CREATE_YAML, base: 'daily-digest', issues: [], attempts: 1, summary: '노드 2개 추가 — fetch → send' } },
      { status: 200, body: { ok: true, id: 'news-digest', yaml: EDIT_YAML, base: 'daily-digest', issues: [], attempts: 2, summary: '노드 1개 추가 — summarize' } },
    ]);
    await say(root.root, '매일 아침 AI 뉴스 요약해서 텔레그램으로');
    expect(calls[0]!.url).toBe('http://daemon/v1/graphs/wizard');
    expect(calls[0]!.body).toEqual({ prompt: '매일 아침 AI 뉴스 요약해서 텔레그램으로', kind: 'harness' });
    expect(state.graph!.nodes.map((node) => node.id)).toEqual(['fetch', 'send']);
    expect(state.added).toEqual({ nodes: ['fetch', 'send'], edges: ['fetch->send:'] });
    expect(text(root.root.findAllByProps({ 'data-testid': 'wizard-status' })[0]!)).toContain('초안 · 기반 템플릿 daily-digest · 검증 통과(시도 1)');
    expect(text(root.root)).toContain('노드 2개 추가 — fetch → send');

    // The user moved «fetch» on the canvas; the next turn must keep it there.
    state.graph = { ...state.graph!, nodes: state.graph!.nodes.map((node) => node.id === 'fetch' ? { ...node, x: 999, y: 777 } : node) };
    const afterCreate = state.graph;
    await say(root.root, '요약 단계를 넣어줘');
    expect(calls[1]!.body.currentYaml).toBe(toYaml(afterCreate));
    expect(calls[1]!.body.history).toEqual([
      { role: 'user', text: '매일 아침 AI 뉴스 요약해서 텔레그램으로' },
      { role: 'assistant', text: '노드 2개 추가 — fetch → send' },
    ]);
    expect(state.graph!.nodes.map((node) => node.id)).toEqual(['fetch', 'summarize', 'send']);
    expect(state.graph!.nodes.find((node) => node.id === 'fetch')).toMatchObject({ x: 999, y: 777 });
    expect(state.added).toEqual({ nodes: ['summarize'], edges: ['fetch->summarize:', 'summarize->send:'] });

    const undos = buttons(root.root, '되돌리기');
    expect(undos).toHaveLength(2);
    await act(async () => { undos[1]!.props.onClick(); });
    expect(state.graph).toBe(afterCreate);
    expect(buttons(root.root, '되돌리기')).toHaveLength(1);
    expect(text(root.root)).toContain('되돌림');
    // Undo of the first turn empties the canvas again.
    await act(async () => { buttons(root.root, '되돌리기')[0]!.props.onClick(); });
    expect(state.graph).toBeNull();
    act(() => root.unmount());
  });

  test('one-word undo restores the last chat edit without asking the wizard', async () => {
    const { calls, state, root } = harness([
      { status: 200, body: { ok: true, yaml: CREATE_YAML, issues: [], summary: 'Created' } },
      { status: 200, body: { ok: true, yaml: EDIT_YAML, issues: [], summary: 'Edited' } },
    ]);
    await say(root.root, 'Create');
    await say(root.root, 'Edit');
    await say(root.root, 'undo');
    expect(calls).toHaveLength(2);
    expect(state.graph!.nodes.map(node => node.id)).toEqual(['fetch', 'send']);
    act(() => root.unmount());
  });

  test('undo with no applied turn stays local and reports there is nothing to undo', async () => {
    const { calls, state, root } = harness([]);
    await say(root.root, 'undo');
    await say(root.root, 'undo');
    expect(calls).toHaveLength(0);
    expect(state.restores).toBe(0);
    expect(text(root.root)).toContain('Nothing to undo.');
    act(() => root.unmount());
  });

  test('after undo, the undone turn leaves the history and the next turn edits the restored canvas', async () => {
    const { calls, state, root } = harness([
      { status: 200, body: { ok: true, yaml: CREATE_YAML, base: 'daily-digest', issues: [], attempts: 1, summary: 'T1' } },
      { status: 200, body: { ok: true, yaml: EDIT_YAML, base: 'daily-digest', issues: [], attempts: 1, summary: 'T2' } },
      { status: 200, body: { ok: true, yaml: EDIT_YAML, base: 'daily-digest', issues: [], attempts: 1, summary: 'T3' } },
    ]);
    await say(root.root, '첫 말');
    const afterFirst = state.graph;
    await say(root.root, '둘째 말');
    await act(async () => { buttons(root.root, '되돌리기')[1]!.props.onClick(); });
    expect(state.graph).toBe(afterFirst);
    await say(root.root, '셋째 말');
    expect(calls[2]!.body.currentYaml).toBe(toYaml(afterFirst!));
    expect(calls[2]!.body.history).toEqual([{ role: 'user', text: '첫 말' }, { role: 'assistant', text: 'T1' }]);
    act(() => root.unmount());
  });

  test('«다시 만들기» resends the same words against the canvas before that turn, without the undone turn in history', async () => {
    const { calls, root } = harness([
      { status: 200, body: { ok: true, yaml: CREATE_YAML, issues: [], attempts: 1, summary: 'T1' } },
      { status: 200, body: { ok: true, yaml: EDIT_YAML, issues: [], attempts: 1, summary: 'T2' } },
      { status: 200, body: { ok: true, yaml: EDIT_YAML, issues: [], attempts: 1, summary: 'T2b' } },
    ]);
    await say(root.root, '첫 말');
    await say(root.root, '둘째 말');
    await act(async () => { buttons(root.root, '다시 만들기')[1]!.props.onClick(); await Bun.sleep(5); });
    expect(calls[2]!.body.prompt).toBe('둘째 말');
    expect(calls[2]!.body.currentYaml).toBe(calls[1]!.body.currentYaml);
    expect(calls[2]!.body.history).toEqual([{ role: 'user', text: '첫 말' }, { role: 'assistant', text: 'T1' }]);
    act(() => root.unmount());
  });

  test('on a phone width the sheet folds to a one-line bar after a turn (the canvas is the point); the chat holds the screen quiet', async () => {
    const g = globalThis as Record<string, unknown>;
    const hadWindow = 'window' in g;
    if (!hadWindow) g.window = { matchMedia: () => ({ matches: true }), addEventListener: () => {}, removeEventListener: () => {} };
    try {
      const { root } = harness([{ status: 200, body: { ok: true, yaml: CREATE_YAML, issues: [], attempts: 1, summary: '노드 2개 추가' } }]);
      expect(isQuiet()).toBe(true);
      await say(root.root, '매일 아침 AI 뉴스 요약해서 텔레그램으로');
      expect(text(root.root.findByProps({ 'data-testid': 'wizard-collapsed-line' }))).toBe('노드 2개 추가');
      const toggle = root.root.findAllByType('button').find((button) => button.props['aria-expanded'] !== undefined)!;
      expect(toggle.props['aria-expanded']).toBe(false);
      act(() => root.unmount());
      expect(isQuiet()).toBe(false);
    } finally {
      if (!hadWindow) delete g.window;
    }
  });

  test('422: the draft still lands on the canvas, the issues are listed, «고쳐서 다시» prefills the fix', async () => {
    const { state, root } = harness([
      { status: 422, body: { ok: false, id: 'pr-merge', yaml: CREATE_YAML, base: 'pr-review', issues: ["끝 노드 'send' 에 들어오는 간선이 없다", { message: 'recipe 없음', nodeId: 'fetch' }], attempts: 3, summary: '노드 2개 — 검증 실패' } },
    ]);
    await say(root.root, 'PR 리뷰하고 문제 없으면 머지');
    expect(state.graph!.nodes).toHaveLength(2);
    const issues = root.root.findByProps({ 'data-testid': 'wizard-issues' });
    expect(text(issues)).toContain("끝 노드 'send' 에 들어오는 간선이 없다");
    expect(text(issues)).toContain('fetch: recipe 없음');
    expect(text(root.root.findByProps({ 'data-testid': 'wizard-status' }))).toContain('검증 실패 2건(시도 3)');
    await act(async () => { buttons(root.root, '고쳐서 다시')[0]!.props.onClick(); });
    expect(root.root.findByProps({ 'aria-label': '만들고 싶은 일' }).props.value).toBe('검증 오류를 고쳐줘');
    act(() => root.unmount());
  });

  test('an older daemon (404) says the server needs an update and leaves the canvas alone', async () => {
    const { state, root } = harness([{ status: 404, body: { error: 'not-found' } }]);
    await say(root.root, '조사해서 표로 정리하고 내가 승인하면 게시');
    expect(state.graph).toBeNull();
    expect(text(root.root)).toContain('이 Daemon 이 아직 그래프 마법사를 지원하지 않습니다');
    act(() => root.unmount());
  });

  test.each(['undo', 'back', 'no', '되돌려', '되돌리기'])('one-word %s reverts the last wizard edit without discarding a later manual edit', async (word) => {
    const changed = CREATE_YAML.replace('cmd:send', 'cmd:wait');
    const { calls, state, root } = harness([
      { status: 200, body: { ok: true, yaml: CREATE_YAML, issues: [] } },
      { status: 200, body: { ok: true, yaml: changed, issues: [] } },
    ]);
    await say(root.root, 'create');
    await say(root.root, 'change send');
    state.graph = { ...state.graph!, nodes: state.graph!.nodes.map(node => node.id === 'fetch' ? { ...node, recipe: 'manual' } : node) };
    await say(root.root, word);
    expect(calls).toHaveLength(2);
    expect(state.graph!.nodes.find(node => node.id === 'fetch')!.recipe).toBe('manual');
    expect(state.graph!.nodes.find(node => node.id === 'send')!.recipe).toBe('cmd:send');
    act(() => root.unmount());
  });

  test('undo of the turn that made the canvas leaves a canvas changed by hand alone and says so; untouched, it empties', async () => {
    for (const byHand of [true, false]) {
      const { state, root } = harness([{ status: 200, body: { ok: true, yaml: CREATE_YAML, issues: [] } }]);
      await say(root.root, 'create');
      if (byHand) state.graph = { ...state.graph!, nodes: state.graph!.nodes.map(node => node.id === 'fetch' ? { ...node, recipe: 'manual' } : node) };
      await say(root.root, 'undo');
      expect(state.graph?.nodes.find(node => node.id === 'fetch')?.recipe).toBe(byHand ? 'manual' : undefined);
      expect(text(root.root).includes('so I left it alone')).toBe(byHand);
      expect(text(root.root).includes('Undone.')).toBe(!byHand);
      act(() => root.unmount());
    }
  });

  test('an empty prompt never reaches the daemon', async () => {
    const { calls, root } = harness([]);
    await say(root.root, '   ');
    expect(calls).toHaveLength(0);
    expect(text(root.root)).toContain('무엇을 만들지 한 줄로 적어 주세요');
    act(() => root.unmount());
  });

  test('while generating it shows elapsed seconds and «취소» aborts the request', async () => {
    const { calls, state, root } = harness(['hang'], '매일 아침 AI 뉴스 요약해서 텔레그램으로');
    await act(async () => { await Bun.sleep(1_100); });
    expect(calls).toHaveLength(1);
    const pending = root.root.findByProps({ 'data-testid': 'wizard-pending' });
    expect(text(pending)).toMatch(/요청을 읽는 중…[1-9]초/);
    await act(async () => { buttons(root.root, '취소')[0]!.props.onClick(); await Bun.sleep(5); });
    expect(root.root.findAllByProps({ 'data-testid': 'wizard-pending' })).toHaveLength(0);
    expect(text(root.root)).toContain('취소했습니다');
    expect(state.graph).toBeNull();
    act(() => root.unmount());
  });

  test('the entry card starts with a chip or the typed line, and refuses an empty one', () => {
    const started: string[] = [];
    let root!: ReturnType<typeof create>;
    act(() => { root = create(<GraphWizardEntry onStart={(prompt) => started.push(prompt)} />); });
    act(() => { buttons(root.root, 'Review the PR and merge it when nothing is wrong')[0]!.props.onClick(); });
    act(() => { root.root.findByType('form').props.onSubmit({ preventDefault() {} }); });
    expect(started).toEqual(['Review the PR and merge it when nothing is wrong']);
    expect(text(root.root)).toContain('Write in one line what to make.');
    act(() => root.unmount());
  });
});

describe('GRAPH-WIZARD scoped step safety', () => {
  test('rejects deletion of a step outside the selected card', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const graph = fromYaml(CREATE_YAML);
    const steps = { fetch: { step: 'first' }, send: { step: 'second' } };
    const { client } = mockFetch([{ status: 200, body: { ok: true, yaml: CREATE_YAML.replace('cmd:fetch', 'cmd:changed'), issues: [], steps: { fetch: { step: 'changed' } } } }]);
    let applied = false;
    let root!: ReturnType<typeof create>;
    act(() => { root = create(<GraphWizardChat client={client} current={() => ({ graph, yaml: toYaml(graph), selectedNodeIds: ['fetch'], steps })}
      onApply={() => { applied = true; }} onRestore={() => {}} />); });
    await say(root.root, 'Change this card');
    expect(applied).toBe(false);
    expect(text(root.root)).toContain('«send»');
    act(() => root.unmount());
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  });
});

describe('GRAPH-WIZARD scoped remake serialization', () => {
  beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
  afterEach(() => { delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT; });

  test('a scoped remake whose restore is delayed holds the request slot: a typed-and-sent request is not started, and only the remake reply applies', async () => {
    // Deferred replies: each request waits until the test answers it (so they can come back in any order).
    const requests: Array<{ prompt: string; answer: (yaml: string) => void }> = [];
    const client: WizardClient = { graphWizard: (body) => new Promise(resolve => {
      requests.push({ prompt: String((body as { prompt?: unknown }).prompt ?? ''), answer: yaml => resolve({ ok: true, yaml, issues: [] } as never) });
    }) };
    // A canvas whose restore lands only when the test releases it (a slow render).
    const state: { graph: CanvasGraph; pendingRestore: CanvasGraph | null } = { graph: fromYaml(CREATE_YAML), pendingRestore: null };
    const current = (): CanvasSnapshot => ({ graph: state.graph, yaml: toYaml(state.graph), selectedNodeIds: ['fetch'] });
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(<GraphWizardChat client={client} current={current}
        onApply={(graph) => { state.graph = graph; }}
        onRestore={(graph) => { state.pendingRestore = graph; }} />);
    });
    const base = toYaml(state.graph);
    // 1 · a scoped turn is applied
    await say(root.root, 'edit fetch');
    expect(requests).toHaveLength(1);
    await act(async () => { requests[0]!.answer(base.replace('cmd:fetch', 'cmd:scoped')); await Bun.sleep(10); });
    expect(state.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:scoped');
    // 2 · «다시 만들기»: the restore is now pending (not on the canvas yet)
    await act(async () => { buttons(root.root, '다시 만들기').at(-1)!.props.onClick(); await Bun.sleep(30); });
    expect(state.pendingRestore).not.toBeNull();
    expect(requests).toHaveLength(1);
    // 3 · the person types (rendered) and then sends another request while the remake waits
    const chat = () => root.root.findByProps({ 'data-testid': 'graph-wizard-chat' });
    await act(async () => { chat().findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: 'intrude' } }); });
    expect(chat().findByProps({ 'aria-label': '만들고 싶은 일' }).props.value).toBe('intrude');
    await act(async () => { chat().findByType('form').props.onSubmit({ preventDefault() {} }); await Bun.sleep(30); });
    expect(requests).toHaveLength(1); // not started: the slot belongs to the remake
    expect(chat().findAllByProps({ 'data-testid': 'wizard-pending' })).toHaveLength(1); // pending shows from the wait's start
    expect(chat().findAllByType('button').filter(button => text(button) === '만들기').every(button => button.props.disabled)).toBe(true);
    // 4 · the restore reaches the canvas → the remake's request starts (only it)
    await act(async () => { state.graph = state.pendingRestore!; state.pendingRestore = null; await Bun.sleep(60); });
    expect(requests).toHaveLength(2);
    expect(requests[1]!.prompt).toContain('edit fetch');
    expect(requests.some(request => request.prompt.includes('intrude'))).toBe(false);
    // 5 · its reply applies; nothing else ever does
    await act(async () => { requests[1]!.answer(base.replace('cmd:fetch', 'cmd:remade')); await Bun.sleep(20); });
    expect(state.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:remade');
    expect(requests).toHaveLength(2);
    act(() => root.unmount());
  });
  test('the request slot is taken synchronously: two submits from the same (stale) render start one request; a remake from that render starts none, and the late reply is the only one applied', async () => {
    const requests: Array<{ prompt: string; answer: (yaml: string) => void }> = [];
    const client: WizardClient = { graphWizard: (body) => new Promise(resolve => {
      requests.push({ prompt: String((body as { prompt?: unknown }).prompt ?? ''), answer: yaml => resolve({ ok: true, yaml, issues: [] } as never) });
    }) };
    const state: { graph: CanvasGraph } = { graph: fromYaml(CREATE_YAML) };
    const current = (): CanvasSnapshot => ({ graph: state.graph, yaml: toYaml(state.graph), selectedNodeIds: ['fetch'] });
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(<GraphWizardChat client={client} current={current}
        onApply={(graph) => { state.graph = graph; }} onRestore={(graph) => { if (graph) state.graph = graph; }} />);
    });
    const base = toYaml(state.graph);
    // A first scoped turn is applied, so a «다시 만들기» button exists.
    await say(root.root, 'edit fetch');
    await act(async () => { requests[0]!.answer(base.replace('cmd:fetch', 'cmd:first')); await Bun.sleep(10); });
    const chat = () => root.root.findByProps({ 'data-testid': 'graph-wizard-chat' });
    await act(async () => { chat().findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: 'second' } }); });
    // Handlers captured from ONE render — `pending` in their closures is still null.
    const submit = chat().findByType('form').props.onSubmit as (event: { preventDefault(): void }) => void;
    const remakeClick = buttons(root.root, '다시 만들기').at(-1)!.props.onClick as () => void;
    await act(async () => { submit({ preventDefault() {} }); submit({ preventDefault() {} }); remakeClick(); await Bun.sleep(30); });
    expect(requests).toHaveLength(2); // the first turn's + exactly one more
    expect(requests[1]!.prompt).toContain('second');
    await act(async () => { requests[1]!.answer(base.replace('cmd:fetch', 'cmd:second')); await Bun.sleep(20); });
    expect(state.graph.nodes.find(node => node.id === 'fetch')!.recipe).toBe('cmd:second');
    expect(requests).toHaveLength(2);
    act(() => root.unmount());
  });
  test('«취소» during a scoped remake\'s restore wait starts no request and frees the slot', async () => {
    const requests: string[] = [];
    const client: WizardClient = { graphWizard: (body) => new Promise(resolve => {
      requests.push(String((body as { prompt?: unknown }).prompt ?? ''));
      const yaml = toYaml(fromYaml(CREATE_YAML)).replace('cmd:fetch', `cmd:r${requests.length}`);
      resolve({ ok: true, yaml, issues: [] } as never);
    }) };
    const state: { graph: CanvasGraph } = { graph: fromYaml(CREATE_YAML) };
    const current = (): CanvasSnapshot => ({ graph: state.graph, yaml: toYaml(state.graph), selectedNodeIds: ['fetch'] });
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(<GraphWizardChat client={client} current={current}
        onApply={(graph) => { state.graph = graph; }} onRestore={() => { /* the restore never lands */ }} />);
    });
    await say(root.root, 'edit fetch');
    await act(async () => { await Bun.sleep(10); });
    expect(requests).toHaveLength(1);
    await act(async () => { buttons(root.root, '다시 만들기').at(-1)!.props.onClick(); await Bun.sleep(20); });
    const chat = () => root.root.findByProps({ 'data-testid': 'graph-wizard-chat' });
    const pending = chat().findByProps({ 'data-testid': 'wizard-pending' });
    await act(async () => { pending.findAllByType('button').find(button => text(button) === '취소')!.props.onClick(); await Bun.sleep(80); });
    expect(requests).toHaveLength(1);
    expect(chat().findAllByProps({ 'data-testid': 'wizard-pending' })).toHaveLength(0);
    await say(root.root, 'next');
    await act(async () => { await Bun.sleep(10); });
    expect(requests).toHaveLength(2); // the slot is free again
    act(() => root.unmount());
  });
});

describe('GRAPH-WIZARD helpers', () => {
  test('history is capped at the last ten turns and currentYaml is omitted for an empty canvas', () => {
    const turns = Array.from({ length: 14 }, (_, index) => ({ role: index % 2 ? 'assistant' as const : 'user' as const, text: `t${index}` }));
    const body = wizardRequest('  더  ', null, turns);
    expect(body.prompt).toBe('더');
    expect(body.currentYaml).toBeUndefined();
    expect(body.history).toHaveLength(10);
    expect(body.history![0]!.text).toBe('t4');
  });

  test('400 «prompt required» reads as empty; any other 400 shows the server reason', async () => {
    const empty = mockFetch([{ status: 400, body: { error: 'bad_request', reason: 'prompt required' } }]);
    expect(await askWizard(empty.client, { prompt: 'x' })).toEqual({ kind: 'empty' });
    const other = mockFetch([{ status: 400, body: { error: 'bad_request', reason: 'currentYaml must be a string' } }]);
    expect(await askWizard(other.client, { prompt: 'x' })).toEqual({ kind: 'error', message: '요청을 받지 않았습니다 — currentYaml must be a string' });
  });

  test('405 is an older daemon too; an unparsable draft is reported, not thrown', async () => {
    const old = mockFetch([{ status: 405, body: null }]);
    expect(await askWizard(old.client, { prompt: 'x' })).toEqual({ kind: 'unsupported' });
    const bad = mockFetch([{ status: 422, body: { ok: false, yaml: '- just\n- a list', issues: ['bad'] } }]);
    const outcome = await askWizard(bad.client, { prompt: 'x' });
    expect(outcome.kind).toBe('draft');
    if (outcome.kind === 'draft') { expect(outcome.graph).toBeNull(); expect(outcome.parseError).toBeTruthy(); }
    expect(WIZARD_UNSUPPORTED).toContain('서버 업데이트 후');
  });

  test('auto layout until the user moves a node; phase text follows elapsed time', () => {
    const laid = fromYaml(CREATE_YAML);
    expect(userMovedNodes(null, null)).toBe(false);
    expect(userMovedNodes(laid, laid)).toBe(false);
    expect(userMovedNodes(laid, { ...laid, nodes: laid.nodes.map((node, i) => i === 0 ? { ...node, x: node.x + 1 } : node) })).toBe(true);
    expect(userMovedNodes(null, laid)).toBe(true);
    const fresh = mergeWizardGraph({ ...laid, nodes: laid.nodes.map((node) => ({ ...node, x: 999 })) }, fromYaml(EDIT_YAML), { keepPositions: false });
    expect(fresh.graph.nodes.find((node) => node.id === 'fetch')!.x).not.toBe(999);
    expect([wizardPhase(0), wizardPhase(5), wizardPhase(15), wizardPhase(40)]).toEqual(['요청을 읽는 중…', '노드 구성 중…', '간선 잇는 중…', '검증하고 고치는 중…']);
  });

  test('merge keeps positions of ids that survive and reports only what is new', () => {
    const before = fromYaml(CREATE_YAML);
    const moved = { ...before, nodes: before.nodes.map((node) => ({ ...node, x: node.x + 5 })) };
    const merged = mergeWizardGraph(moved, fromYaml(EDIT_YAML));
    expect(merged.graph.nodes.find((node) => node.id === 'send')!.x).toBe(moved.nodes.find((node) => node.id === 'send')!.x);
    expect(merged.added.nodes).toEqual(['summarize']);
  });

  test('re-entering a node after exit clears its previous outcome and exitedAt', () => {
    const graph = fromYaml(CREATE_YAML);
    const steps: RunStep[] = [
      { seq: 1, ts: '2026-10-09T00:01:00.000Z', type: 'node-enter', node: 'fetch', visit: 1 },
      { seq: 2, ts: '2026-10-09T00:02:00.000Z', type: 'node-exit', node: 'fetch', outcome: 'ok' },
      { seq: 3, ts: '2026-10-09T00:03:00.000Z', type: 'node-enter', node: 'fetch', visit: 2 },
    ];
    const result = applyCanvasRunSteps(graph, steps);
    expect(result.nodes.fetch).toEqual({
      visit: 2, enteredAt: '2026-10-09T00:03:00.000Z', outcome: undefined,
      exitedAt: undefined, skipped: undefined,
    });
    expect(result.graph.nodes.map(({ id, x, y }) => ({ id, x, y }))).toEqual(graph.nodes.map(({ id, x, y }) => ({ id, x, y })));
  });
});
