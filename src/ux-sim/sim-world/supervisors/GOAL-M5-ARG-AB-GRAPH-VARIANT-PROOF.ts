import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { runArgSupervisorTick, type ArgMutationState, type ArgEffect } from '../../../graph-runner/arg-supervisor.js';
import type { ArgNodeAdjustment } from '../../../graph-runner/arg-node-adjustment.js';
import { runArgVariantAb, type ArgVariantAbReceipt } from '../../../graph-runner/arg-variant-ab.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';

// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, windows, inherited-fd): n/a;
// all scenes execute in-process graph handlers inside ctx.universeRoot with synthetic events.
type TrialFactory = NonNullable<Parameters<typeof runArgSupervisorTick>[0]['variantAb']>['createTrialHandlers'];
export function setupWorld(root: string, seed: number, mode?: 'conditional' | 'adaptive') {
  const loop = join(root, 'loop'), release = resolve(import.meta.dir, '../../../../graphs/release');
  mkdirSync(loop, { recursive: true });
  for (const name of ['supervisor.yaml', 'recipes.yaml']) copyFileSync(join(release, 'rla', name), join(loop, name));
  for (const name of ['release-edge-vocabulary.yaml', 'macrophage-subscriber.yaml']) copyFileSync(join(release, name), join(root, name));
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const target = join(root, 'work.yaml'), loopPath = join(loop, 'loop.yaml');
  writeFileSync(loopPath, [
    "apiVersion: elanous.dev/loop/v1", "id: 'loop:work-watch@1'",
    "card: { title: Work supervisor, supervises: [work], role: primary, extensions: [elanous.dev/arg] }",
    "authority: [reroute, add-node, repair, hitl, skip-node]", "policy: { scope: run, approval: { resultType: input_required } }",
    "knowledgePacks: [../release-edge-vocabulary.yaml, ../macrophage-subscriber.yaml]",
    "templateMemory: { graph: ../work.yaml }", "graph: ./supervisor.yaml",
  ].join('\n'));
  writeFileSync(target, [
    "graph_id: work", "version: 1", "entry_node: dispatch", "terminal_nodes: [done]",
    "supervisors: [{ ref: 'loop:work-watch@1', role: primary, scope: run, authority: [reroute, add-node, repair, hitl, skip-node], requires: [elanous.dev/arg] }]",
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
  if (mode) {
    let yaml = readFileSync(target, 'utf8');
    if (mode === 'conditional') {
      yaml = yaml.replace('nodes:\n', "nodes:\n  - { node_id: check, kind: gate, recipe: 'handler:check', max_visits: 1 }\n")
        .replaceAll('map: { ok: done }', 'map: { ok: check }');
      // The current parser/router treat on+to as a success continuation, irrespective of on.
      yaml += '\n  - { from: check, on: fail, to: done }\n';
    } else {
      yaml = yaml.replace('entry_node: dispatch', 'entry_node: obsolete')
        .replace('nodes:\n', "nodes:\n  - { node_id: obsolete, kind: gate, recipe: 'handler:dispatch', max_visits: 1 }\n  - { node_id: preflight, kind: gate, recipe: 'handler:preflight', max_visits: 1 }\n  - { node_id: detour, kind: gate, recipe: 'handler:preflight', max_visits: 1 }\n");
      yaml += '\n  - { from: obsolete, on: outcome, map: { ok: preflight } }\n  - { from: preflight, on: outcome, map: { ok: detour } }\n  - { from: detour, on: outcome, map: { ok: dispatch } }\n';
    }
    writeFileSync(target, yaml);
  }
  const effect: ArgNodeAdjustment = { kind: 'clone-node', nodeId: `extra-worker-${seed}`, sourceNodeId: 'batch',
    from: 'dispatch', on: 'ok', previousTo: 'slow', rationale: 'Compare cloned batch route against baseline slow route' };
  const readLedger = () => readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
  return { target, loopPath, effect, readLedger };
}

async function runSupervisedAb(root: string, seed: number, event: string, createTrialHandlers: TrialFactory, policyPath?: string, mode?: 'conditional' | 'adaptive') {
  const { target, loopPath, effect, readLedger } = setupWorld(root, seed, mode);
  const okStep = () => ({ ok: true, outcome: 'ok' });
  const paused = await runGraph(target, { deps: { root, inProcessHandlers: { dispatch: () => ({ ok: false, outcome: 'fail' }), slow: okStep, batch: okStep, check: okStep, preflight: okStep } }, quiet: true });
  assert.equal(paused.status, 'failed');
  const mutableState: ArgMutationState = { graphRevision: 1, effectiveCap: 2 };
  const ok = (evidence: string) => () => ({ outcome: 'ok' as const, evidence });
  const persist = () => { const saved = JSON.parse(readFileSync(paused.statePath, 'utf8')); writeFileSync(paused.statePath, JSON.stringify({ ...saved, ...mutableState })); };
  if (mode === 'adaptive') {
    const beforeGraph = parseGraphTemplateYaml(readFileSync(target, 'utf8'), target).template!;
    const priorEffects: Extract<ArgEffect, { kind: 'skip-node' | 'rewire-edge' }>[] = [
      { kind: 'skip-node', nodeId: beforeGraph.entryNode, bypassTo: 'preflight', rationale: 'Already replaced entry', impactScope: ['work'] },
      { kind: 'rewire-edge', from: 'preflight', on: 'ok', previousTo: 'detour', to: 'dispatch', rationale: 'Existing direct route' },
    ];
    for (const prior of priorEffects) {
      const installed = await runArgSupervisorTick({ root, loopPath, targetGraphId: 'work', targetRunId: paused.runId,
        gateEventId: `prior-${prior.kind}`, graphRevision: mutableState.graphRevision!,
        operation: prior.kind === 'rewire-edge' ? 'reroute' : 'skip-node', mutableState, eventTriggerRoot: root,
        ports: { observe: ok('Existing run adaptation'), propose: () => ({ outcome: 'ok', evidence: prior.rationale, effect: prior }),
          validate: ok('Prior effect authorized'), verify: ok('Prior route verified'), persist },
      });
      assert.equal(installed.graphRun.path.at(-1), 'done');
    }
    assert.equal(mutableState.graphRevision, 3);
  }
  const tick = await runArgSupervisorTick({
    root, loopPath, targetGraphId: 'work', targetRunId: paused.runId, gateEventId: event,
    graphRevision: mutableState.graphRevision!, operation: 'add-node', mutableState, eventTriggerRoot: root,
    variantAb: { trials: [seed, seed + 1], ...(policyPath ? { policyPath } : {}), createTrialHandlers },
    ports: {
      observe: ok('Synthetic queue bottleneck'), propose: () => ({ outcome: 'ok', evidence: 'Propose batch clone variant', effect }),
      validate: ok('Variant authorized'), verify: ok('unused when variantAb is active'),
      persist,
    },
  });
  const abRow = readLedger().find(row => row.gateEventId === event && row.verb === 'ab-compare')!;
  assert.ok(abRow && existsSync(String(abRow.receiptPath)));
  return { tick, mutableState, effect, receipt: JSON.parse(readFileSync(String(abRow.receiptPath), 'utf8')) as ArgVariantAbReceipt };
}

const okHandlers = (slowFactor: number, batchFactor: number): TrialFactory => ({ seed }) => {
  let count = 0;
  return { handlers: { dispatch: () => ({ ok: true, outcome: 'ok' }),
    check: () => ({ ok: true, outcome: 'ok' }), preflight: () => ({ ok: true, outcome: 'ok' }),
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
      const edgeRoot = join(ctx.universeRoot, 'conditional');
      const edgeWorld = setupWorld(edgeRoot, seed, 'conditional');
      const conditional = await runArgVariantAb({ root: edgeRoot, targetGraphPath: edgeWorld.target,
        edits: [edgeWorld.effect], trials: [seed, seed + 1], createTrialHandlers: ctx => {
          const trial = okHandlers(1, 2)(ctx);
          return { ...trial, handlers: { ...trial.handlers,
            check: () => ({ ok: ctx.seed === seed, outcome: ctx.seed === seed ? 'ok' : 'fail' }) } };
        } });
      for (const [trials, worker] of [[conditional.receipt.baseline, 'slow'], [conditional.receipt.candidate, edgeWorld.effect.nodeId]] as const) {
        for (const trial of trials) {
          assert.equal(trial.ok, trial.seed === seed);
          assert.equal(trial.status, trial.seed === seed ? 'done' : 'failed');
          assert.deepEqual(trial.path, ['dispatch', worker, 'check', ...(trial.seed === seed ? ['done'] : [])],
            'Original A and materialized B retain the existing on+to success-only semantics');
        }
      }
      const adaptive = await runSupervisedAb(join(ctx.universeRoot, 'adaptive'), seed, 'ab-adaptive', okHandlers(1, 2), undefined, 'adaptive');
      assert.equal(adaptive.receipt.verdict, 'b-better');
      assert.equal(adaptive.mutableState.graphRevision, 4);
      for (const trial of adaptive.receipt.baseline) assert.deepEqual(trial.path, ['preflight', 'dispatch', 'slow', 'done']);
      for (const trial of adaptive.receipt.candidate) assert.deepEqual(trial.path, ['preflight', 'dispatch', adaptive.effect.nodeId, 'done']);
      assert.equal(adaptive.mutableState.adaptiveSkippedNodes?.length, 1);
      assert.equal(adaptive.mutableState.adaptiveRewiredEdges?.length, 1);
      const adaptiveTie = await runSupervisedAb(join(ctx.universeRoot, 'adaptive-tie'), seed, 'ab-adaptive-tie', okHandlers(1, 1), undefined, 'adaptive');
      assert.equal(adaptiveTie.receipt.verdict, 'tie');
      assert.ok(adaptiveTie.tick.graphRun.path.includes('rollback'));
      assert.equal(adaptiveTie.mutableState.graphRevision, 3);
      assert.deepEqual(adaptiveTie.mutableState.adaptiveNodeAdjustments, []);
      assert.deepEqual(adaptiveTie.mutableState.adaptiveSkippedNodes, adaptive.mutableState.adaptiveSkippedNodes);
      assert.deepEqual(adaptiveTie.mutableState.adaptiveRewiredEdges, adaptive.mutableState.adaptiveRewiredEdges);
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
      const recovered = await runSupervisedAb(join(ctx.universeRoot, 'recovered'), seed, 'ab-recovered', ({ seed: s }) => {
        let count = 0;
        return { handlers: { dispatch: () => ({ ok: true, outcome: 'ok' }),
          slow: () => { count += 10; return s === seed ? { ok: false, outcome: 'fail' } : { ok: true, outcome: 'ok' }; },
          batch: () => { count += 1; return { ok: true, outcome: 'ok' }; } }, readThroughput: () => count };
      });
      assert.deepEqual([recovered.receipt.comparison.passA, recovered.receipt.comparison.passB, recovered.receipt.comparison.throughputRatio], [1, 2, 0.1]);
      assert.equal(recovered.receipt.verdict, 'b-regressed', 'Recovery cannot override a throughput regression');
      assert.equal(recovered.receipt.promote, false);
      assert.ok(recovered.tick.graphRun.path.includes('rollback'));
      assert.deepEqual([recovered.mutableState.graphRevision, recovered.mutableState.adaptiveNodeAdjustments], [1, []]);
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
      const stubbornRoot = join(ctx.universeRoot, 'stubborn');
      const pending: Promise<void>[] = [];
      let finished = 0, recordedBeforeFinish = false;
      const stubborn = await runSupervisedAb(stubbornRoot, seed, 'ab-stubborn', ({ seed: s }) => {
        let count = 0;
        return { handlers: { dispatch: () => ({ ok: true, outcome: 'ok' }),
          slow: () => { count += s; return { ok: true, outcome: 'ok' }; },
          batch: async () => {
            // An outside operation ignores abort and completes after the unchanged 40ms deadline.
            const work = new Promise<void>(done => setTimeout(done, 100)).then(() => {
              finished += 1;
              recordedBeforeFinish ||= readFileSync(join(stubbornRoot, 'graph-supervisors/actions.jsonl'), 'utf8').includes('"verb":"ab-compare"');
            });
            pending.push(work);
            await work;
            return { ok: true, outcome: 'ok' };
          } }, readThroughput: () => count };
      }, shortPolicy);
      const finishedAtReturn = finished;
      await Promise.all(pending); // Drain even the deliberately broken mutation before fixture cleanup.
      assert.equal(finishedAtReturn, 2, 'Timed-out handlers must settle before receipt and rollback');
      assert.equal(recordedBeforeFinish, false, 'No receipt may precede handler cleanup');
      assert.equal(finished, finishedAtReturn, 'No handler work may continue after supervisor return');
      assert.ok(stubborn.receipt.candidate.every(r => r.status === 'timeout' && !r.ok));
      assert.equal(stubborn.receipt.verdict, 'b-regressed');
      assert.ok(stubborn.tick.graphRun.path.includes('rollback'));
      assert.equal(stubborn.mutableState.graphRevision, 1);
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
