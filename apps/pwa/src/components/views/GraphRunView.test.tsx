import { describe, expect, test } from 'bun:test';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import {
  emptyViewTabState,
  graphRunFromLedger,
  openViewTab,
  viewOpenErrors,
  viewTabKey,
  type GraphRunLedgerFixture,
  type ViewOpen,
} from '../../../../../src/domains/view-contract';
import { GRAPH_NODE_TONE, GraphRunTabPanel, GraphRunView } from './GraphRunView';

const LEDGER_FIXTURE: GraphRunLedgerFixture = {
  graph: 'release',
  runId: 'run-2026-12-09-01',
  mode: 'live',
  done: false,
  nodes: [
    { id: 'plan', group: 'L-1', state: 'done', durationMin: 1, lastLine: 'plan ok' },
    { id: 'build', group: 'L-2', state: 'running', lastLine: 'compiling' },
    { id: 'verify', group: 'L-2', state: 'failed', lastLine: '1 test failed', logRef: 'eln graph logs run-2026-12-09-01 --node verify' },
    { id: 'publish', group: 'L-3', state: 'waiting', needs: ['build', 'verify'] },
  ],
  edges: [
    ['plan', 'build'],
    ['plan', 'verify'],
    ['build', 'publish'],
    ['verify', 'publish'],
  ],
};

type JsonNode = { type?: string; props?: Record<string, unknown>; children?: Array<string | JsonNode> | null };
const textOf = (node: JsonNode | null): string =>
  !node ? '' : (node.children ?? []).map((c) => (typeof c === 'string' ? c : textOf(c))).join('');

const renderTree = (element: React.ReactElement): ReactTestRenderer => {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(element);
  });
  return tree;
};

describe('DESKTOP-VIEW-TAB-GRAPH-RUN — view@1 graph-run renderer', () => {
  test('renders 4 nodes, edges, status colors, and highlights the current running node', () => {
    const open: ViewOpen = { view: 'graph-run', params: { runId: LEDGER_FIXTURE.runId } };
    expect(viewOpenErrors(open)).toEqual([]);

    const runView = graphRunFromLedger(LEDGER_FIXTURE);
    const tree = renderTree(<GraphRunView open={open} run={runView} />);
    try {
      const nodeEls = tree.root.findAll((el: ReactTestInstance) => typeof el.props['data-graph-node'] === 'string');
      expect(nodeEls).toHaveLength(4);

      const byId = Object.fromEntries(nodeEls.map((el) => [el.props['data-graph-node'] as string, el]));
      expect(byId.plan!.props['data-node-state']).toBe('done');
      expect(byId.plan!.props['data-node-color']).toBe(GRAPH_NODE_TONE.done.color);
      expect(byId.build!.props['data-node-state']).toBe('running');
      expect(byId.build!.props['data-node-color']).toBe(GRAPH_NODE_TONE.running.color);
      expect(byId.build!.props['data-node-current']).toBe('true');
      expect(byId.build!.props['aria-current']).toBe('step');
      expect(byId.verify!.props['data-node-state']).toBe('failed');
      expect(byId.verify!.props['data-node-color']).toBe(GRAPH_NODE_TONE.failed.color);
      expect(byId.verify!.props['data-node-current']).toBe('false');
      expect(byId.publish!.props['data-node-state']).toBe('waiting');
      expect(byId.publish!.props['data-node-color']).toBe(GRAPH_NODE_TONE.waiting.color);

      const edgeEls = tree.root.findAll((el: ReactTestInstance) => typeof el.props['data-graph-edge'] === 'string');
      expect(edgeEls.map((el) => el.props['data-graph-edge'])).toEqual([
        'plan->build',
        'plan->verify',
        'build->publish',
        'verify->publish',
      ]);
    } finally {
      act(() => tree.unmount());
    }
  });

  test('opening the same runId twice produces the same viewTabKey and keeps exactly 1 center tab', () => {
    const first: ViewOpen = { view: 'graph-run', params: { runId: LEDGER_FIXTURE.runId } };
    const second: ViewOpen = { view: 'graph-run', params: { runId: LEDGER_FIXTURE.runId } };
    expect(viewTabKey(first)).toBe(viewTabKey(second));

    const r1 = openViewTab(emptyViewTabState(), first);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.created).toBe(true);
    expect(r1.state.tabs).toHaveLength(1);

    const r2 = openViewTab(r1.state, second);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.created).toBe(false);
    expect(r2.key).toBe(r1.key);
    expect(r2.state.tabs).toHaveLength(1);
    expect(r2.state.activeKey).toBe(r1.key);

    const tree = renderTree(
      <GraphRunTabPanel
        requests={[first, second]}
        resolveRun={(open) => (open.params.runId === LEDGER_FIXTURE.runId ? LEDGER_FIXTURE : null)}
      />,
    );
    try {
      const tabs = tree.root.findAll((el: ReactTestInstance) => el.props.role === 'tab');
      expect(tabs).toHaveLength(1);
      expect(tabs[0]!.props['data-view-tab']).toBe(viewTabKey(first));
      expect(tabs[0]!.props['aria-selected']).toBe(true);
      const nodes = tree.root.findAll((el: ReactTestInstance) => typeof el.props['data-graph-node'] === 'string');
      expect(nodes).toHaveLength(4);
    } finally {
      act(() => tree.unmount());
    }
  });

  test('inputs with viewOpenErrors or malformed shapes render one single-line error without throwing', () => {
    const badInputs: unknown[] = [
      null,
      undefined,
      'graph-run',
      { view: 'unknown-kind', params: { runId: 'x' } },
      { view: 'graph-run', params: { graph: 'release' } },
      { view: 'graph-run', params: { runId: '   ' } },
      { view: 'graph-run', params: { runId: { nested: true } } },
    ];

    for (const bad of badInputs) {
      expect(viewOpenErrors(bad)).not.toEqual([]);
      const tabResult = openViewTab(emptyViewTabState(), bad);
      expect(tabResult.ok).toBe(false);
      if (!tabResult.ok) {
        expect(tabResult.errorLine.trim()).not.toBe('');
        expect(tabResult.errorLine).not.toMatch(/[\r\n]/);
      }

      const tree = renderTree(<GraphRunView open={bad} run={LEDGER_FIXTURE} />);
      try {
        const alert = tree.root.findByProps({ role: 'alert' });
        const line = textOf(alert as unknown as JsonNode).trim();
        expect(line).not.toBe('');
        expect(line).not.toMatch(/[\r\n]/);
      } finally {
        act(() => tree.unmount());
      }
    }
  });
});
