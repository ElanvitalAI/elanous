import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { runArgSupervisorTick, type ArgMutationState } from '../../../graph-runner/arg-supervisor.js';
import type { ArgNodeAdjustment } from '../../../graph-runner/arg-node-adjustment.js';
import { runArgVariantAb, type ArgVariantAbReceipt } from '../../../graph-runner/arg-variant-ab.js';
import { runGraph } from '../../../graph-runner/runner.js';

// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, windows, inherited-fd): n/a;
// all scenes execute in-process graph handlers inside ctx.universeRoot with synthetic events.
type TrialFactory = NonNullable<Parameters<typeof runArgSupervisorTick>[0]['variantAb']>['createTrialHandlers'];
function setupWorld(root: string, seed: number) {
  const loop = join(root, 'loop'), release = resolve(import.meta.dir, '../../../../graphs/release');
  mkdirSync(loop, { recursive: true });
  for (const name of ['supervisor.yaml', 'recipes.yaml']) copyFileSync(join(release, 'rla', name), join(loop, name));
  for (const name of ['release-edge-vocabulary.yaml', 'macrophage-subscriber.yaml']) copyFileSync(join(release, name), join(root, name));
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const target = join(root, 'work.yaml'), loopPath = join(loop, 'loop.yaml');
  writeFileSync(loopPath, [
    "apiVersion: elanous.dev/loop/v1", "id: 'loop:work-watch@1'",
    "card: { title: Work supervisor, supervises: [work], role: primary, extensions: [elanous.dev/arg] }",
    "authority: [reroute, add-node, repair, hitl]", "policy: { scope: run, approval: { resultType: input_required } }",
    "knowledgePacks: [../release-edge-vocabulary.yaml, ../macrophage-subscriber.yaml]",
    "templateMemory: { graph: ../work.yaml }", "graph: ./supervisor.yaml",
  ].join('\n'));
  writeFileSync(target, [
    "graph_id: work", "version: 1", "entry_node: dispatch", "terminal_nodes: [done]",
    "supervisors: [{ ref: 'loop:work-watch@1', role: primary, scope: run, authority: [reroute, add-node, repair, hitl], requires: [elanous.dev/arg] }]",
    "nodes:",
    "  - { node_id: dispatch, kind: gate, recipe: 'handler:dispatch', max_visits: 1 }",
    "  - { node_id: slow, kind: gate, recipe: 'handler:slow', max_visits: 1 }",
    "  - { node_id: batch, kind: gate, recipe: 'handler:batch', max_visits: 1 }",
    "  - { node_id: cycle, kind: gate, recipe: none, max_visits: 1 }",
    "  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }",
    "edges:",
    "  - { from: dispatch, on: outcome, map: { ok: slow } }",
    "  - { from: slow, on: outcome, map: { ok: done } }",
    "  - { from: batch, on: outcome, map: { ok: done } }",
    "  - { from: cycle, on: outcome, map: { ok: dispatch } }",
  ].join('\n'));
  const effect: ArgNodeAdjustment = { kind: 'clone-node', nodeId: `extra-worker-${seed}`, sourceNodeId: 'batch',
    from: 'dispatch', on: 'ok', previousTo: 'slow', rationale: 'Compare cloned batch route against baseline slow route' };
  const readLedger = () => readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
  return { target, loopPath, effect, readLedger };
}

async function runSupervisedAb(root: string, seed: number, event: string, createTrialHandlers: TrialFactory, policyPath?: string) {
  const { target, loopPath, effect, readLedger } = setupWorld(root, seed);
  const okStep = () => ({ ok: true, outcome: 'ok' });
  const paused = await runGraph(target, { deps: { root, inProcessHandlers: { dispatch: () => ({ ok: false, outcome: 'fail' }), slow: okStep, batch: okStep } }, quiet: true });
  assert.equal(paused.status, 'failed');
  const mutableState: ArgMutationState = { graphRevision: 1, effectiveCap: 2 };
  const ok = (evidence: string) => () => ({ outcome: 'ok' as const, evidence });
  const tick = await runArgSupervisorTick({
    root, loopPath, targetGraphId: 'work', targetRunId: paused.runId, gateEventId: event,
    graphRevision: 1, operation: 'add-node', mutableState, eventTriggerRoot: root,
    variantAb: { trials: [seed, seed + 1], ...(policyPath ? { policyPath } : {}), createTrialHandlers },
    ports: {
      observe: ok('Synthetic queue bottleneck'), propose: () => ({ outcome: 'ok', evidence: 'Propose batch clone variant', effect }),
      validate: ok('Variant authorized'), verify: ok('unused when variantAb is active'),
      persist: () => { const saved = JSON.parse(readFileSync(paused.statePath, 'utf8')); writeFileSync(paused.statePath, JSON.stringify({ ...saved, ...mutableState })); },
    },
  });
  const abRow = readLedger().find(row => row.gateEventId === event && row.verb === 'ab-compare')!;
  assert.ok(abRow && existsSync(String(abRow.receiptPath)));
  return { tick, mutableState, effect, receipt: JSON.parse(readFileSync(String(abRow.receiptPath), 'utf8')) as ArgVariantAbReceipt };
}

const okHandlers = (slowFactor: number, batchFactor: number): TrialFactory => ({ seed }) => {
  let count = 0;
  return { handlers: { dispatch: () => ({ ok: true, outcome: 'ok' }),
    slow: () => { count += seed * slowFactor; return { ok: true, outcome: 'ok' }; },
    batch: () => { count += seed * batchFactor; return { ok: true, outcome: 'ok' }; } }, readThroughput: () => count };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF',
    title: 'Paired ARG variant A/B promotes a faster variant and rolls back a tie',
    async run(ctx) {
      const seed = ctx.seed || 1;
      const win = await runSupervisedAb(join(ctx.universeRoot, 'win'), seed, 'ab-win', okHandlers(1, 2));
      assert.deepEqual([win.receipt.schema, win.receipt.verdict, win.receipt.promote, win.receipt.comparison.throughputRatio], ['arg-variant-ab@1', 'b-better', true, 2]);
      assert.ok(win.receipt.baseline.every(r => r.path.includes('slow') && !r.path.includes(win.effect.nodeId)));
      assert.ok(win.receipt.candidate.every(r => r.path.includes(win.effect.nodeId) && !r.path.includes('slow')));
      assert.deepEqual([win.tick.graphRun.path.at(-1), win.mutableState.graphRevision, win.mutableState.adaptiveNodeAdjustments], ['done', 2, [win.effect]]);
      const tie = await runSupervisedAb(join(ctx.universeRoot, 'tie'), seed, 'ab-tie', okHandlers(1, 1));
      assert.deepEqual([tie.receipt.verdict, tie.receipt.promote, tie.mutableState.graphRevision, tie.mutableState.adaptiveNodeAdjustments], ['tie', false, 1, []]);
      assert.ok(tie.tick.graphRun.path.includes('rollback'));
      ctx.recorder.event('arg.variant.ab', { win: win.receipt.verdict, tie: tie.receipt.verdict, ratio: win.receipt.comparison.throughputRatio });
      return { ok: true };
    },
  },
  {
    id: 'GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF-REGRESSION-ROLLBACK',
    title: 'Candidate variant failure on a passing baseline trial triggers b-regressed and rollback',
    async run(ctx) {
      const seed = ctx.seed || 1;
      const reg = await runSupervisedAb(ctx.universeRoot, seed, 'ab-regress', ({ side, seed: s }) => {
        let count = 0;
        return { handlers: { dispatch: () => ({ ok: true, outcome: 'ok' }), slow: () => { count += s; return { ok: true, outcome: 'ok' }; },
          batch: () => side === 'b' ? { ok: false, outcome: 'fail' } : { ok: true, outcome: 'ok' } }, readThroughput: () => count };
      });
      assert.deepEqual([reg.receipt.verdict, reg.receipt.promote, reg.receipt.comparison.bNewFailures], ['b-regressed', false, [seed, seed + 1]]);
      assert.ok(reg.tick.graphRun.path.includes('rollback'));
      assert.deepEqual([reg.mutableState.graphRevision, reg.mutableState.adaptiveNodeAdjustments], [1, []]);
      ctx.recorder.event('arg.variant.ab', { verdict: reg.receipt.verdict, bNewFailures: reg.receipt.comparison.bNewFailures });
      return { ok: true };
    },
  },
  {
    id: 'GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF-TIMEOUT',
    title: 'Candidate trial exceeding policy timeout aborts cleanly and rolls back',
    async run(ctx) {
      const seed = ctx.seed || 1, shortPolicy = join(ctx.universeRoot, 'short-ab-policy.yaml');
      writeFileSync(shortPolicy, 'max_added_nodes: 1\nverify_window_ms: 1200000\nab:\n  min_trials: 1\n  max_trials: 5\n  tie_band: 0.1\n  min_throughput_ratio: 1.1\n  trial_timeout_ms: 40\n');
      let aborted = 0;
      const res = await runSupervisedAb(ctx.universeRoot, seed, 'ab-timeout', ({ side, seed: s, signal }) => {
        let count = 0;
        return { handlers: { dispatch: () => ({ ok: true, outcome: 'ok' }), slow: () => { count += s; return { ok: true, outcome: 'ok' }; },
          batch: () => new Promise(done => { if (side !== 'b') { done({ ok: true, outcome: 'ok' }); return; }
            signal.addEventListener('abort', () => { aborted += 1; done({ ok: false, outcome: 'fail' }); }, { once: true }); }) }, readThroughput: () => count };
      }, shortPolicy);
      assert.deepEqual([res.receipt.verdict, res.receipt.promote, res.mutableState.graphRevision], ['b-regressed', false, 1]);
      assert.ok(aborted >= 2 && res.receipt.candidate.every(r => r.status === 'timeout' && !r.ok) && res.tick.graphRun.path.includes('rollback'));
      ctx.recorder.event('arg.variant.ab', { verdict: res.receipt.verdict, aborted });
      return { ok: true };
    },
  },
  {
    id: 'GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF-INVALID-INPUT',
    title: 'Empty trials, oversized trial sets, and cycle edits fail closed before running',
    async run(ctx) {
      const { target, effect, readLedger } = setupWorld(ctx.universeRoot, ctx.seed || 1);
      let calls = 0;
      const createTrialHandlers = () => ({ handlers: { dispatch: () => { calls += 1; return { ok: true, outcome: 'ok' }; } }, readThroughput: () => 1 });
      const results = [
        await runArgVariantAb({ root: ctx.universeRoot, targetGraphPath: target, edits: [effect], trials: [], createTrialHandlers }),
        await runArgVariantAb({ root: ctx.universeRoot, targetGraphPath: target, edits: [effect], trials: [1, 2, 3, 4, 5, 6], createTrialHandlers }),
        await runArgVariantAb({ root: ctx.universeRoot, targetGraphPath: target, edits: [{ ...effect, sourceNodeId: 'cycle' }], trials: [1], createTrialHandlers }),
      ];
      for (const r of results) assert.deepEqual([r.receipt.verdict, r.receipt.promote, r.receipt.baseline.length + r.receipt.candidate.length], ['invalid', false, 0]);
      assert.equal(calls, 0);
      assert.equal(readLedger().filter(row => row.verb === 'ab-compare' && row.verdict === 'invalid').length, 3);
      ctx.recorder.event('arg.variant.ab', { invalidCount: 3, calls });
      return { ok: true };
    },
  },
];
