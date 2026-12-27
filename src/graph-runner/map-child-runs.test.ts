// GRAPH-MAP-CHILD-RUNS (SMALL-FIXES 1c · GAP 행 9) — fan_out children run as separate child runs with dynamic N.
import { afterEach, describe, expect, test } from 'bun:test';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from './capabilities.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import {
  deriveMapChildLaunchKey,
  executeMapChildRuns,
  isSeparateChildRunFanOutNode,
  parseMapChildRunsSpec,
  resolveMapChildItems,
} from './map-child-runs.js';
import { readGraphRun, runGraph, validateUnitCalls } from './runner.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'graph-map-child-runs-'));
  dirs.push(d);
  return d;
};

describe('GRAPH-MAP-CHILD-RUNS lowering (src/graph-v2/lower.ts)', () => {
  test('lowers dynamic-N map on unit call node with __graphV2MapChildRuns & fan_out, allowing optional max_parallel and >32 concurrency', () => {
    const dynamicWindow = 40; // 출처: 내부 문서 `SELF-IMPLEMENT-DECOMPOSE` §3
    const yaml = stringifyYaml({
      apiVersion: 'elanous.dev/graph/v2',
      graph: { id: 'dynamic-fanout-flow', version: '1.0.0', layer: 'flow', purpose: 'dynamic N child runs' },
      entry: 'split',
      nodes: [
        { id: 'split', type: 'observe' },
        {
          id: 'workers',
          call: 'worker-unit@^1',
          budget: { inner_steps: 5 },
          map: { over: '$split.result.items', as: 'piece', max_parallel: dynamicWindow, partial: 'accept-with-gaps' },
        },
      ],
      edges: [
        { from: 'split', to: 'workers' },
        { from: 'workers', on: 'outcome', map: { done: 'done', rework: 'failed', 'needs-human': 'failed', failed: 'failed' } },
      ],
      terminal: ['done', 'failed'],
    });
    const lowered = lowerGraphV2(yaml);
    expect(lowered.errors).toEqual([]);
    const workerNode = lowered.template!.nodes.find((n) => n.nodeId === 'workers')!;
    expect(workerNode.kind).toBe('subgraph');
    expect(workerNode.fanOut).toBe('$split.result.items');
    expect(isSeparateChildRunFanOutNode(workerNode)).toBe(true);
    const spec = parseMapChildRunsSpec(workerNode.input);
    expect(spec).toEqual({
      over: '$split.result.items',
      as: 'piece',
      maxParallel: 40, // 출처: 내부 문서 `SELF-IMPLEMENT-DECOMPOSE` §3 GRAPH-RUNNER-SMALL-FIXES
      partial: 'accept-with-gaps',
      call: 'worker-unit@^1',
    });
    // Must NOT statically unroll into workers__map_0..39
    expect(lowered.template!.nodes.some((n) => n.nodeId.startsWith('workers__map_'))).toBe(false);
  });

  test('rejects forged with.__graphV2MapChildRuns, non-boolean child_runs, and map on unsupported gate nodes', () => {
    const forged = `apiVersion: elanous.dev/graph/v2
graph: { id: forged-map, version: 1.0.0, layer: flow, purpose: reject reserved key }
entry: workers
nodes:
  - id: workers
    call: worker-unit@^1
    budget: { inner_steps: 4 }
    with: { __graphV2MapChildRuns: { over: $input.items, as: x } }
    map: { over: $input.items, as: x }
edges:
  - { from: workers, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`;
    expect(lowerGraphV2(forged).errors.some((e) => e.path.endsWith('/with/__graphV2MapChildRuns'))).toBe(true);

    const onGate = `apiVersion: elanous.dev/graph/v2
graph: { id: gate-map, version: 1.0.0, layer: flow, purpose: reject gate map }
entry: check
nodes:
  - id: check
    type: gate
    map: { over: $input.items, as: x, child_runs: true }
edges:
  - { from: check, to: done }
terminal: [done]
`;
    expect(lowerGraphV2(onGate).errors.some((e) => e.path.endsWith('/map'))).toBe(true);
  });
});

describe('GRAPH-MAP-CHILD-RUNS executor (src/graph-runner/map-child-runs.ts)', () => {
  test('handles dynamic N=0 and dynamic N=40 (>32 static cap) with bounded concurrency maxParallel=4', async () => {
    // N = 0
    const empty = await executeMapChildRuns({
      spec: { over: '$split.result.items', as: 'item', maxParallel: 4, call: 'w@^1' }, // 출처: 내부 문서 `SELF-IMPLEMENT-DECOMPOSE` §3
      parentRunId: 'parent-0',
      nodeId: 'workers',
      outputs: { split: { result: { items: [] } } },
      launchChild: async () => {
        throw new Error('must not launch on empty array');
      },
    });
    expect(empty.ok).toBe(true);
    expect(empty.outcome).toBe('done');
    expect(empty.totalItems).toBe(0);
    expect(empty.launchedCount).toBe(0);
    expect(empty.items).toEqual([]);

    // N = 40 with maxParallel = 4
    const items40 = Array.from({ length: 40 }, (_, i) => ({ id: i + 1 }));
    let inFlight = 0;
    let peak = 0;
    const seenIds = new Set<string>();
    const res40 = await executeMapChildRuns({
      spec: { over: '$split.result.items', as: 'item', maxParallel: 4, call: 'w@^1' }, // 출처: 내부 문서 `SELF-IMPLEMENT-DECOMPOSE` §3
      parentRunId: 'parent-40',
      nodeId: 'workers',
      outputs: { split: { result: { items: items40 } } },
      launchChild: async (req) => {
        inFlight += 1;
        if (inFlight > peak) peak = inFlight;
        await new Promise((r) => setTimeout(r, 2));
        inFlight -= 1;
        const childRunId = `child-${req.index}`;
        seenIds.add(childRunId);
        return { childRunId, ok: true, outcome: 'done', result: { doubled: ((req.item as { id: number }).id) * 2 } };
      },
    });

    expect(res40.ok).toBe(true);
    expect(res40.outcome).toBe('done');
    expect(res40.totalItems).toBe(40);
    expect(res40.launchedCount).toBe(40);
    expect(res40.doneCount).toBe(40);
    expect(res40.failedCount).toBe(0);
    expect(res40.maxConcurrentObserved).toBeLessThanOrEqual(4);
    expect(peak).toBeLessThanOrEqual(4);
    expect(seenIds.size).toBe(40);
    expect(res40.items).toHaveLength(40);
    expect(res40.items[0]).toEqual({ doubled: 2 });
    expect(res40.items[39]).toEqual({ doubled: 80 });
  });

  test('deterministic launch keys enable idempotent resume (reuses prior done children) and partial accept-with-gaps policy', async () => {
    const k1 = deriveMapChildLaunchKey('p1', 'workers', 0, { a: 1, b: 2 });
    const k2 = deriveMapChildLaunchKey('p1', 'workers', 0, { b: 2, a: 1 });
    expect(k1).toBe(k2);
    expect(resolveMapChildItems('$input.items', {}, { items: [1, 2, 3] })).toEqual([1, 2, 3]);

    // First attempt: item 1 fails under accept-with-gaps
    const first = await executeMapChildRuns({
      spec: { over: '$input.items', as: 'x', maxParallel: 2, partial: 'accept-with-gaps', call: 'w@^1' }, // 출처: 내부 문서 `SELF-IMPLEMENT-DECOMPOSE` §3
      parentRunId: 'p-resume',
      nodeId: 'workers',
      outputs: {},
      graphInput: { items: ['ok-0', 'flaky-1', 'ok-2'] },
      launchChild: async (req) => {
        if (req.index === 1) return { childRunId: 'c-1', ok: false, outcome: 'failed', error: 'transient' };
        return { childRunId: `c-${req.index}`, ok: true, outcome: 'done', result: req.item };
      },
    });
    expect(first.ok).toBe(true);
    expect(first.partialAccepted).toBe(true);
    expect(first.doneCount).toBe(2);
    expect(first.failedCount).toBe(1);
    expect(first.items).toEqual(['ok-0', 'ok-2']);

    // Resume with priorChildren: items 0 and 2 are reused without relaunching; only index 1 runs!
    const relaunchedIndices: number[] = [];
    const resumed = await executeMapChildRuns({
      spec: { over: '$input.items', as: 'x', maxParallel: 2, call: 'w@^1' }, // 출처: 내부 문서 `SELF-IMPLEMENT-DECOMPOSE` §3
      parentRunId: 'p-resume',
      nodeId: 'workers',
      outputs: {},
      graphInput: { items: ['ok-0', 'flaky-1', 'ok-2'] },
      priorChildren: first.children,
      launchChild: async (req) => {
        relaunchedIndices.push(req.index);
        return { childRunId: `c-${req.index}-retry`, ok: true, outcome: 'done', result: 'fixed-1' };
      },
    });
    expect(relaunchedIndices).toEqual([1]);
    expect(resumed.ok).toBe(true);
    expect(resumed.reusedCount).toBe(2);
    expect(resumed.doneCount).toBe(3);
    expect(resumed.items).toEqual(['ok-0', 'fixed-1', 'ok-2']);

    // Fail-closed when ALL launched children fail even with accept-with-gaps
    const allFail = await executeMapChildRuns({
      spec: { over: '$input.items', as: 'x', partial: 'accept-with-gaps', call: 'w@^1' },
      parentRunId: 'p-allfail',
      nodeId: 'workers',
      outputs: {},
      graphInput: { items: ['a', 'b'] },
      launchChild: async (req) => ({ childRunId: `cf-${req.index}`, ok: false, outcome: 'failed', error: 'boom' }),
    });
    expect(allFail.ok).toBe(false);
    expect(allFail.partialAccepted).toBe(false);
    expect(allFail.outcome).toBe('failed');
  });
});

describe('GRAPH-MAP-CHILD-RUNS end-to-end runGraph integration', () => {
  test('dynamic-N fan-out executes each item as a separate child run ledger without cycle-check false rejection', async () => {
    const dir = tmp();
    const stateRoot = join(dir, 'state');
    const unitDir = join(dir, 'graphs', 'units', 'piece-worker');
    mkdirSync(unitDir, { recursive: true });

    const unitPath = join(unitDir, 'piece-worker.yaml');
    writeFileSync(join(unitDir, 'recipes.yaml'), '{}\n', 'utf8');
    const singleVisit = 1; // 출처: 내부 문서 `SELF-IMPLEMENT-DECOMPOSE` §3
    const parallelWindow = 3; // 출처: 내부 문서 `SELF-IMPLEMENT-DECOMPOSE` §3
    writeFileSync(
      unitPath,
      stringifyYaml({
        graph_id: 'piece-worker',
        version: 1,
        entry_node: 'work',
        terminal_nodes: ['done', 'failed'],
        unit: { inputs: ['ask', 'context', 'prior'], outputs: ['result', 'evidence'], exits: ['done', 'failed'] },
        nodes: [
          { node_id: 'work', kind: 'capability', recipe: 'none', requires: 'piece.work@1', max_visits: singleVisit },
          { node_id: 'done', kind: 'gate', recipe: 'none', max_visits: singleVisit },
          { node_id: 'failed', kind: 'observe', recipe: 'none', max_visits: singleVisit },
        ],
        edges: [{ from: 'work', on: 'outcome', map: { ok: 'done', fail: 'failed' } }],
      }),
      'utf8',
    );

    const flowPath = join(dir, 'graphs', 'parent-fanout.yaml');
    const flowYaml = stringifyYaml({
      apiVersion: 'elanous.dev/graph/v2',
      graph: { id: 'parent-fanout', version: '1.0.0', layer: 'flow', purpose: 'dynamic N separate child runs' },
      entry: 'decompose',
      nodes: [
        {
          id: 'decompose',
          type: 'observe',
          map: { over: '$input.items', as: 'raw', where: { left: '$raw', op: '!=', right: '' } },
        },
        {
          id: 'run_pieces',
          call: 'piece-worker@^1',
          budget: { inner_steps: 4 },
          map: { over: '$decompose.result', as: 'piece', max_parallel: parallelWindow },
        },
      ],
      edges: [
        { from: 'decompose', to: 'run_pieces' },
        { from: 'run_pieces', on: 'outcome', map: { done: 'done', failed: 'failed' } },
      ],
      terminal: ['done', 'failed'],
    });
    writeFileSync(flowPath, flowYaml, 'utf8');

    let active = 0;
    let peak = 0;
    const childRunIdsObserved: string[] = [];

    const registry = registerGraphCapabilityProviderDeclaration(
      registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
        id: 'piece.work@1', input: { type: 'object' }, output: { type: 'object' },
      }),
      {
        id: 'piece-work', provides: ['piece.work@1'], tier: 'free',
        invoke: async (ctx) => {
            active += 1;
            if (active > peak) peak = active;
            await new Promise((r) => setTimeout(r, 5));
            active -= 1;
            childRunIdsObserved.push(ctx.runId);
            const inp = ctx.input as { piece?: string; mapIndex?: number };
            return {
              ok: true,
              outcome: 'ok',
              result: { piece: inp.piece, idx: inp.mapIndex, runId: ctx.runId },
              evidence: { separateRun: true },
            };
        },
      },
    );
    const run = await runGraph(flowPath, {
      quiet: true,
      input: { items: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'] },
      deps: { root: stateRoot, capabilityProviders: registry },
    });

    if (run.status !== 'done') {
      throw new Error(`parent-fanout failed: ${JSON.stringify(run.nodes)}`);
    }
    expect(run.status).toBe('done');
    expect(peak).toBeLessThanOrEqual(3);
    expect(childRunIdsObserved).toHaveLength(7);
    expect(new Set(childRunIdsObserved).size).toBe(7);
    expect(childRunIdsObserved.every((cid) => cid !== run.runId)).toBe(true);
    // Every single child has its own independent run ledger persisted on disk!
    for (const cid of childRunIdsObserved) {
      expect(readGraphRun('piece-worker', cid, stateRoot).status).toBe('done');
    }
    const mapNodeRecord = run.nodes.find((n) => n.nodeId === 'run_pieces')!;
    const parsedOut = JSON.parse(String(mapNodeRecord.output)) as {
      outcome: string;
      result: { items: Array<{ piece: string; idx: number }> };
      evidence: { totalItems: number; launchedCount: number; doneCount: number; maxConcurrentObserved: number };
    };
    expect(parsedOut.outcome).toBe('done');
    expect(parsedOut.evidence.totalItems).toBe(7);
    expect(parsedOut.evidence.launchedCount).toBe(7);
    expect(parsedOut.evidence.doneCount).toBe(7);
    expect(parsedOut.evidence.maxConcurrentObserved).toBeLessThanOrEqual(3);
    expect(parsedOut.result.items.map((x) => x.piece)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
  });

  test('self-referential fan_out node passes validateUnitCalls without false unit-cycle error', () => {
    const dir = tmp();
    const unitDir = join(dir, 'graphs', 'units', 'self-fanout');
    mkdirSync(unitDir, { recursive: true });
    const unitPath = join(unitDir, 'self-fanout.yaml');
    const singleVisit = 1; // 출처: 내부 문서 `SELF-IMPLEMENT-DECOMPOSE` §3
    writeFileSync(
      unitPath,
      stringifyYaml({
        graph_id: 'self-fanout',
        version: 1,
        entry_node: 'fan',
        terminal_nodes: ['done', 'failed'],
        unit: { inputs: ['ask', 'context', 'prior'], outputs: ['result', 'evidence'], exits: ['done', 'failed'] },
        nodes: [
          {
            node_id: 'fan',
            kind: 'subgraph',
            recipe: 'none',
            call: 'self-fanout@^1',
            fan_out: '$input.children',
            budget: { inner_steps: 4 },
            contract: { inputs: ['ask', 'context', 'prior'], tools: 'read-only', outputs: ['result', 'evidence'] },
            max_visits: singleVisit,
          },
          { node_id: 'done', kind: 'gate', recipe: 'none', max_visits: singleVisit },
          { node_id: 'failed', kind: 'observe', recipe: 'none', max_visits: singleVisit },
        ],
        edges: [{ from: 'fan', on: 'outcome', map: { done: 'done', failed: 'failed' } }],
      }),
      'utf8',
    );
    const parsed = parseGraphTemplateYaml(readFileSync(unitPath, 'utf8'), unitPath);
    expect(parsed.errors).toEqual([]);
    const resolved = validateUnitCalls(parsed.template!, unitPath);
    expect(resolved.has('fan')).toBe(true);
  });
});
