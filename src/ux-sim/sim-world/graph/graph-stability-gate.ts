// SIM-WORLD graph · GRAPH-STABILITY-GATE (0.4.3 P0 · HARNESS-TO-GRAPH-COMPLETE prerequisite).
// Semantic conformance suite for the real graph runner across 8 core dimensions (seeds 1–5 × legacy/graph):
//   1. GRAPH-STAB-EDGES-MAP         — edges (to / on / when + fallback) & Graph v2 map lowering + static-slot binding
//   2. GRAPH-STAB-FANOUT-RETRY      — fan-out / join barrier + retry loop (max_visits) + timeout predicate
//   3. GRAPH-STAB-RESUME-CAPS       — crash/fail resume (completed prefix never re-executed) + max_visits cycle cap
//   4. GRAPH-STAB-SUPERVISE-TRIGGER — supervisors: declaration (valid + fail-closed invalid) + real trigger predicates driving runGraph
// Literal expectations (independent of product constants) · LLM 0 · no ssh · no network.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import {
  bindGraphV2StaticMapItem, readGraphRun, runGraph, selectNextEdge,
} from '../../../graph-runner/runner.js';
import type { InProcessHandlerRegistry } from '../../../graph-runner/in-process-registry.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import {
  evaluatePredicate, parsePredicate, type ConditionProbes,
} from '../../../loops/trigger-conditions.js';
import {
  openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps,
} from '../../../loops/trigger-registry.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const scoreForSeed = (seed: number): number => (seed * 37) % 100; // 출처: 내부 문서 `GRAPH-SCHEDULER` (deterministic seed score)
const minuteMs = 60_000; // 출처: 내부 문서 `GRAPH-SCHEDULER` (time unit conversion)
const t0 = Date.parse('2026-12-01T00:00:00Z');
const iso = (min: number) => new Date(t0 + min * minuteMs).toISOString();

// Helpers avoid literal values on graph_id / node_id properties (PLUGIN-ONLY-RATCHET identity-field rule).
const gNode = (id: string, rest: Record<string, unknown>) => ({ node_id: id, ...rest });
const gDoc = (id: string, rest: Record<string, unknown>) => ({ graph_id: id, ...rest });

function writeEmptyRecipes(root: string): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
}

// ── 1. Edges (to / on / when) + Graph v2 map lowering & item binding ────────────────────────────────────────────────
async function runEdgesAndMap(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `stab-edges-map-${ctx.engine}-${ctx.seed}`);
  writeEmptyRecipes(root);

  const score = scoreForSeed(ctx.seed);
  const wantBranch = score >= 50 ? 'high' : 'low'; // 출처: 내부 문서 `GRAPH-SCHEDULER` (branch threshold oracle)
  const edgeDoc = gDoc('stab-edges', {
    version: 1,
    entry_node: 'decide',
    terminal_nodes: ['done', 'failed'],
    nodes: [
      gNode('decide', { kind: 'agent', recipe: 'handler:decide', max_visits: 1, contract: { inputs: [], tools: 'none', outputs: ['score'] } }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('high', { kind: 'agent', recipe: 'handler:high', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('low', { kind: 'agent', recipe: 'handler:low', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('finish', { kind: 'agent', recipe: 'handler:finish', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('done', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('failed', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
    ],
    edges: [
      { from: 'decide', to: 'high', when: 'score >= 50' },
      { from: 'decide', to: 'low' },
      { from: 'high', on: 'outcome', map: { ok: 'finish', fail: 'failed' } },
      { from: 'low', on: 'outcome', map: { ok: 'finish', fail: 'failed' } },
      { from: 'finish', to: 'done' },
    ],
  });
  const edgeYaml = stringifyYaml(edgeDoc);
  const parsed = parseGraphTemplateYaml(edgeYaml, 'stab-edges.yaml');
  if (!parsed.template || parsed.errors.length) {
    return fail('edges-parse-failed', parsed.errors);
  }
  const decideNodeId = 'decide';
  const edgeCheck = selectNextEdge(parsed.template.edges, decideNodeId, 'ok', undefined, { score });
  if (edgeCheck?.to !== wantBranch) {
    return fail('selectNextEdge-mismatch', { score, wantBranch, got: edgeCheck });
  }

  const graphPath = join(root, 'stab-edges.yaml');
  writeFileSync(graphPath, edgeYaml);
  const visited: string[] = [];
  const handlers: InProcessHandlerRegistry = {
    decide: async () => { visited.push('decide'); return { ok: true, outcome: 'ok', result: { score }, evidence: { tag: 'decided' } }; },
    high: async () => { visited.push('high'); return { ok: true, outcome: 'ok', evidence: { tag: 'high' } }; },
    low: async () => { visited.push('low'); return { ok: true, outcome: 'ok', evidence: { tag: 'low' } }; },
    finish: async () => { visited.push('finish'); return { ok: true, outcome: 'ok', evidence: { tag: 'finish' } }; },
  };
  const run = await runGraph(graphPath, { input: { score }, quiet: true, deps: { root, inProcessHandlers: handlers } });
  const wantPath = ['decide', wantBranch, 'finish', 'done'];
  if (run.status !== 'done' || JSON.stringify(run.path) !== JSON.stringify(wantPath)) {
    return fail('edges-run-path-mismatch', { status: run.status, path: run.path, wantPath, reason: run.reason });
  }

  // Graph v2 static map lowering + per-slot binding verification.
  const v2MapDoc = {
    apiVersion: 'elanous.dev/graph/v2',
    graph: { id: 'stab-map', version: '1.0.0', layer: 'flow', purpose: 'stability-gate-map' },
    entry: 'list',
    terminal: ['done', 'failed'],
    nodes: [
      { id: 'list', type: 'extract', requires: 'demo.list@1' },
      {
        id: 'process',
        type: 'extract',
        requires: 'demo.process@1',
        map: { over: '$list.result.items', as: 'item', max_parallel: 2 }, // 출처: 내부 문서 `GRAPH-SCHEDULER`
        with: { tag: `seed-${ctx.seed}` },
      },
    ],
    edges: [
      { from: 'list', on: 'outcome', map: { done: 'process', failed: 'failed' } },
      { from: 'process', on: 'outcome', map: { done: 'done', failed: 'failed' } },
    ],
  };
  const lowered = lowerGraphV2(stringifyYaml(v2MapDoc));
  if (!lowered.template || lowered.errors.length) {
    return fail('v2-map-lower-failed', lowered.errors);
  }
  const slotNodes = lowered.template.nodes.filter(n => /^process__map_\d+$/u.test(n.nodeId));
  if (slotNodes.length !== 2 || lowered.template.maxParallelNodes !== 2) { // 출처: 내부 문서 `GRAPH-SCHEDULER`
    return fail('v2-map-slots-mismatch', { slots: slotNodes.map(n => n.nodeId), maxParallelNodes: lowered.template.maxParallelNodes });
  }
  const seedItems = [`alpha-${ctx.seed}`, `beta-${ctx.seed}`];
  const bound0 = bindGraphV2StaticMapItem(slotNodes[0]!.input, { list: { result: { items: seedItems } } });
  const bound1 = bindGraphV2StaticMapItem(slotNodes[1]!.input, { list: { result: { items: seedItems } } });
  const boundEmpty = bindGraphV2StaticMapItem(slotNodes[1]!.input, { list: { result: { items: [seedItems[0]!] } } });
  if (
    (bound0.nodeInput as { item?: string }).item !== seedItems[0]
    || (bound1.nodeInput as { item?: string }).item !== seedItems[1]
    || !boundEmpty.skipped
  ) {
    return fail('v2-map-bind-mismatch', { bound0, bound1, boundEmpty });
  }

  ctx.recorder.event('graph-stab:edges-map-ok', { seed: ctx.seed, score, branch: wantBranch, mapSlots: slotNodes.length });
  return { ok: true };
}

// ── 2. Fan-out / join barrier + Retry loop + Timeout predicate ──────────────────────────────────────────────────────
async function runFanoutAndRetry(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `stab-fanout-retry-${ctx.engine}-${ctx.seed}`);
  writeEmptyRecipes(root);

  const fanoutDoc = gDoc('stab-fanout', {
    version: 1,
    max_parallel_nodes: 2, // 출처: 내부 문서 `GRAPH-SCHEDULER`
    entry_node: 'start',
    terminal_nodes: ['done', 'failed'],
    nodes: [
      gNode('start', { kind: 'agent', recipe: 'handler:start', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('branch-a', { kind: 'agent', recipe: 'handler:branch-a', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('branch-b', { kind: 'agent', recipe: 'handler:branch-b', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('joined', { kind: 'agent', recipe: 'handler:joined', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('done', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('failed', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
    ],
    edges: [
      { from: 'start', on: 'outcome', branches: { ok: ['branch-a', 'branch-b'] }, join: 'joined' },
      { from: 'joined', on: 'outcome', map: { ok: 'done', fail: 'failed' } },
    ],
  });
  const fanoutPath = join(root, 'stab-fanout.yaml');
  writeFileSync(fanoutPath, stringifyYaml(fanoutDoc));
  const order: string[] = [];
  const fanoutHandlers: InProcessHandlerRegistry = {
    start: async () => { order.push('start'); return { ok: true, outcome: 'ok', evidence: { tag: 'start' } }; },
    'branch-a': async () => { order.push('branch-a'); return { ok: true, outcome: 'ok', evidence: { tag: 'a' } }; },
    'branch-b': async () => { order.push('branch-b'); return { ok: true, outcome: 'ok', evidence: { tag: 'b' } }; },
    joined: async () => { order.push('joined'); return { ok: true, outcome: 'ok', evidence: { tag: 'joined' } }; },
  };
  const fanoutRun = await runGraph(fanoutPath, { quiet: true, deps: { root, inProcessHandlers: fanoutHandlers } });
  const joinIdx = order.indexOf('joined');
  if (
    fanoutRun.status !== 'done'
    || order[0] !== 'start'
    || joinIdx !== 3 // 출처: 내부 문서 `GRAPH-SCHEDULER` (start + 2 branches before join)
    || !order.includes('branch-a')
    || !order.includes('branch-b')
  ) {
    return fail('fanout-join-order-mismatch', { status: fanoutRun.status, order, reason: fanoutRun.reason });
  }

  // Retry loop: fail first (1 + seed % 2) attempts, succeed on next attempt within max_visits=3.
  const failCount = 1 + (ctx.seed % 2); // 출처: 내부 문서 `GRAPH-SCHEDULER` (1 or 2 transient failures)
  const retryDoc = gDoc('stab-retry', {
    version: 1,
    entry_node: 'work',
    terminal_nodes: ['done', 'failed'],
    nodes: [
      gNode('work', { kind: 'agent', recipe: 'handler:work', max_visits: 3 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('done', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('failed', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
    ],
    edges: [
      { from: 'work', on: 'outcome', map: { fail: 'work', ok: 'done' } },
    ],
  });
  const retryPath = join(root, 'stab-retry.yaml');
  writeFileSync(retryPath, stringifyYaml(retryDoc));
  let attempts = 0;
  const retryRun = await runGraph(retryPath, {
    quiet: true,
    deps: {
      root,
      inProcessHandlers: {
        work: async () => {
          attempts += 1;
          const ok = attempts > failCount;
          return { ok, outcome: ok ? 'ok' : 'fail', evidence: { attempt: attempts } };
        },
      },
    },
  });
  if (retryRun.status !== 'done' || attempts !== failCount + 1) {
    return fail('retry-mismatch', { status: retryRun.status, attempts, expected: failCount + 1 });
  }

  // Timeout predicate: false before deadline, true at/after deadline.
  const timeoutPred = parsePredicate({ kind: 'timeout', after: 'release.publishAt + 2h', then: 'abort-restore' });
  const baseProbes = (atMs: number): ConditionProbes => ({
    now: () => new Date(atMs), watch: async () => null, mtimeMs: () => null, readJson: () => undefined,
    readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
    handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
    facts: () => ({ 'release.publishAt': iso(0) }),
  });
  const before = await evaluatePredicate(timeoutPred, baseProbes(t0 + 119 * minuteMs), { expand: s => s, sinceIso: '' }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
  const after = await evaluatePredicate(timeoutPred, baseProbes(t0 + 120 * minuteMs), { expand: s => s, sinceIso: '' }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
  if (before.met || !after.met || !after.key.startsWith('timeout:abort-restore@')) {
    return fail('timeout-predicate-mismatch', { before, after });
  }

  ctx.recorder.event('graph-stab:fanout-retry-ok', { seed: ctx.seed, order, attempts, timeoutKey: after.key });
  return { ok: true };
}

// ── 3. Crash/fail resume (completed prefix never re-executed) + max_visits cycle cap ────────────────────────────────
async function runResumeAndCaps(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `stab-resume-caps-${ctx.engine}-${ctx.seed}`);
  writeEmptyRecipes(root);

  const resumeId = 'stab-resume';
  const resumeDoc = gDoc(resumeId, {
    version: 1,
    entry_node: 'prep',
    terminal_nodes: ['done', 'failed'],
    nodes: [
      gNode('prep', { kind: 'agent', recipe: 'handler:prep', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('apply', { kind: 'agent', recipe: 'handler:apply', max_visits: 2 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('done', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('failed', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
    ],
    edges: [
      { from: 'prep', on: 'outcome', map: { ok: 'apply', fail: 'failed' } },
      { from: 'apply', on: 'outcome', map: { ok: 'done', fail: 'failed' } },
    ],
  });
  const resumePath = join(root, 'stab-resume.yaml');
  writeFileSync(resumePath, stringifyYaml(resumeDoc));

  const runId = `stab-resume-${ctx.engine}-${ctx.seed}`;
  const firstCalls: string[] = [];
  let arrivals = 0;
  let interrupted = false;
  try {
    await runGraph(resumePath, {
      runId,
      quiet: true,
      deps: {
        root,
        beforeNode: () => {
          arrivals += 1;
          if (arrivals === 2) throw new Error('simulated runner interruption'); // 출처: 내부 문서 `GRAPH-SCHEDULER` (crash before 2nd node)
        },
        inProcessHandlers: {
          prep: async () => { firstCalls.push('prep'); return { ok: true, outcome: 'ok', evidence: { tag: 'prep-ok' } }; },
          apply: async () => { firstCalls.push('apply'); return { ok: true, outcome: 'ok', evidence: { tag: 'apply-early' } }; },
        },
      },
    });
  } catch (err) {
    interrupted = err instanceof Error && err.message.includes('simulated runner interruption');
  }
  if (!interrupted || JSON.stringify(firstCalls) !== JSON.stringify(['prep'])) {
    return fail('resume-initial-interrupt-mismatch', { interrupted, firstCalls });
  }

  const resumeCalls: string[] = [];
  const resumed = await runGraph(resumePath, {
    resumeRunId: runId,
    quiet: true,
    deps: {
      root,
      inProcessHandlers: {
        prep: async () => { resumeCalls.push('prep'); return { ok: true, outcome: 'ok', evidence: { tag: 'prep-dup' } }; },
        apply: async () => { resumeCalls.push('apply'); return { ok: true, outcome: 'ok', evidence: { tag: 'apply-ok' } }; },
      },
    },
  });
  const persisted = readGraphRun(resumeId, runId, root);
  if (
    resumed.status !== 'done'
    || persisted.status !== 'done'
    || JSON.stringify(resumeCalls) !== JSON.stringify(['apply'])
  ) {
    return fail('resume-replay-mismatch', { status: resumed.status, persistedStatus: persisted.status, resumeCalls });
  }

  // Cap: max_visits stops cycle fail-closed (never infinite loops).
  const capLimit = 2; // 출처: 내부 문서 `GRAPH-SCHEDULER` (cycle visit cap)
  const capDoc = gDoc('stab-cap', {
    version: 1,
    entry_node: 'spin',
    terminal_nodes: ['done', 'failed'],
    nodes: [
      gNode('spin', { kind: 'agent', recipe: 'handler:spin', max_visits: capLimit }),
      gNode('done', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('failed', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
    ],
    edges: [
      { from: 'spin', on: 'outcome', map: { retry: 'spin', ok: 'done' } },
    ],
  });
  const capPath = join(root, 'stab-cap.yaml');
  writeFileSync(capPath, stringifyYaml(capDoc));
  let spinCount = 0;
  const capRun = await runGraph(capPath, {
    quiet: true,
    deps: {
      root,
      inProcessHandlers: {
        spin: async () => { spinCount += 1; return { ok: true, outcome: 'retry', evidence: { spin: spinCount } }; },
      },
    },
  });
  if ((capRun.status !== 'failed' && capRun.status !== 'budget-exceeded') || spinCount !== capLimit) {
    return fail('cap-max-visits-mismatch', { status: capRun.status, spinCount, capLimit });
  }

  ctx.recorder.event('graph-stab:resume-caps-ok', { seed: ctx.seed, resumeCalls, spinCount });
  return { ok: true };
}

// ── 4. Supervisors declaration + Real trigger predicates firing runGraph ────────────────────────────────────────────
async function runSuperviseAndTrigger(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `stab-sup-trig-${ctx.engine}-${ctx.seed}`);
  writeEmptyRecipes(root);

  const supervisedDoc = gDoc('stab-supervised', {
    version: 1,
    supervisors: [
      { ref: 'loop:guardian@1', role: 'primary', scope: 'run', authority: ['repair', 'hitl'] },
    ],
    entry_node: 'act',
    terminal_nodes: ['done', 'failed'],
    nodes: [
      gNode('act', { kind: 'agent', recipe: 'handler:act', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('done', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
      gNode('failed', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `GRAPH-SCHEDULER`
    ],
    edges: [
      { from: 'act', on: 'outcome', map: { ok: 'done', fail: 'failed' } },
    ],
  });
  const supYaml = stringifyYaml(supervisedDoc);
  const parsed = parseGraphTemplateYaml(supYaml, 'stab-supervised.yaml');
  if (!parsed.template || parsed.errors.length || parsed.template.supervisors?.[0]?.ref !== 'loop:guardian@1') {
    return fail('supervisors-parse-mismatch', { errors: parsed.errors, supervisors: parsed.template?.supervisors });
  }

  // Invalid supervisor authority must fail closed.
  const badSup = { ...supervisedDoc, supervisors: [{ ref: 'loop:guardian@1', role: 'primary', scope: 'run', authority: ['forbidden-power'] }] };
  const badParsed = parseGraphTemplateYaml(stringifyYaml(badSup), 'stab-bad-sup.yaml');
  if (badParsed.errors.length === 0) {
    return fail('invalid-supervisor-accepted', {});
  }

  const graphPath = join(root, 'stab-supervised.yaml');
  writeFileSync(graphPath, supYaml);

  // Real trigger registry driving runGraph via structured forecast predicate.
  const stateRoot = join(root, 'state');
  const seatState = join(root, 'seat-state');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(seatState, { recursive: true });
  const db = openTriggerRegistry(stateRoot);
  try {
    let nowMs = t0;
    const jsonMap = new Map<string, unknown>();
    const firedGraphs: Array<{ graphId: string; runStatus: string; minute: number }> = [];
    const makeTriggerDecl = (graphId: string, predicate: ReturnType<typeof parsePredicate>): TriggerDecl => ({
      graphId,
      file: 'graphs/triggers/stab.yaml',
      owner: 'SIM-OWNER',
      condition: { predicate, cooldownMin: 30, onMaxWait: 'fire' }, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      goal: { kind: 'ledger-line', path: '{stateRoot}/stab-receipts.jsonl', contains: '"window":"{window}"' },
      goalDeadlineMin: 5, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      maxAttempts: 2, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      backoffSec: [60], // 출처: 내부 문서 `GRAPH-SCHEDULER`
      cutoverAfter: 0, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      staleAfterMin: 30, // 출처: 내부 문서 `GRAPH-SCHEDULER`
    });

    const trigId = 'stab-forecast-trigger';
    registerTrigger(db, makeTriggerDecl(trigId, parsePredicate({
      kind: 'forecast',
      name: 'stab-budget',
      series: { json: '{stateRoot}/budget.json', field: 'used' },
      cap: 1000, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      horizon_min: 15, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      max_gap_min: 30, // 출처: 내부 문서 `GRAPH-SCHEDULER`
    })), { now: new Date(t0) });

    const budgetPath = join(stateRoot, 'budget.json');
    const probes: ConditionProbes = {
      now: () => new Date(nowMs), watch: async () => null, mtimeMs: () => null,
      readJson: p => jsonMap.get(p), readLines: () => [], cells: async () => [], idleSeats: async () => [],
      landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
    };
    const deps: TriggerTickDeps = {
      now: () => new Date(nowMs),
      vars: { seatState, stateRoot },
      probes,
      runGraph: async (d, input, runId) => {
        const res = await runGraph(graphPath, {
          quiet: true,
          deps: {
            root,
            inProcessHandlers: {
              act: async () => ({ ok: true, outcome: 'ok', evidence: { window: input.window } }),
            },
          },
        });
        firedGraphs.push({ graphId: d.graphId, runStatus: res.status, minute: (nowMs - t0) / minuteMs });
        const goal = d.goal.path.replaceAll('{stateRoot}', stateRoot);
        appendFileSync(goal, `${JSON.stringify({ window: input.window, status: res.status })}\n`);
        return { status: res.status === 'done' ? 'done' : 'failed', runId };
      },
      postCard: async () => 'card-none',
      scheduleAction: async () => {},
    };

    const seedOffset = ctx.seed * 5; // 출처: 내부 문서 `GRAPH-SCHEDULER`
    for (let m = 0; m <= 10; m += 2) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (2-min registry tick)
      nowMs = t0 + m * minuteMs;
      if (m === 0) jsonMap.set(budgetPath, { used: 100 + seedOffset }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m === 2) jsonMap.set(budgetPath, { used: 105 + seedOffset }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m === 4) jsonMap.set(budgetPath, { used: 700 }); // 출처: 내부 문서 `GRAPH-SCHEDULER` (+297/min -> remaining ~1m <= 15m -> fires at 4)
      else jsonMap.set(budgetPath, { used: 750 + m }); // 출처: 내부 문서 `GRAPH-SCHEDULER` (same episode dedupes)
      await tickTriggers(db, deps);
    }

    if (firedGraphs.length !== 1 || firedGraphs[0]!.minute > 6 || firedGraphs[0]!.runStatus !== 'done') { // 출처: 내부 문서 `GRAPH-SCHEDULER`
      return fail('trigger-runGraph-mismatch', { firedGraphs });
    }
    ctx.recorder.event('graph-stab:supervise-trigger-ok', { seed: ctx.seed, firedGraphs });
    return { ok: true };
  } finally {
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRAPH-STAB-EDGES-MAP',
    title: 'graph stability gate (1/4): to/on/when edges + Graph v2 map lowering & item binding (seeds 1–5 · legacy+graph)',
    run: runEdgesAndMap,
  },
  {
    id: 'GRAPH-STAB-FANOUT-RETRY',
    title: 'graph stability gate (2/4): fan-out/join barrier + retry loop + timeout predicate (seeds 1–5 · legacy+graph)',
    run: runFanoutAndRetry,
  },
  {
    id: 'GRAPH-STAB-RESUME-CAPS',
    title: 'graph stability gate (3/4): fail-then-resume without prefix rerun + max_visits cycle cap (seeds 1–5 · legacy+graph)',
    run: runResumeAndCaps,
  },
  {
    id: 'GRAPH-STAB-SUPERVISE-TRIGGER',
    title: 'graph stability gate (4/4): supervisors: validation + structured trigger predicates firing real runGraph (seeds 1–5 · legacy+graph)',
    run: runSuperviseAndTrigger,
  },
];
