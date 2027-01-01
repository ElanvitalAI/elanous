// QUALITY-BOARD-IN-WEAVE: the editor reads the real run feed and opens a red canvas step's recorded failure.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { createRequire } from 'node:module';
import { graphRunFeedLedger, graphRunFeedList } from '../../../nexus/api/graph-run-feed.js';

const pwa = join(import.meta.dir, '../../../../apps/pwa');
const requirePwa = createRequire(join(pwa, 'package.json'));
const qualityScenario: SimWorldScenario = {
  id: 'QUALITY-BOARD-IN-WEAVE', title: 'Quality results, trends and canvas step errors',
  async run(ctx) {
    const { fakePlayDoor, FAKE_GRAPH_ID } = await import('../../../../apps/pwa/src/components/editor/weave-play-fake');
    const { mountEditor, FAKE_GRAPH_YAML, FAKE_GRAPH_DETAIL } = await import('../../../../apps/pwa/src/components/editor/weave-play-editor-harness');
    const { text } = await import('../../../../apps/pwa/src/components/editor/weave-play-test-harness');
    const { handleGraphRunFeed } = await import('../../../nexus/api/graph-run-feed.js');
    const node = 'review';
    const draftNode = 'draft';
    const dir = join(ctx.universeRoot, 'graph-runs', FAKE_GRAPH_ID);
    mkdirSync(dir, { recursive: true });
    const results = [
      { verdict: 'good', why: 'Earlier result', steps: { findings: { status: 'good', why: 'No findings', n: 0 }, tested: { status: 'good', why: 'Covered' }, breaks: { status: 'good', why: 'No breaks' }, unsteady: { status: 'good', why: 'Stable' } } },
      { verdict: 'repair', why: 'Findings need repair', steps: { findings: { status: 'bad', why: 'Two findings', n: 2 }, tested: { status: 'good', why: 'Tests passed' }, breaks: { status: 'unmeasured', why: 'No baseline' }, unsteady: { status: 'good', why: 'Stable' } } },
    ];
    for (let i = 0; i < results.length; i++) {
      const runId = `run-${i + 1}`;
      writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ graphId: FAKE_GRAPH_ID, runId, status: 'done', executed: 1,
        startedAt: `2026-01-0${i + 1}T00:00:00.000Z`, path: [node],
        nodes: [{ nodeId: node, ok: true, executed: true, output: JSON.stringify({ outcome: 'repair', result: results[i], evidence: {} }) }],
        unitCalls: [{ node, unit: 'quality', version: 1, childRunId: 'child', exit: 'repair', steps: 7 }],
      }));
    }
    const door = fakePlayDoor(ctx.seed);
    const original = door.client.playWeave;
    door.client.playWeave = async (id, body) => {
      const response = await original(id, body);
      if (!response.ok) return response;
      return { ...response, play: { ...response.play, status: 'failed', steps: [
        { seq: 1, ts: '2026-01-01', type: 'node-exit', node: 'draft', outcome: 'failed', reason: 'compiler: missing module' },
        { seq: 2, ts: '2026-01-01', type: 'node-exit', node: 'draft', outcome: 'error', reason: 'later retry' },
        { seq: 3, ts: '2026-01-01', type: 'node-exit', node: 'review', outcome: 'failed' },
      ] } };
    };
    const editor = await mountEditor(door, { graphId: FAKE_GRAPH_ID, yaml: FAKE_GRAPH_YAML, detail: FAKE_GRAPH_DETAIL,
      runFeed: path => handleGraphRunFeed('GET', path, { root: ctx.universeRoot }) ?? new Response(null, { status: 404 }),
      graphRun: method => method === 'POST' ? Response.json({ id: FAKE_GRAPH_ID, runId: 'demo-run' }) : Response.json({
        graphId: FAKE_GRAPH_ID, runId: 'demo-run', status: 'failed', path: ['draft', 'draft'], nodes: [
          { nodeId: draftNode, ok: false, executed: true, error: 'demo: first error' },
          { nodeId: draftNode, ok: false, executed: true, error: 'demo: later error' },
        ],
      }),
    });
    try {
      await editor.waitFor(() => editor.all('weave.quality.verdict').length === 1, 'quality feed');
      if (!text(editor.el('weave.quality.verdict')).includes('repair · Findings need repair')) return { ok: false, diff: 'latest quality verdict missing' };
      for (const [axis, expected, trend] of [
        ['findings', 'bad · Two findings (2)', 'good (0) → bad (2)'],
        ['tested', 'good · Tests passed', 'good → good'],
        ['breaks', 'unmeasured · No baseline', 'good → unmeasured'],
        ['unsteady', 'good · Stable', 'good → good'],
      ]) {
        if (!text(editor.el(`weave.quality.${axis}`)).includes(expected)) return { ok: false, diff: `${axis} result missing` };
        const actual = text(editor.el(`weave.quality.${axis}.trend`));
        if (!actual.includes(trend) || !actual.includes('Fewer than ten points (2)')) return { ok: false, diff: `${axis} trend: ${actual}` };
      }
      const demoButton = editor.root.findAll(n => n.type === 'button' && text(n).includes('데모 실행'))[0];
      if (!demoButton) return { ok: false, diff: 'demo run button missing' };
      await editor.click(demoButton);
      await editor.waitFor(() => editor.badges().draft === 'failed', 'demo failed node', 5000);
      await editor.clickCanvasNode('draft');
      const demoReason = editor.all('weave.graph-run.failure');
      if (demoReason.length !== 1 || !text(demoReason[0]).includes('demo: first error')) return { ok: false, diff: 'demo canvas did not open first error' };
      await editor.click(editor.el('weave.play.run'));
      if (editor.badges().draft !== 'failed' || editor.badges().review !== 'failed') return { ok: false, diff: 'canvas failure badges missing' };
      await editor.clickCanvasNode('draft');
      const firstReason = editor.all('weave.play.failure.reason');
      if (firstReason.length !== 1 || text(firstReason[0]) !== 'compiler: missing module') return { ok: false, diff: 'canvas click did not show first actual error' };
      await editor.clickCanvasNode('review');
      if (text(editor.el('weave.play.failure.reason')) !== 'No error was recorded.') return { ok: false, diff: 'missing error was not disclosed' };
      ctx.recorder.event('quality.board.canvas', { trends: 4, points: 2, error: 'compiler: missing module' });
      return { ok: true };
    } finally { await editor.unmount(); }
  },
};

// The operations canvas also opens a historical failed step's recorded diagnostic.
const historyScenario: SimWorldScenario = {
  id: 'QUALITY-BOARD-IN-WEAVE',
  title: 'A failed canvas step opens its recorded diagnostic',
  async run(ctx) {
    const { createElement } = requirePwa('react');
    const { create, act } = requirePwa('react-test-renderer');
    const { QueryClient } = requirePwa('@tanstack/react-query');
    const { NexusProvider } = await import(join(pwa, 'src/nexus/hooks/use-nexus-context.tsx'));
    const { RunGraphView } = await import(join(pwa, 'src/components/workflows/RunGraphView.tsx'));
    const graphId = ctx.scenarioId;
    const nodeId = `${ctx.scenarioId}-step`;
    const qualityNode = `${ctx.scenarioId}-quality`;
    const graph = { id: graphId, source: 'core', editable: false, graph_hash: 'v1', entry_node: nodeId, terminal_nodes: [], nodes: [{ node_id: nodeId, kind: 'agent', recipe: 'run', max_visits: 1 }], edges: [] };
    const fixture = join(ctx.universeRoot, 'run.json');
    await Bun.write(fixture, JSON.stringify({ state: { graphId, runId: 'one', status: 'failed', nodes: [{ nodeId, ok: false, executed: true, exit: 1, error: 'The inventory service is unavailable.' }] }, events: [{ type: 'node-leave', sequence: 1, emittedAt: '2026-12-26T00:00:00Z', source: { nodeId }, data: { nodeId, outcome: 'fail' } }] }));
    const quality = { verdict: 'repair', why: 'tested: Missing coverage', unmeasured: ['unsteady'], steps: {
      findings: { status: 'good', why: 'No findings', n: 0 }, tested: { status: 'bad', why: 'Missing coverage', n: 2 },
      breaks: { status: 'good', why: 'No breaks', n: 0 }, unsteady: { status: 'unmeasured', why: 'No samples' },
    } };
    const client = {
      baseUrl: 'http://localhost', getRunGraphs: async () => ({ graphs: [{ ...graph, nodeCount: 1 }] }),
      getRunGraph: async () => graph, getRunGraphFlat: async () => graph,
      getGraphRunFeed: async () => {
        const data = await Bun.file(fixture).json();
        const first = { ...data.state, startedAt: '2026-12-26T00:00:00Z', unitCalls: [{ node: qualityNode, unit: 'quality', version: 1 }], nodes: [...data.state.nodes, { nodeId: qualityNode, ok: true, output: JSON.stringify({ outcome: 'repair', result: quality }) }] };
        const second = { ...data.state, runId: 'two', startedAt: '2026-12-25T00:00:00Z' };
        return { id: graphId, runs: graphRunFeedList([first, second], graphId) };
      },
      getGraphRunFeedRun: async (_graph: string, runId: string) => {
        const data = await Bun.file(fixture).json();
        const state = runId === 'one' ? data.state : { ...data.state, runId, nodes: [{ nodeId, ok: false, executed: true, exit: 1 }] };
        return { ledger: graphRunFeedLedger(state, data.events) };
      },
    };
    const globals = globalThis as Record<string, unknown>;
    const previous = { window: globals.window, act: globals.IS_REACT_ACT_ENVIRONMENT };
    const noop = () => {};
    globals.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: true, addEventListener: noop, removeEventListener: noop }) };
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    let view: ReturnType<typeof create> | undefined;
    try {
      await act(async () => { view = create(createElement(NexusProvider, { client, queryClient: queries }, createElement(RunGraphView, { palette: [] }))); });
      const flow = () => view!.root.findAll((n: { props: Record<string, unknown> }) => Array.isArray(n.props.nodes) && n.props.nodesDraggable === false)[0];
      for (let i = 0; i < 50; i++) {
        await act(async () => { await Bun.sleep(10); });
        if (flow()?.props.nodes[0]?.data.run?.state === 'failed') break;
      }
      const text = (node: any): string => typeof node === 'string' ? node : (node.children ?? []).map(text).join('');
      const board = view!.root.findAllByProps({ 'data-testid': 'quality-board' });
      if (board.length !== 1 || !text(board[0]).includes('quality@1') || !text(board[0]).includes('Missing coverage')) return simWorldFailure('quality latest result missing', 'quality latest result missing');
      for (const [name, value, count] of [['findings', 'good (0)', '1'], ['tested', 'bad (2)', '1'], ['breaks', 'good (0)', '1'], ['unsteady', 'No measured points', '0']]) {
        const trend = view!.root.findAllByProps({ 'data-testid': `quality-trend-${name}` });
        if (trend.length !== 1 || !text(trend[0]).includes(value!) || !text(trend[0]).includes(`Fewer than ten points (${count})`)) return simWorldFailure(`trend missing or short sample not disclosed: ${name}`, `trend missing or short sample not disclosed: ${name}`);
      }
      const canvas = flow();
      if (!canvas || canvas.props.nodes[0]?.data.run?.state !== 'failed') return simWorldFailure('failed step missing', 'failed step missing');
      if (typeof canvas.props.onNodeClick !== 'function') return simWorldFailure('failed step cannot open diagnostic', 'failed step cannot open diagnostic');
      await act(async () => { canvas.props.onNodeClick({}, canvas.props.nodes[0]); canvas.props.onNodeClick({}, canvas.props.nodes[0]); });
      const panels = view!.root.findAllByProps({ 'data-testid': 'run-step-diagnostic' });
      if (panels.length !== 1 || panels[0].findByType('p').children.join('') !== 'The inventory service is unavailable.') return simWorldFailure('recorded diagnostic missing', 'recorded diagnostic missing');
      await act(async () => panels[0].findByType('button').props.onClick());
      if (view!.root.findAllByProps({ 'data-testid': 'run-step-diagnostic' }).length !== 0) return simWorldFailure('diagnostic did not close', 'diagnostic did not close');
      await act(async () => canvas.props.onNodeClick({}, canvas.props.nodes[0]));
      const picker = view!.root.findByProps({ 'aria-label': '지난 런 되감기' });
      await act(async () => picker.props.onChange({ target: { value: '1' } }));
      for (let i = 0; i < 50; i++) {
        await act(async () => { await Bun.sleep(10); });
        if (flow()?.props.nodes[0]?.data.run?.state === 'failed' && !flow()?.props.nodes[0]?.data.run?.reason) break;
      }
      if (view!.root.findAllByProps({ 'data-testid': 'run-step-diagnostic' }).length !== 0) return simWorldFailure('previous run diagnostic remained visible', 'previous run diagnostic remained visible');
      const emptyCanvas = flow();
      if (!emptyCanvas || emptyCanvas.props.nodes[0]?.data.run?.state !== 'failed' || emptyCanvas.props.nodes[0]?.data.run?.reason) return simWorldFailure('unrecorded diagnostic fixture did not load', 'unrecorded diagnostic fixture did not load');
      await act(async () => emptyCanvas.props.onNodeClick({}, emptyCanvas.props.nodes[0]));
      const missing = view!.root.findAllByProps({ 'data-testid': 'run-step-diagnostic' });
      if (missing.length !== 1 || missing[0].findByType('p').children.join('') !== 'No diagnostic recorded.') return simWorldFailure('missing diagnostic was not disclosed', 'missing diagnostic was not disclosed');
      ctx.recorder.event('canvas.failed-step-diagnostic', { opened: true, runSwitch: true, missingDisclosed: true });
      return { ok: true };
    } finally {
      await act(async () => view?.unmount());
      queries.clear();
      globals.window = previous.window;
      globals.IS_REACT_ACT_ENVIRONMENT = previous.act;
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-BOARD-IN-WEAVE', title: 'Quality trends and failed step diagnostics',
  async run(ctx) {
    const result = await qualityScenario.run(ctx);
    return result.ok ? historyScenario.run(ctx) : result;
  },
}];
