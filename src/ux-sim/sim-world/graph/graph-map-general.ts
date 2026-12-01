// SIM-WORLD graph · GRAPH-MAP-GENERAL (0.4.2) — graph `map` generalized: workflow `iteration` lowers to a graph map,
// unit `call:` and dynamic lists map with max_parallel 1 (sequential) or a parallel window.
//   GRAPH-MAP-WF-ITERATION   every workflow iteration sample in the repo (SAMPLES below, listed literally) · original v1
//                            executor vs the lowered map · same order + output · max_parallel 1 and 2 receipts
//   GRAPH-MAP-CALL-DYNAMIC   graph v2 `call:` unit map over a dynamic list ($input list · filtered $node.result list)
//                            vs a plain in-order loop · max_parallel 1 and 2 · sequential fail_fast stop
//   GRAPH-MAP-FAIL           one item fails (non-zero exit · thrown runner) → same fail-fast output + error text as the
//                            original · node execution error (map source is not a list) fails closed
// Engines: graph = the real runGraph (runWorkflowGraphNative / a graph v2 YAML) · legacy = the same map through the map
// executor alone (executeMapChildRuns, no runner). Seeds rotate item lists and the failing position. LLM 0 · no network.
//   eln --test sim world run graph --seed 1 --engine both --only GRAPH-MAP-WF-ITERATION
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import type { InProcessHandlerRegistry } from '../../../graph-runner/in-process-registry.js';
import { executeMapChildRuns, resolveMapChildItems, type MapChildRunsResult } from '../../../graph-runner/map-child-runs.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { runWorkflowGraphNative } from '../../../graph-unify/wf-graph-native.js';
import { collectIterationMapOutput, ITERATION_ITEM_ALIAS } from '../../../graph-unify/wf-iteration-map.js';
import { applyIterationVars, executeIterationNode, resolveIterationItems } from '../../../workflow-runtime/nodes/iteration.js';
import type { DagNode, IterationNode, NodeOutput, WorkflowDeps } from '../../../workflow-runtime/types.js';
import { interpolate } from '../../../workflow-runtime/variables.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

// Helpers keep literals off graph_id / node_id properties (PLUGIN-ONLY-RATCHET identity-field rule).
const gNode = (id: string, rest: Record<string, unknown>) => ({ node_id: id, ...rest });
const gDoc = (id: string, rest: Record<string, unknown>) => ({ graph_id: id, ...rest });
const LOOP = 'loop';
const LIST = 'list';
const AFTER = 'after';
const PIECE_UNIT = 'piece-worker';
const PIECE_RUN = 'work';
const DONE = 'done';
const FAILED = 'failed';
const RUN_PIECES = 'run_pieces';

// 출처: GRAPH-MAP-GENERAL 칸 완료 조건 — max_parallel 1(순차) 과 병렬 창 둘 다 영수증으로 관측한다
const WINDOWS = [1, 2] as const;

/** Every workflow `iteration` sample found in the repo (grep `iteration:` · 2026-12-01), listed literally. */
interface IterationSample {
  readonly id: string;
  readonly source: string;
  readonly items: string;
  readonly body: string;
  /** Items of an upstream `list` bash node (newline-split fallback). */
  readonly list?: readonly string[];
  /** Workflow `$ARGUMENTS` lines. */
  readonly args?: readonly string[];
  /** Item value whose body exits non-zero (fail-fast sample). */
  readonly failItem?: string;
}

export const SAMPLES: readonly IterationSample[] = [
  { id: 'S1', source: 'src/graph-unify/wf-to-graph.test.ts · iteration stays a workflow recipe', items: '["a","b"]', body: 'echo $item' },
  { id: 'S2', source: 'test/workflow-runtime-iteration.test.ts · JSON array element', items: '["red","green","blue"]', body: 'echo $item' },
  { id: 'S3', source: 'test/workflow-runtime-iteration.test.ts · upstream output newline-split', items: '$list.output', body: 'echo $item', list: ['a', 'b', 'c'] },
  { id: 'S4', source: 'test/workflow-runtime-iteration.test.ts · substitutes $index', items: '["x","y"]', body: 'echo $index:$item' },
  { id: 'S5', source: 'test/workflow-runtime-iteration.test.ts · fails fast on first non-zero exit', items: '["a","b","c"]', body: 'cmd $item', failItem: 'b' },
  { id: 'S6', source: 'test/workflow-runtime-iteration.test.ts · empty items', items: '[]', body: 'echo $item' },
  { id: 'S7', source: 'test/workflow-runtime-iteration.test.ts · node_start variant', items: '["a"]', body: 'echo $item' },
  { id: 'S8', source: 'src/workflow-runtime/node-catalog.ts · iteration example', items: '$list.output', body: 'echo "item $index = $item"', list: ['p', 'q', 'r'] },
  { id: 'S9', source: 'test/workflow-runtime-iteration.test.ts · schema accepts $ARGUMENTS', items: '$ARGUMENTS', body: 'echo $item', args: ['alpha', 'beta'] },
];

const rotate = <T>(list: readonly T[], seed: number): T[] => (list.length === 0 ? [] : [...list.slice(seed % list.length), ...list.slice(0, seed % list.length)]);

/** The sample as seen under one seed: JSON literal lists, upstream lists and argument lines are rotated. */
function seededSample(sample: IterationSample, seed: number): { items: string; list?: string[]; args?: string[]; values: string[] } {
  if (sample.list) { const list = rotate(sample.list, seed); return { items: sample.items, list, values: list }; }
  if (sample.args) { const args = rotate(sample.args, seed); return { items: sample.items, args, values: args }; }
  const values = rotate(JSON.parse(sample.items) as string[], seed);
  return { items: JSON.stringify(values), values };
}

/** Independent oracle: literal `$index`/`$item` substitution, stop at the failing item. */
function oracle(body: string, values: readonly string[], failItem?: string): { ok: boolean; output: string[]; error?: string } {
  const output: string[] = [];
  for (const [index, value] of values.entries()) {
    if (value === failItem) return { ok: false, output, error: `iteration[${index}] exit 7: boom` };
    output.push(body.split('$index').join(String(index)).split('$item').join(value));
  }
  return { ok: true, output };
}

interface BashProbe { readonly calls: string[]; peak: number; active: number }

function fakeDeps(probe: BashProbe, opts: { list?: readonly string[]; failBody?: string; throwBody?: string }): WorkflowDeps {
  return {
    callLLM: async () => { throw new Error('no LLM in this universe'); },
    runBash: async body => {
      if (body.startsWith('printf')) return { stdout: `${(opts.list ?? []).join('\n')}\n`, stderr: '', exitCode: 0 };
      probe.calls.push(body);
      probe.active += 1;
      probe.peak = Math.max(probe.peak, probe.active);
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        if (body === opts.throwBody) throw new Error('runner crashed');
        // 출처: test/workflow-runtime-iteration.test.ts fail-fast 표본 — exit 7 · stderr boom
        if (body === opts.failBody) return { stdout: '', stderr: 'boom', exitCode: 7 };
        return { stdout: body, stderr: '', exitCode: 0 };
      } finally { probe.active -= 1; }
    },
  };
}

const newProbe = (): BashProbe => ({ calls: [], peak: 0, active: 0 });
const comparable = (out: NodeOutput | undefined) => ({ ok: out?.ok, output: out?.output, ...(out?.error === undefined ? {} : { error: out.error }) });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const expectedPeak = (window: number, launched: number): number => Math.min(window, launched);

function iterationNode(items: string, body: string, window: number): IterationNode {
  return { id: LOOP, iteration: { items, body, max_parallel: window } } as IterationNode;
}

/** The original v1 executor, called directly. */
async function runOriginal(node: IterationNode, args: string, outputs: Record<string, NodeOutput>, deps: WorkflowDeps, artifactsDir: string) {
  return executeIterationNode(node, { arguments: args, artifactsDir, outputs, resolvedProvider: undefined, resolvedModel: undefined, toolPolicy: {} }, deps);
}

/** legacy engine: the same per-item jobs through the map executor alone (no runner). */
async function runMapExecutor(node: IterationNode, args: string, outputs: Record<string, NodeOutput>, deps: WorkflowDeps,
  artifactsDir: string, window: number): Promise<{ out: NodeOutput; map: MapChildRunsResult }> {
  const surface = { arguments: args, artifactsDir, outputs };
  const jobs = resolveIterationItems(interpolate(node.iteration.items, surface).text)
    .map((item, index) => ({ node: LOOP, index, body: interpolate(applyIterationVars(node.iteration.body, item, index), surface).text }));
  const map = await executeMapChildRuns({
    spec: { over: '$input', as: ITERATION_ITEM_ALIAS, maxParallel: window, failFast: true },
    parentRunId: 'sim-legacy', nodeId: LOOP, outputs: {}, graphInput: jobs,
    launchChild: async req => {
      const job = req.item as { body: string };
      try {
        const run = await deps.runBash(job.body, { cwd: process.cwd() });
        return run.exitCode === 0
          ? { childRunId: `c-${req.index}`, ok: true, outcome: DONE, result: { stdout: run.stdout } }
          : { childRunId: `c-${req.index}`, ok: false, outcome: FAILED, result: { exitCode: run.exitCode, stderr: run.stderr } };
      } catch (error) {
        return { childRunId: `c-${req.index}`, ok: false, outcome: FAILED, result: { thrown: error instanceof Error ? error.message : String(error) } };
      }
    },
  });
  return { out: collectIterationMapOutput({ evidence: { children: map.children } }, 0), map };
}

/** graph engine: the whole workflow lowered (iteration → prep · map · collect) and executed by runGraph. */
async function runLowered(root: string, nodes: DagNode[], args: string, deps: WorkflowDeps) {
  const run = await runWorkflowGraphNative({
    workflow: { name: 'gmap-sample', description: 'GRAPH-MAP-GENERAL sample', nodes },
    arguments: args, artifactsDir: join(root, 'artifacts'), deps, root: join(root, 'state'),
  });
  const mapRecord = run.state.nodes.find(record => record.nodeId === run.graph.iterationMaps[LOOP]?.map);
  const evidence = mapRecord ? (JSON.parse(String(mapRecord.output)) as { evidence?: { maxConcurrentObserved?: number } }).evidence : undefined;
  return { run, lowered: run.graph.iterationMaps[LOOP] !== undefined, maxConcurrent: evidence?.maxConcurrentObserved };
}

function workflowNodes(sample: { items: string; body: string; list?: readonly string[] }, window: number, extra: DagNode[] = []): DagNode[] {
  const loop = iterationNode(sample.items, sample.body, window);
  return sample.list
    ? [{ id: LIST, bash: 'printf "list"' } as DagNode, { ...loop, depends_on: [LIST] } as DagNode, ...extra]
    : [loop as DagNode, ...extra];
}

// ── GRAPH-MAP-WF-ITERATION ────────────────────────────────────────────────────────────────────────────────────────
async function runWfIteration(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: unknown[] = [];
  for (const sample of SAMPLES) {
    const seeded = seededSample(sample, ctx.seed);
    const want = oracle(sample.body, seeded.values, sample.failItem);
    const args = seeded.args?.join('\n') ?? '';
    const upstream: Record<string, NodeOutput> = seeded.list ? { [LIST]: { ok: true, output: `${seeded.list.join('\n')}\n`, durationMs: 0 } } : {};
    const failBody = sample.failItem === undefined ? undefined : sample.body.split('$item').join(sample.failItem);
    for (const window of WINDOWS) {
      const root = join(ctx.universeRoot, `wf-${ctx.engine}-${ctx.seed}-${sample.id}-w${window}`);
      mkdirSync(root, { recursive: true });
      const node = iterationNode(seeded.items, sample.body, window);
      const originalProbe = newProbe();
      const original = await runOriginal(node, args, upstream, fakeDeps(originalProbe, { ...(seeded.list ? { list: seeded.list } : {}), ...(failBody ? { failBody } : {}) }), root);
      const probe = newProbe();
      const deps = fakeDeps(probe, { ...(seeded.list ? { list: seeded.list } : {}), ...(failBody ? { failBody } : {}) });
      let mapped: NodeOutput | undefined;
      let maxConcurrent: number | undefined;
      if (ctx.engine === 'graph') {
        const lowered = await runLowered(root, workflowNodes({ ...seeded, body: sample.body }, window), args, deps);
        if (!lowered.lowered) return fail('not-lowered', `${sample.id}: iteration was not lowered to a graph map`);
        if (lowered.run.ok !== want.ok) return fail('run-verdict', `${sample.id} w${window}: run ok ${lowered.run.ok} ≠ ${want.ok}`);
        mapped = lowered.run.outputs[LOOP];
        maxConcurrent = lowered.maxConcurrent;
      } else {
        const executed = await runMapExecutor(node, args, upstream, deps, root, window);
        mapped = executed.out;
        maxConcurrent = executed.map.maxConcurrentObserved;
      }
      if (!same(comparable(original), want)) return fail('original-oracle', { sample: sample.id, window, original: comparable(original), want });
      if (!same(comparable(mapped), comparable(original))) {
        return fail('map-differs', { sample: sample.id, window, map: comparable(mapped), original: comparable(original) });
      }
      // Every worker of the window starts at once, so the observed peak is the window (or the item count when smaller).
      if (maxConcurrent !== expectedPeak(window, seeded.values.length)) return fail('window', { sample: sample.id, window, maxConcurrent });
      if (window === 1) {
        // Sequential: the item bodies run one at a time, in index order, and stop right after the first failure.
        if (!same(probe.calls, originalProbe.calls)) return fail('sequential-order', { sample: sample.id, map: probe.calls, original: originalProbe.calls });
        if (probe.peak > 1) return fail('sequential-overlap', { sample: sample.id, peak: probe.peak });
      } else if (probe.peak > window) return fail('window-overflow', { sample: sample.id, window, peak: probe.peak });
      rows.push({ sample: sample.id, window, items: seeded.values.length, ok: want.ok, output: want.output,
        ...(want.error ? { error: want.error } : {}), maxConcurrent, ...(window === 1 ? { calls: probe.calls.length } : {}) });
    }
  }
  ctx.recorder.event('graph-map:wf-iteration', { engine: ctx.engine, seed: ctx.seed, samples: SAMPLES.map(s => s.id), rows });
  return { ok: true };
}

// ── GRAPH-MAP-CALL-DYNAMIC ────────────────────────────────────────────────────────────────────────────────────────
const pieceOf = (item: unknown): string => String(item).toUpperCase();

/** Seeded dynamic list: seed + 2 items (3..7), rotated, with one empty entry the filtered list drops. */
function dynamicItems(seed: number): { raw: string[]; kept: string[] } {
  const kept = rotate(Array.from({ length: seed + 2 }, (_unused, index) => `w${index + 1}`), seed);
  const raw = [...kept];
  raw.splice(seed % (kept.length + 1), 0, '');
  return { raw, kept };
}

function writePieceUnit(root: string): void {
  const unitDir = join(root, 'graphs', 'units', PIECE_UNIT);
  mkdirSync(unitDir, { recursive: true });
  writeFileSync(join(unitDir, 'recipes.yaml'), '{}\n');
  writeFileSync(join(unitDir, `${PIECE_UNIT}.yaml`), stringifyYaml(gDoc(PIECE_UNIT, {
    version: 1, entry_node: PIECE_RUN, terminal_nodes: [DONE, FAILED],
    unit: { inputs: ['ask', 'context', 'prior'], outputs: ['result', 'evidence'], exits: [DONE, FAILED] },
    nodes: [
      gNode(PIECE_RUN, { kind: 'observe', recipe: 'handler:piece-work', max_visits: 1 }),
      gNode(DONE, { kind: 'gate', recipe: 'none', max_visits: 1 }),
      gNode(FAILED, { kind: 'observe', recipe: 'none', max_visits: 1 }),
    ],
    edges: [{ from: PIECE_RUN, on: 'outcome', map: { ok: DONE, fail: FAILED } }],
  })));
}

function flowYaml(id: string, over: string, window: number, filtered: boolean, failFast: boolean): string {
  const nodes: unknown[] = [];
  if (filtered) nodes.push({ id: 'decompose', type: 'observe', map: { over: '$input.items', as: 'raw', where: { left: '$raw', op: '!=', right: '' } } });
  // 출처: src/graph-runner/map-child-runs.test.ts — unit call 의 inner_steps 예산(run → done|failed)
  const innerSteps = 4;
  nodes.push({ id: RUN_PIECES, call: `${PIECE_UNIT}@^1`, budget: { inner_steps: innerSteps },
    map: { over, as: 'piece', max_parallel: window, ...(failFast ? { fail_fast: true } : {}) } });
  return stringifyYaml({
    apiVersion: 'elanous.dev/graph/v2',
    graph: { id, version: '1.0.0', layer: 'flow', purpose: 'GRAPH-MAP-GENERAL call: map over a dynamic list' },
    entry: filtered ? 'decompose' : RUN_PIECES,
    nodes,
    edges: [
      ...(filtered ? [{ from: 'decompose', to: RUN_PIECES }] : []),
      { from: RUN_PIECES, on: 'outcome', map: { done: DONE, failed: FAILED } },
    ],
    terminal: [DONE, FAILED],
  });
}

interface MapRecordOut {
  readonly outcome: string;
  readonly result?: { readonly items: Array<{ piece: string }> };
  readonly evidence?: { readonly maxConcurrentObserved: number; readonly children: Array<{ status: string }> };
  readonly error?: string;
}

async function runCallMap(ctx: SimWorldScenarioContext, tag: string, input: unknown, over: string, window: number,
  filtered: boolean, failOn?: string): Promise<{ status: string; record?: MapRecordOut; starts: number[] }> {
  const starts: number[] = [];
  const pieceWork = async (inp: { piece?: unknown; mapIndex?: number }) => {
    starts.push(Number(inp.mapIndex));
    await new Promise<void>(resolve => setImmediate(resolve));
    return inp.piece === failOn
      ? { ok: true, outcome: 'fail', result: { piece: '' }, evidence: { failed: true } }
      : { ok: true, outcome: 'ok', result: { piece: pieceOf(inp.piece) }, evidence: { index: inp.mapIndex } };
  };
  if (ctx.engine === 'graph') {
    const root = join(ctx.universeRoot, `call-${ctx.seed}-${tag}`);
    writePieceUnit(root);
    const flowPath = join(root, 'graphs', `${tag}.yaml`);
    writeFileSync(flowPath, flowYaml(`gmap-${tag}`, over, window, filtered, failOn !== undefined));
    const handlers: InProcessHandlerRegistry = { 'piece-work': async context => pieceWork(context.input as { piece?: unknown; mapIndex?: number }) };
    const run = await runGraph(flowPath, { quiet: true, input, deps: { root: join(root, 'state'), inProcessHandlers: handlers } });
    const record = run.nodes.find(node => node.nodeId === RUN_PIECES);
    return { status: run.status === 'done' ? String(run.path.at(-1)) : run.status, ...(record ? { record: JSON.parse(String(record.output)) as MapRecordOut } : {}), starts };
  }
  // legacy: the map executor alone over the same dynamic list
  const items = filtered ? (input as { items: string[] }).items.filter(item => item !== '') : undefined;
  const map = await executeMapChildRuns({
    spec: { over: filtered ? '$decompose.result' : over, as: 'piece', maxParallel: window, call: `${PIECE_UNIT}@^1`, ...(failOn !== undefined ? { failFast: true } : {}) },
    parentRunId: `sim-${tag}`, nodeId: RUN_PIECES, outputs: filtered ? { decompose: { result: items } } : {}, graphInput: input,
    launchChild: async req => {
      const res = await pieceWork({ piece: req.item, mapIndex: req.index });
      return res.outcome === 'ok'
        ? { childRunId: `c-${req.index}`, ok: true, outcome: DONE, result: res.result }
        : { childRunId: `c-${req.index}`, ok: false, outcome: FAILED, error: 'piece failed' };
    },
  });
  return {
    status: map.ok ? DONE : FAILED,
    record: { outcome: map.outcome, result: { items: map.items as Array<{ piece: string }> }, evidence: { maxConcurrentObserved: map.maxConcurrentObserved, children: [...map.children] } },
    starts,
  };
}

async function runCallDynamic(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { raw, kept } = dynamicItems(ctx.seed);
  const original = kept.map(pieceOf); // the plain in-order loop
  const rows: unknown[] = [];
  const cases = [
    { tag: 'input-list', input: { items: kept }, over: '$input.items', filtered: false, want: original },
    { tag: 'filtered-list', input: { items: raw }, over: '$decompose.result', filtered: true, want: original },
  ];
  for (const c of cases) {
    for (const window of WINDOWS) {
      const got = await runCallMap(ctx, `${c.tag}-w${window}`, c.input, c.over, window, c.filtered);
      const pieces = got.record?.result?.items.map(item => item.piece);
      if (got.status !== DONE) return fail('call-map-status', { case: c.tag, window, status: got.status, record: got.record });
      if (!same(pieces, c.want)) return fail('call-map-order', { case: c.tag, window, pieces, want: c.want });
      const peak = got.record?.evidence?.maxConcurrentObserved;
      if (peak !== expectedPeak(window, kept.length)) return fail('call-map-window', { case: c.tag, window, peak });
      if (window === 1 && !same(got.starts, kept.map((_unused, index) => index))) return fail('call-map-sequential', { case: c.tag, starts: got.starts });
      rows.push({ case: c.tag, window, items: kept.length, pieces, maxConcurrent: peak, ...(window === 1 ? { starts: got.starts } : {}) });
    }
  }
  // Sequential fail_fast on a call: map — stops after the failing item, the rest are never launched.
  const failAt = ctx.seed % kept.length;
  const stopped = await runCallMap(ctx, 'fail-fast-w1', { items: kept }, '$input.items', 1, false, kept[failAt]);
  const statuses = stopped.record?.evidence?.children.map(child => child.status);
  const wantStatuses = kept.map((_unused, index) => (index < failAt ? 'done' : index === failAt ? FAILED : 'cancelled'));
  if (stopped.status !== FAILED || !same(statuses, wantStatuses) || !same(stopped.starts, kept.slice(0, failAt + 1).map((_unused, index) => index))) {
    return fail('call-map-fail-fast', { status: stopped.status, statuses, starts: stopped.starts, wantStatuses });
  }
  rows.push({ case: 'fail-fast', window: 1, failAt, statuses });
  ctx.recorder.event('graph-map:call-dynamic', { engine: ctx.engine, seed: ctx.seed, rows });
  return { ok: true };
}

// ── GRAPH-MAP-FAIL ────────────────────────────────────────────────────────────────────────────────────────────────
const FAIL_VALUES = ['a', 'b', 'c', 'd'] as const;

async function runFailPath(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const failItem = FAIL_VALUES[ctx.seed % FAIL_VALUES.length]!;
  const failAt = FAIL_VALUES.indexOf(failItem);
  const body = 'cmd $item';
  const failBody = `cmd ${failItem}`;
  const items = JSON.stringify(FAIL_VALUES);
  const rows: unknown[] = [];
  for (const mode of ['exit', 'throw'] as const) {
    const wantError = mode === 'exit' ? `iteration[${failAt}] exit 7: boom` : `iteration[${failAt}] failed: runner crashed`;
    const wantOutput = FAIL_VALUES.slice(0, failAt).map(value => `cmd ${value}`);
    const bashOpts = mode === 'exit' ? { failBody } : { throwBody: failBody };
    for (const window of WINDOWS) {
      const root = join(ctx.universeRoot, `fail-${ctx.engine}-${ctx.seed}-${mode}-w${window}`);
      mkdirSync(root, { recursive: true });
      const node = iterationNode(items, body, window);
      const original = await runOriginal(node, '', {}, fakeDeps(newProbe(), bashOpts), root);
      const probe = newProbe();
      const deps = fakeDeps(probe, bashOpts);
      let mapped: NodeOutput | undefined;
      if (ctx.engine === 'graph') {
        // A downstream node must not run after the unhandled iteration failure.
        const after = { id: AFTER, bash: 'echo after', depends_on: [LOOP] } as DagNode;
        const lowered = await runLowered(root, workflowNodes({ items, body }, window, [after]), '', deps);
        if (lowered.run.ok || lowered.run.outputs[AFTER] !== undefined || probe.calls.includes('echo after')) {
          return fail('fail-not-closed', { mode, window, ok: lowered.run.ok, after: lowered.run.outputs[AFTER] });
        }
        mapped = lowered.run.outputs[LOOP];
      } else {
        mapped = (await runMapExecutor(node, '', {}, deps, root, window)).out;
      }
      const want = { ok: false, output: wantOutput, error: wantError };
      if (!same(comparable(original), want)) return fail('original-oracle', { mode, window, original: comparable(original), want });
      if (!same(comparable(mapped), want)) return fail('fail-differs', { mode, window, map: comparable(mapped), want });
      // Fail-fast: sequential launches exactly the prefix + the failing item, in order; a window never overlaps more.
      const wantCalls = FAIL_VALUES.slice(0, failAt + 1).map(value => `cmd ${value}`);
      if (window === 1 ? !same(probe.calls, wantCalls) : (probe.peak > window || !wantCalls.every(call => probe.calls.includes(call)))) {
        return fail('fail-fast-launches', { mode, window, calls: probe.calls, peak: probe.peak });
      }
      rows.push({ mode, window, failAt, output: wantOutput, error: wantError, ...(window === 1 ? { calls: probe.calls } : {}) });
    }
  }
  // Node execution error: the map source is not a list → the map node fails closed with the source error.
  const notList = { items: 'not-a-list' };
  const wantSource = 'map-child-runs source is not an array: $input.items';
  let execError: string | undefined;
  if (ctx.engine === 'graph') {
    const root = join(ctx.universeRoot, `fail-exec-${ctx.seed}`);
    writePieceUnit(root);
    const flowPath = join(root, 'graphs', 'exec-error.yaml');
    writeFileSync(flowPath, flowYaml('gmap-exec-error', '$input.items', 1, false, false));
    const run = await runGraph(flowPath, { quiet: true, input: notList, deps: { root: join(root, 'state'),
      inProcessHandlers: { 'piece-work': async () => ({ ok: true, outcome: 'ok', result: {}, evidence: {} }) } } });
    const record = run.nodes.find(node => node.nodeId === RUN_PIECES);
    if (record?.ok !== false || run.path.at(-1) === DONE) return fail('exec-error-not-closed', { path: run.path, status: run.status });
    execError = (JSON.parse(String(record.output)) as { error?: string }).error;
  } else {
    try { resolveMapChildItems('$input.items', {}, notList); } catch (error) { execError = error instanceof Error ? error.message : String(error); }
  }
  if (execError !== wantSource) return fail('exec-error-text', { execError, wantSource });
  rows.push({ mode: 'exec-error', error: execError });
  ctx.recorder.event('graph-map:fail', { engine: ctx.engine, seed: ctx.seed, failItem, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRAPH-MAP-WF-ITERATION',
    title: 'every workflow iteration sample lowers to a graph map: same order + output as the v1 executor at max_parallel 1 and 2',
    run: runWfIteration,
  },
  {
    id: 'GRAPH-MAP-CALL-DYNAMIC',
    title: 'call: unit map over dynamic lists ($input · filtered $node.result) matches the in-order loop at max_parallel 1 and 2 · fail_fast stops',
    run: runCallDynamic,
  },
  {
    id: 'GRAPH-MAP-FAIL',
    title: 'a failing item (exit · thrown) gives the v1 fail-fast output and error through the map · a non-list source fails closed',
    run: runFailPath,
  },
];
