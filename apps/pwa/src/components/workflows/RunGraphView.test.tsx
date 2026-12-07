import { afterAll, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { QueryClient } from '@tanstack/react-query';
import { act, create } from 'react-test-renderer';
import { ReactFlow } from '@xyflow/react';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import { type NexusClient, type RunGraphDetail } from '@/nexus/client';
import { RunGraphView } from './RunGraphView';
import { WorkflowGraph } from './WorkflowGraph';

// The test renderer has no DOM; the canvas only needs keyboard listener registration.
const globals = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousWindow = globals.window;
const previousActEnvironment = globals.IS_REACT_ACT_ENVIRONMENT;
globals.window = { addEventListener: () => undefined, removeEventListener: () => undefined };
globals.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => {
  if (previousWindow === undefined) delete globals.window;
  else globals.window = previousWindow;
  if (previousActEnvironment === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT;
  else globals.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

const detail: RunGraphDetail = {
  id: 'research-loop', source: 'core', editable: false,
  entry_node: 'investigate', terminal_nodes: ['merge'],
  nodes: [
    { node_id: 'investigate', kind: 'agent', recipe: 'headless-goal-loop', max_visits: 7 },
    { node_id: 'judge', kind: 'judge', recipe: 'pr-reviewer', max_visits: 4 },
    { node_id: 'merge', kind: 'git', recipe: 'seams-gh-merge-squash', max_visits: 2 },
  ],
  edges: [
    { from: 'investigate', on: 'changed-files', map: { 'documents-only': 'judge' } },
    { from: 'judge', to: 'merge' },
  ],
};

function fixture() {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client = {
    baseUrl: 'http://localhost',
    workflowsEventsUrl: () => null,
    getWorkflows: async () => ({ workflows: [] }),
    getWorkflowRuns: async () => ({ runs: [] }),
    getPendingApprovals: async () => ({ pending: [] }),
    getRunGraphs: async () => ({ graphs: [{ id: 'research-loop', source: 'core' as const, editable: false, nodeCount: 3 }] }),
    getRunGraph: async () => detail,
    getRunGraphFlat: async () => detail,
    getRunGraphYaml: async () => ({ id: 'research-loop', source: 'core' as const, editable: false, yaml: '' }),
    getGraphKinds: async () => ({ kinds: [] }),
    validateGraph: async () => ({ ok: true, errors: [], ignoredKeys: [] }),
    putRunGraphYaml: async () => { throw new Error('core is read-only'); },
    cloneRunGraph: async (id: string, newId: string) => ({ id: newId, source: 'mine' as const, editable: true as const, clonedFrom: id }),
  } as unknown as NexusClient;
  return { queries, client };
}

async function waitUntil(ready: () => boolean) {
  for (let attempt = 0; attempt < 50; attempt++) {
    let isReady = false;
    await act(async () => {
      isReady = ready();
      if (!isReady) await new Promise((resolve) => setTimeout(resolve, 0));
    });
    if (isReady) return;
  }
  throw new Error('RunGraphView query/render did not reach the requested state');
}

function hasEnabledButton(renderer: ReturnType<typeof create>, label: string): boolean {
  return renderer.root.findAllByType('button').some((button) => button.children.includes(label) && !button.props.disabled);
}

test('RunGraphView renders a core list and non-interactive outcome-labelled canvas without write controls', async () => {
  const { queries, client } = fixture();
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<NexusProvider client={client} queryClient={queries}><RunGraphView /></NexusProvider>);
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(queries.getQueryData(['run-graphs'])).toMatchObject({ graphs: [{ id: 'research-loop' }] });
  expect(queries.getQueryData(['run-graph', 'research-loop'])).toMatchObject({ id: 'research-loop' });
  const canvas = renderer.root.findByType(ReactFlow);
  expect(canvas.props.nodes.find((node: { id: string }) => node.id === 'investigate').data.entry).toBe(true);
  expect(canvas.props.edges).toContainEqual(expect.objectContaining({ source: 'investigate', target: 'judge', label: 'documents-only' }));
  expect(canvas.props.nodesDraggable).toBe(false);
  expect(canvas.props.nodesConnectable).toBe(false);
  expect(canvas.props.edgesReconnectable).toBe(false);
  const text = JSON.stringify(renderer.toJSON());
  expect(text).toContain('research-loop');
  expect(renderer.root.findAllByType('button').find((button) => button.props['aria-current'] === 'true')).toBeDefined();
  expect(text).toContain('읽기 전용');
  expect(text).toContain('Edit a copy');
  expect(text).not.toContain('저장');
  expect(text).not.toContain('Save');
  expect(text).not.toContain('Delete');
  await act(async () => renderer.unmount());
  queries.clear();
});

test('HARNESS-FULL-GRAPH-UNITS-PWA-FALLBACK: mock-nexus getRunGraphFlat path renders fallback-only edges apart from regular to/map', async () => {
  const { queries, client } = fixture();
  const flat: RunGraphDetail = {
    ...detail,
    nodes: [...detail.nodes, { node_id: 'main-sync', kind: 'git', recipe: 'main-sync', max_visits: 1 }],
    edges: [
      {
        from: 'investigate', on: 'changed-files', map: { 'documents-only': 'judge' },
        fallback: [{ node: 'main-sync', requires: ['mergeMain'] }],
      },
      { from: 'judge', to: 'merge' },
    ],
  };
  const flatClient = { ...client, getRunGraphFlat: async () => flat } as unknown as NexusClient;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<NexusProvider client={flatClient} queryClient={queries}><RunGraphView /></NexusProvider>); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  const canvas = renderer.root.findByType(ReactFlow);
  expect(canvas.props.nodesDraggable).toBe(false);
  expect(canvas.props.nodesConnectable).toBe(false);
  expect(canvas.props.edgeTypes.tidy).toBeDefined();
  const fallback = canvas.props.edges.find((edge: { source: string; target: string }) => edge.source === 'investigate' && edge.target === 'main-sync');
  const regular = canvas.props.edges.find((edge: { source: string; target: string }) => edge.source === 'investigate' && edge.target === 'judge');
  expect(fallback).toMatchObject({ label: 'fallback · mergeMain', type: 'tidy' });
  expect(fallback.data.route.family).toBe('fallback');
  expect(fallback.data.route.requires).toEqual(['mergeMain']);
  expect(regular).toMatchObject({ label: 'documents-only', type: 'tidy' });
  expect(regular.data.route.family).not.toBe('fallback');
  expect(canvas.props.nodes.some((node: { id: string }) => node.id === 'main-sync')).toBe(true);
  await act(async () => renderer.unmount());
  queries.clear();
});

test('RunGraphView uses the server-flattened read-only graph for core unit calls', async () => {
  const { queries, client } = fixture();
  const flat: RunGraphDetail = {
    ...detail,
    graph_hash: 'flat-hash',
    nodes: [...detail.nodes, { node_id: 'verify__check', kind: 'gate', recipe: 'check', max_visits: 1 }],
    edges: [...detail.edges, { from: 'judge', to: 'verify__check' }],
  };
  const flatClient = { ...client, getRunGraphFlat: async () => flat } as unknown as NexusClient;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<NexusProvider client={flatClient} queryClient={queries}><RunGraphView /></NexusProvider>); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  const canvas = renderer.root.findByType(ReactFlow);
  expect(canvas.props.nodes.some((node: { id: string }) => node.id === 'verify__check')).toBe(true);
  await act(async () => renderer.unmount());
  queries.clear();
});

test('RunGraphView does not fall back to raw graph when static flattening fails', async () => {
  const { queries, client } = fixture();
  const failingClient = { ...client, getRunGraphFlat: async () => { throw new Error('flat unavailable'); } } as unknown as NexusClient;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<NexusProvider client={failingClient} queryClient={queries}><RunGraphView /></NexusProvider>); });
  await waitUntil(() => JSON.stringify(renderer.toJSON()).includes('정적 그래프를 불러오지 못했습니다.'));
  expect(renderer.root.findAllByType(ReactFlow)).toHaveLength(0);
  expect(JSON.stringify(renderer.toJSON())).toContain('정적 그래프를 불러오지 못했습니다.');
  await act(async () => renderer.unmount());
  queries.clear();
});

test('RunGraphView does not show raw graph when the static graph endpoint is unavailable', async () => {
  const { queries, client } = fixture();
  const noFlatClient = { ...client, getRunGraphFlat: undefined } as unknown as NexusClient;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<NexusProvider client={noFlatClient} queryClient={queries}><RunGraphView /></NexusProvider>); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(renderer.root.findAllByType(ReactFlow)).toHaveLength(0);
  expect(JSON.stringify(renderer.toJSON())).toContain('정적 그래프 화면을 사용할 수 없습니다.');
  await act(async () => renderer.unmount());
  queries.clear();
});

test('workflow canvas palette inserts a registered plugin kind using the existing workflow graph', async () => {
  let yaml = '';
  const { queries, client } = fixture();
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<NexusProvider client={client} queryClient={queries}>
      <WorkflowGraph yaml={'name: sample\nnodes: []\n'} definition={{ name: 'sample', nodes: [] }} editable
        palette={[{ graph: 'workflow', kind: 'demo:step', plugin: 'demo', core: false, description: 'step' }]}
        onChangeYaml={(text) => { yaml = text; }} />
    </NexusProvider>);
  });
  const add = renderer.root.findAllByType('button').find((button) => button.children.includes('+ demo:step'));
  expect(add).toBeDefined();
  add!.props.onClick();
  expect(yaml).toContain('kind: demo:step');
  expect(yaml).toContain('inputs: {}');
  await act(async () => renderer.unmount());
  queries.clear();
});

test('a mine graph validates before saving and warns about ignored keys without losing its draft', async () => {
  const { queries, client } = fixture();
  let writes = 0;
  let validations = 0;
  const mine = {
    ...client,
    getRunGraphs: async () => ({ graphs: [{ id: 'research-loop-mine', source: 'mine', editable: true, nodeCount: 3 }] }),
    getRunGraph: async () => ({ ...detail, id: 'research-loop-mine', source: 'mine', editable: true }),
    getRunGraphYaml: async () => ({ id: 'research-loop-mine', source: 'mine', editable: true, yaml: 'graph_id: research-loop-mine\nversion: 5\n' }),
    validateGraph: async (graph: string, yaml: string) => {
      validations++;
      expect(graph).toBe('harness');
      expect(yaml).toBe('graph_id: research-loop-mine\nversion: 5\n');
      return { ok: false, errors: [{ message: 'nodes 가 비었다' }], ignoredKeys: ['nodes[0].extra'] };
    },
    putRunGraphYaml: async () => { writes++; throw new Error('validation must block PUT'); },
  } as unknown as NexusClient;
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<NexusProvider client={mine} queryClient={queries}><RunGraphView /></NexusProvider>);
  });
  await waitUntil(() => hasEnabledButton(renderer, '저장'));
  const text = JSON.stringify(renderer.toJSON());
  expect(text).toContain('내 그래프');
  expect(text).toContain('agent');
  expect(text).toContain('subgraph');
  const save = renderer.root.findAllByType('button').find((button) => button.children.includes('저장'));
  expect(save).toBeDefined();
  await act(async () => save!.props.onClick());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(validations).toBe(1);
  expect(JSON.stringify(renderer.toJSON())).toContain('nodes 가 비었다');
  expect(JSON.stringify(renderer.toJSON())).toContain('nodes[0].extra');
  expect(validations).toBe(1);
  expect(writes).toBe(0);
  expect(queries.getQueryData(['run-graph-yaml', 'research-loop-mine'])).toMatchObject({ yaml: 'graph_id: research-loop-mine\nversion: 5\n' });
  await act(async () => renderer.unmount());
  queries.clear();
});

test('mine graph edits consume YAML history through undo, redo and a new branch', async () => {
  const { queries, client } = fixture();
  const original = 'graph_id: mine\nnodes: []\n';
  let savedYaml = '';
  const mine = {
    ...client,
    getRunGraphs: async () => ({ graphs: [{ id: 'mine', source: 'mine', editable: true, nodeCount: 0 }] }),
    getRunGraph: async () => ({ ...detail, id: 'mine', source: 'mine', editable: true }),
    getRunGraphYaml: async () => ({ id: 'mine', source: 'mine', editable: true, yaml: original }),
    putRunGraphYaml: async (_id: string, yaml: string) => {
      savedYaml = yaml;
      return { id: 'mine', source: 'mine', editable: true, saved: true };
    },
  } as unknown as NexusClient;
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<NexusProvider client={mine} queryClient={queries}><RunGraphView /></NexusProvider>);
  });
  await waitUntil(() => hasEnabledButton(renderer, '저장'));
  const button = (label: string) => renderer.root.findAllByType('button').find((item) => item.children.includes(label))!;
  expect(button('되돌리기').props.disabled).toBe(true);
  expect(button('다시 실행').props.disabled).toBe(true);
  await act(async () => button('노드 추가').props.onClick());
  expect(button('되돌리기').props.disabled).toBe(false);
  await act(async () => button('되돌리기').props.onClick());
  expect(button('다시 실행').props.disabled).toBe(false);
  await act(async () => button('다시 실행').props.onClick());
  expect(button('다시 실행').props.disabled).toBe(true);
  await act(async () => button('되돌리기').props.onClick());
  const nodeId = renderer.root.findAllByType('input').find((item) => item.props['aria-label'] === '노드 id')!;
  await act(async () => nodeId.props.onChange({ target: { value: 'branch' } }));
  await act(async () => button('노드 추가').props.onClick());
  expect(button('다시 실행').props.disabled).toBe(true);
  await act(async () => button('저장').props.onClick());
  expect(savedYaml).toContain('node_id: branch');
  expect(savedYaml).not.toContain('node_id: note');
  await act(async () => renderer.unmount());
  queries.clear();
});

test('node failure picker persists the chosen outcome fail route in graph YAML', async () => {
  const { queries, client } = fixture();
  const original = `graph_id: mine\nversion: 1\nentry_node: investigate\nterminal_nodes: [merge]\nnodes:\n  - { node_id: investigate, kind: agent, recipe: none, max_visits: 1 }\n  - { node_id: judge, kind: judge, recipe: none, max_visits: 1 }\n  - { node_id: merge, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: investigate, to: merge }\n`;
  let savedYaml = '';
  const mine = {
    ...client,
    getRunGraphs: async () => ({ graphs: [{ id: 'mine', source: 'mine', editable: true, nodeCount: 3 }] }),
    getRunGraph: async () => ({ ...detail, id: 'mine', source: 'mine', editable: true }),
    getRunGraphYaml: async () => ({ id: 'mine', source: 'mine', editable: true, yaml: original }),
    putRunGraphYaml: async (_id: string, text: string) => { savedYaml = text; return { id: 'mine', source: 'mine', editable: true, saved: true }; },
  } as unknown as NexusClient;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<NexusProvider client={mine} queryClient={queries}><RunGraphView /></NexusProvider>); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  const canvas = renderer.root.findByType(ReactFlow);
  await act(async () => canvas.props.onNodeClick({}, { id: 'investigate' }));
  const picker = renderer.root.findAllByProps({ 'aria-label': '실패 시 다음 노드' })[0]!;
  expect(picker.props.value).toBe('');
  await act(async () => picker.props.onChange({ target: { value: 'judge' } }));
  expect(renderer.root.findAllByProps({ 'aria-label': '실패 시 다음 노드' })[0]!.props.value).toBe('judge');
  const save = renderer.root.findAllByType('button').find((button) => button.children.includes('저장'))!;
  await act(async () => save.props.onClick());
  expect(parse(savedYaml).edges).toEqual([{ from: 'investigate', on: 'outcome', map: { ok: 'merge', fail: 'judge' } }]);
  await act(async () => renderer.unmount());
  queries.clear();
});

test('DEMO-GRAPH-LIVE-SHOWCASE: RunGraphView 쇼케이스 진입/복귀는 현행 LiveRunGraph·런 원장 계약을 재사용한다', async () => {
  const { queries, client } = fixture();
  const mine = {
    ...client,
    getRunGraphs: async () => ({ graphs: [{ id: 'mine', source: 'mine' as const, editable: true, nodeCount: 0 }] }),
    getRunGraph: async () => ({ ...detail, id: 'mine', source: 'mine' as const, editable: true }),
    getRunGraphYaml: async () => ({ id: 'mine', source: 'mine' as const, editable: true, yaml: 'graph_id: mine\nnodes: []\n' }),
    putRunGraphYaml: async (_id: string, _yaml: string) => ({ id: 'mine', source: 'mine', editable: true, saved: true }),
    getHarnessRunsSince: async () => ({
      entries: [{ runId: '49669d4d-75d9-44bd-9679-2e080c78fb0e', status: 'running', lastActivityTimestamp: '2026-10-29T09:26:42.631Z', objective: '스튜어드' }],
      finished: [],
    }),
  } as unknown as NexusClient;
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<NexusProvider client={mine} queryClient={queries}><RunGraphView /></NexusProvider>);
  });
  await waitUntil(() => hasEnabledButton(renderer, '저장'));
  const button = (label: string) => renderer.root.findAllByType('button').find((item) => item.children.includes(label))!;
  const addNodeReady = () => renderer.root.findAllByType('button').some((item) => item.children.includes('노드 추가') && !item.props.disabled);
  await waitUntil(() => hasEnabledButton(renderer, '저장') && addNodeReady());
  // 편집 초안을 만들어 둔다 — 되돌리기 스택에 한 단계.
  await act(async () => button('노드 추가').props.onClick());
  await waitUntil(() => button('되돌리기').props.disabled === false);
  // 명시적 쇼케이스 진입.
  await act(async () => button('쇼케이스').props.onClick());
  await waitUntil(() => JSON.stringify(renderer.toJSON()).includes('49669d4d-75d9-44bd-9679-2e080c78fb0e'));
  const showcaseText = JSON.stringify(renderer.toJSON());
  expect(showcaseText).toContain('편집으로 복귀');
  expect(showcaseText).toContain('49669d4d-75d9-44bd-9679-2e080c78fb0e');
  expect(showcaseText).toContain('스튜어드');
  // 쇼케이스 중에는 편집 컨트롤이 물러나 있다.
  expect(renderer.root.findAllByType('button').find((item) => item.children.includes('노드 추가'))).toBeUndefined();
  // 편집으로 복귀 — YAML 초안·undo 스택 그대로.
  await act(async () => button('편집으로 복귀').props.onClick());
  expect(button('되돌리기').props.disabled).toBe(false);
  await act(async () => button('되돌리기').props.onClick());
  expect(button('되돌리기').props.disabled).toBe(true);
  expect(button('다시 실행').props.disabled).toBe(false);
  await act(async () => renderer.unmount());
  queries.clear();
});

test('valid mine graph saves after validation and keeps ignored-key warning visible', async () => {
  const { queries, client } = fixture();
  const calls: string[] = [];
  const mine = {
    ...client,
    getRunGraphs: async () => ({ graphs: [{ id: 'mine', source: 'mine', editable: true, nodeCount: 3 }] }),
    getRunGraph: async () => ({ ...detail, id: 'mine', source: 'mine', editable: true }),
    getRunGraphYaml: async () => ({ id: 'mine', source: 'mine', editable: true, yaml: 'graph_id: mine\n' }),
    validateGraph: async (graph: string, yaml: string) => {
      calls.push(`validate:${graph}:${yaml}`);
      return { ok: true, errors: [], ignoredKeys: ['unused'] };
    },
    putRunGraphYaml: async (id: string, yaml: string) => {
      calls.push(`put:${id}:${yaml}`);
      return { id, source: 'mine', editable: true, saved: true };
    },
  } as unknown as NexusClient;
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<NexusProvider client={mine} queryClient={queries}><RunGraphView /></NexusProvider>);
  });
  await waitUntil(() => hasEnabledButton(renderer, '저장'));
  const save = renderer.root.findAllByType('button').find((button) => button.children.includes('저장'));
  await act(async () => save!.props.onClick());
  expect(calls).toEqual(['validate:harness:graph_id: mine\n', 'put:mine:graph_id: mine\n']);
  expect(renderer.root.findAllByProps({ role: 'status' }).some((item) => item.children.join('') === '무시되는 키: unused')).toBe(true);
  await act(async () => renderer.unmount());
  queries.clear();
});

test('desktop graph library previews the selected template YAML before cloning it', async () => {
  const { queries, client } = fixture();
  const templateYaml = 'graph_id: research-loop\n# original template\n';
  const effects: string[] = [];
  client.getRunGraphYaml = async (id) => {
    effects.push(`preview:${id}`);
    return { id, source: 'core', editable: false, yaml: templateYaml };
  };
  client.cloneRunGraph = async (id, newId) => {
    effects.push(`clone:${id}`);
    return { id: newId, source: 'mine', editable: true, clonedFrom: id };
  };
  let renderer!: ReturnType<typeof create>;
  try {
    await act(async () => {
      renderer = create(<NexusProvider client={client} queryClient={queries}><RunGraphView /></NexusProvider>);
    });
    await waitUntil(() => renderer.root.findAllByProps({ 'aria-label': 'Preview template YAML' }).length > 0);
    expect(effects).toEqual([]);
    const preview = renderer.root.findByProps({ 'aria-label': 'Preview template YAML' });
    await act(async () => { preview.props.onClick(); });
    await waitUntil(() => renderer.root.findAllByType('pre').some((node) => node.children.includes(templateYaml)));
    expect(effects).toEqual(['preview:research-loop']);
    const clone = renderer.root.findAllByType('button').find((button) => button.children.includes('Edit a copy'))!;
    await act(async () => { clone.props.onClick(); });
    expect(effects).toEqual(['preview:research-loop', 'clone:research-loop']);
  } finally {
    await act(async () => renderer?.unmount());
    queries.clear();
  }
});
