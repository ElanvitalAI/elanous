// M5-STAGE-ELASTIC-AUTHOR-GATE-RAIL — Wire authoring, gate, and rail rows through stage-slots and pipeline stage-slots
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { runArgSupervisorTick, type ArgMutationState } from '../../../graph-runner/arg-supervisor.js';
import { type ArgNodeAdjustment } from '../../../graph-runner/arg-node-adjustment.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { handleTaskCardsGet } from '../../../nexus/api/task-cards-api.js';
import type { SimWorldScenarioContext } from '../types.js';
import { stageSlotRows, stageSlotsTable } from '../../../cli/stage-slots-cli.js';
import { liveDeps, runConductorNode, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatchRoom, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { closeRequest, loadRailPolicy, openRequest, type RailIo } from '../../../kit/stage-ledger/rail.js';
import { acquireRailLock } from '../../../kit/stage-ledger/rail-desired.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { parseResourceLedgerEvents } from '../../../resource-ledger/resource-ledger.js';
import { STAGES } from '../../../kit/stage-slots/index.js';
import { measureStageSlots, parseSignalFile, stageRunsPath, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { publishStageSlots } from '../../../kit/stage-slots/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOAL_AGES_MIN = [2, 10, 24] as const;
const QUEUE_AGES_MIN = [3, 11, 29] as const;
const MINUTE_MS = 60_000;
const singleVisit = 1; // Supervisor graph single-visit contract.

function writeRoutedGoals(dir: string, nowMs: number, batchTag: string): void {
  const goals: Record<string, GoalRow> = {};
  for (let i = 0; i < 12; i++) {
    const id = `M5-SYNTH-${batchTag}-${i}`;
    const ageMin = GOAL_AGES_MIN[i % GOAL_AGES_MIN.length]!;
    goals[id] = {
      id,
      version: '0.4.24',
      kind: 'implement',
      world: 'ops',
      priority: 'P0',
      title: `Synthetic goal ${i}`,
      done: 'Synthetic check green',
      route: 'goal',
      why: 'sim',
      status: 'routed',
      attempts: 0,
      at: new Date(nowMs - ageMin * MINUTE_MS).toISOString(),
      triedHosts: [],
    };
  }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
}


// Exercise the live ARG supervisor against an isolated synthetic graph and real task-card API.
async function observeArg(ctx: SimWorldScenarioContext) {
    const root = mkdtempSync(join(ctx.universeRoot, 'arg-supervisor-'));
    const seed = ctx.seed % 2 === 0 ? 2 : 1;
    const loop = join(root, 'loop');
    mkdirSync(loop);
    const release = resolve(import.meta.dir, '../../../../graphs/release');
    for (const name of ['supervisor.yaml', 'recipes.yaml']) copyFileSync(join(release, 'rla', name), join(loop, name));
    for (const name of ['release-edge-vocabulary.yaml', 'macrophage-subscriber.yaml']) copyFileSync(join(release, name), join(root, name));
    writeFileSync(join(root, 'recipes.yaml'), '{}');
    const target = join(root, 'work.yaml'), loopPath = join(loop, 'loop.yaml');
    writeFileSync(loopPath, `apiVersion: elanous.dev/loop/v1
id: 'loop:work-watch@1'
card: { title: Work supervisor, supervises: [work], role: primary, extensions: [elanous.dev/arg] }
authority: [reroute, add-node, repair, hitl]
policy: { scope: run, approval: { resultType: input_required } }
knowledgePacks: [../release-edge-vocabulary.yaml, ../macrophage-subscriber.yaml]
templateMemory: { graph: ../work.yaml }
graph: ./supervisor.yaml
`);
    writeFileSync(target, `graph_id: work
version: 1
entry_node: dispatch
terminal_nodes: [done]
supervisors:
  - { ref: 'loop:work-watch@1', role: primary, scope: run, authority: [reroute, add-node, repair, hitl], requires: [elanous.dev/arg] }
nodes:
  - { node_id: dispatch, kind: gate, recipe: 'handler:dispatch', max_visits: ${singleVisit} }
  - { node_id: slow, kind: gate, recipe: 'handler:slow', max_visits: ${singleVisit} }
  - { node_id: batch, kind: gate, recipe: 'handler:batch', max_visits: ${singleVisit} }
  - { node_id: cycle, kind: gate, recipe: none, max_visits: ${singleVisit} }
  - { node_id: done, kind: gate, recipe: none, max_visits: ${singleVisit} }
edges:
  - { from: dispatch, on: outcome, map: { ok: slow } }
  - { from: slow, on: outcome, map: { ok: done } }
  - { from: batch, on: outcome, map: { ok: done } }
  - { from: cycle, on: outcome, map: { ok: dispatch } }
`);
    const ok = () => ({ outcome: 'ok' as const, evidence: 'synthetic bottleneck' });
    const fixture = JSON.parse(readFileSync(new URL('./m5-arg-loop-guard.fixture.json', import.meta.url), 'utf8'));
    const effect: ArgNodeAdjustment = fixture.adjustment;
    const windowMs = 20 * MINUTE_MS; // E1: the independent 20-minute contract.
    // Synthetic queue completions in the SAME policy window, counted by executed handlers.
    let completed = 0, blocked = false, flatRun = false;
    const deps = { root, inProcessHandlers: {
      dispatch: () => ({ ok: !blocked, outcome: blocked ? 'fail' : 'ok' }),
      slow: () => { completed += seed; return { ok: true, outcome: 'ok' }; },
      batch: () => { completed += flatRun ? seed : seed + seed; return { ok: true, outcome: 'ok' }; },
    } };
    await runGraph(target, { deps });
    const before = completed;
    blocked = true;
    let paused = await runGraph(target, { deps });
    assert.equal(paused.status, 'failed');
    blocked = false;
    completed = 0;
    const state: ArgMutationState = { graphRevision: 1, effectiveCap: 2 }; // ARG initial revision / cap L2 contract.
    let persistCalls = 0, verifyCalls = 0;
    const tick = (event: string, mutableState: ArgMutationState, edit = effect, gain = true) => runArgSupervisorTick({
      root, loopPath, targetGraphId: 'work', targetRunId: paused.runId, gateEventId: event,
      graphRevision: mutableState.graphRevision!, operation: 'add-node', mutableState, eventTriggerRoot: root,
      ports: { observe: ok, propose: () => ({ ...ok(), effect: edit }), validate: ok,
        persist: () => {
          persistCalls++;
          const saved = JSON.parse(readFileSync(paused.statePath, 'utf8'));
          writeFileSync(paused.statePath, JSON.stringify({ ...saved, ...mutableState }));
        },
        verify: async ({ signal }) => {
          verifyCalls++;
          flatRun = !gain;
          completed = 0;
          {
            const resumed = await runGraph(target, { resumeRunId: paused.runId, fromNodeId: 'dispatch', deps, signal });
            assert.equal(resumed.status, 'done');
            assert.deepEqual(resumed.path, ['dispatch', 'extra-worker', 'done']);
          }
          return { ...ok(), throughput: { before, after: completed, windowMs } };
        },
      },
    });
    const result = await tick('bottleneck', state);
    assert.equal(result.graphRun.path.at(-1), 'done');
    assert.deepEqual(result.graphRun.path, ['observe', 'propose', 'validate', 'apply', 'verify', 'done'],
      `expected live apply without shadow mode, observed ${result.graphRun.path.join(' -> ')}`);
    assert.equal(before, seed === 1 ? 1 : 2);
    assert.equal(completed, seed === 1 ? 2 : 4);
    assert.deepEqual(state.adaptiveNodeAdjustments?.map(edit =>
      [edit.kind, edit.nodeId, edit.sourceNodeId, edit.from, edit.on, edit.previousTo]),
      [['clone-node', 'extra-worker', 'batch', 'dispatch', 'ok', 'slow']]);
    const rows = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.ok(rows.some(row => row.verb === 'apply' && row.outcome === 'ok'));
    assert.ok(rows.some(row => row.verb === 'verify' && row.evidence.includes(seed === 1 ? 'throughput 1 -> 2' : 'throughput 2 -> 4')));
    const capped = await tick('budget', state, { ...effect, nodeId: fixture.overBudgetNode });
    assert.equal(capped.resultType, 'input_required');
    assert.ok(capped.inputRequests && capped.inputRequests.length > 0);
    const response = handleTaskCardsGet('/v1/task-cards', root);
    assert.equal(response.status, 200, `expected budget card response 200, observed ${response.status}`);
    const cards = (await response.json() as { cards: Array<{ id: string; status: string; title: string }> }).cards;
    assert.equal(cards.length, 1, `expected one budget card, observed ${cards.length}`);
    assert.equal(cards[0]!.id, capped.requestState?.budgetCardId);
    assert.equal(cards[0]!.status, 'open');
    assert.match(cards[0]!.title, /ARG budget cap reached/);
    const fresh = (): ArgMutationState => ({ graphRevision: 1, effectiveCap: 2 }); // Initial ARG state / cap L2.
    const cycleState = fresh();
    const durableBefore = readFileSync(paused.statePath, 'utf8');
    const templateBefore = readFileSync(target, 'utf8');
    persistCalls = 0;
    verifyCalls = 0;
    const cycle = await tick('cycle', cycleState, { ...effect, sourceNodeId: 'cycle' });
    const cycleApply = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).find(row => row.gateEventId === 'cycle' && row.verb === 'apply');
    assert.equal(cycleApply?.outcome, 'fail', `expected cycle rejection at apply, observed ${JSON.stringify(cycleApply)}`);
    assert.equal(cycle.graphRun.path.at(-1), 'failed');
    assert.deepEqual(cycleState.adaptiveNodeAdjustments ?? [], []);
    assert.deepEqual(cycleState, { graphRevision: 1, effectiveCap: 2 });
    assert.equal(persistCalls, 0);
    assert.equal(verifyCalls, 0);
    assert.equal(readFileSync(paused.statePath, 'utf8'), durableBefore);
    assert.equal(readFileSync(target, 'utf8'), templateBefore);
    const rejection = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).find(row => row.gateEventId === 'cycle' && row.verb === 'apply');
    assert.equal(rejection.outcome, 'fail');
    assert.equal(rejection.beforeRevision, 1);
    assert.equal(rejection.graphRevision, 1);
    assert.ok(rejection.evidence.includes('ARG adjustment introduces a cycle'));
    ctx.recorder.event('arg.loop-rejected', { rejection, persistCalls, verifyCalls });
    const flatState = fresh();
    blocked = true;
    paused = await runGraph(target, { deps });
    assert.equal(paused.status, 'failed', `expected a fresh blocked run, observed ${paused.status}`);
    blocked = false;
    const flat = await tick('no-gain', flatState, effect, false);
    assert.ok(flat.graphRun.path.includes('rollback'), `expected rollback, observed ${flat.graphRun.path.join(' -> ')}`);
    const flatRows = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).filter(row => row.gateEventId === 'no-gain');
    const verification = flatRows.find(row => row.verb === 'verify');
    assert.deepEqual(verification?.throughput, { before, after: before, windowMs },
      `expected no throughput gain over 20 minutes, observed ${JSON.stringify(flatRows)}`);
    assert.equal(flatRows.find(row => row.verb === 'rollback')?.outcome, 'ok');
    assert.equal(flatState.graphRevision, 1);
    assert.deepEqual(flatState.adaptiveNodeAdjustments, []);
    assert.deepEqual(JSON.parse(readFileSync(paused.statePath, 'utf8')).adaptiveNodeAdjustments, []);
    return { before, after: rows.find(row => row.verb === 'verify')?.throughput?.after, cycle: rejection.outcome, rollback: flatRows.find(row => row.verb === 'rollback')?.outcome, card: cards[0], supervisorPath: result.graphRun.path };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M5-STAGE-ELASTIC-AUTHOR-GATE-RAIL',
    title: 'Wire authoring, gate, and rail rows through stage-slots and pipeline stage-slots',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'author-gate-rail-'));
      const envPatch = {
        RESOURCE_FACTS_LEDGER: join(stateRoot, 'world-facts.jsonl'),
        RESOURCE_FACTS_POLICY: join(stateRoot, 'world-policy.json'),
      };
      const savedEnv = Object.keys(envPatch).map(k => [k, process.env[k]] as const);
      Object.assign(process.env, envPatch);
      resetResourceFactsCache();
      try {
        const conductorDir = join(stateRoot, 'loop-agents', 'fleet-conductor');
        mkdirSync(conductorDir, { recursive: true });
        writeFileSync(
          envPatch.RESOURCE_FACTS_POLICY,
          JSON.stringify({ hosts: Object.fromEntries(DEFAULT_HOSTS.map(h => [h.host, { roles: [] }])) }),
        );
        const signalsPath = stageSignalsPath(stateRoot);
        const kinds = loadJobKinds();
        const deskStore = liveDeskStore(stateRoot);
        const { policy: railPolicy, errors: railErrors } = loadRailPolicy();
        if (!railPolicy) return simWorldFailure('railPolicy', `rail policy load failed: ${railErrors.join(', ')}`);
        const railIo: RailIo = { stateRoot, policy: railPolicy, host: 'sim-rail-host' };

        const t1 = Date.now();
        const t0 = t1 - 10 * MINUTE_MS;
        const factAt = new Date(t1 - MINUTE_MS).toISOString();
        const readiness = {
          at: factAt,
          verdict: 'ready' as const,
          failed: [],
          passed: ['base', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn', 'root_disk', 'data_disk', 'unheld', 'tailnet_name', 'work_tree', 'git_identity', 'eln_version'],
          reason: 'Synthetic gate readiness',
        };
        const worldEvents = (['synth-gate-1', 'synth-gate-2'] as const).map(host => ({
          event: 'world-actor' as const,
          at: factAt,
          by: 'sim:gate-hosts',
          actor: {
            id: `host:${host}`,
            host,
            kind: 'host' as const,
            mode: 'owner' as const,
            registered: true,
            owner: 'RES',
            meta: {
              roles: ['gate'],
              tags: ['role:gate'],
              health: 'healthy',
              registryHealth: 'ready',
              ncpu: 16,
              load1: 1,
              memAvailGb: 64,
              factsAt: factAt,
              readiness,
              capability: healMeasurements(readiness, {}),
            },
          },
        }));
        const worldLines = worldEvents.map(event => JSON.stringify(event)).join('\n') + '\n';
        parseResourceLedgerEvents(worldLines);
        writeFileSync(envPatch.RESOURCE_FACTS_LEDGER, worldLines);
        resetResourceFactsCache();

        const runAuthorWrite = async (nowMs: number, batchTag: string): Promise<number> => {
          writeRoutedGoals(conductorDir, nowMs, batchTag);
          let active = 0;
          let peak = 0;
          const deps = liveDeps({ runId: `sim-${batchTag}`, input: { vars: { stateRoot, seatState: stateRoot } } });
          // Only the external LLM is substituted; cap and signal ports come from the production recipe.
          const brain = async () => {
            peak = Math.max(peak, ++active);
            await Promise.resolve();
            active--;
            return 'Synthetic brief.';
          };
          await runConductorNode('write', { ...deps, now: new Date(nowMs), ports: { ...deps.ports, brain } });
          return peak;
        };

        // Tick 0: initial authoring write at policy start (2) + seed snapshot.
        const peak0 = await runAuthorWrite(t0, 't0');
        if (peak0 !== 2) return simWorldFailure('author-t0-peak', `expected initial author concurrency 2, got ${peak0}`);
        const seeded = measureStageSlots({ stateRoot, now: t0, recordQueues: true, review: null, landActiveTick: null });
        if (!publishStageSlots(seeded.snapshot, 'manual', [], 'seed', stateRoot)) {
          return simWorldFailure('seed-publish', 'failed to publish seed stage-slots snapshot');
        }

        // Tick 1 (+10m): sustained authoring pressure + real gate-desk pregate-light queue + real rail open requests.
        const peak1 = await runAuthorWrite(t1, 't1');
        if (peak1 !== 2) return simWorldFailure('author-t1-peak', `expected pre-resize author concurrency 2, got ${peak1}`);

        for (let i = 0; i < QUEUE_AGES_MIN.length; i++) {
          const ageMs = QUEUE_AGES_MIN[i]! * MINUTE_MS;
          const pr = String(50100 + i);
          const head = `${i + 1}`.repeat(40);
          const main = 'a'.repeat(40);
          const res = submit(deskStore, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr, head, main } }, t1 - ageMs);
          if (!res.job || res.job.status !== 'queued') {
            return simWorldFailure('gate-submit', `expected queued pregate-light job, got ${JSON.stringify(res)}`);
          }
        }

        const openedRailIds: string[] = [];
        for (let i = 0; i < QUEUE_AGES_MIN.length; i++) {
          const ageMs = QUEUE_AGES_MIN[i]! * MINUTE_MS;
          const req = openRequest(
            railIo,
            { kind: 'rail', door: 'rail run', actor: { actor: 'RELEASE-ROCKET', basis: 'caller' }, why: `sim rail ${i}`, target: `${i + 2}`.repeat(40) },
            new Date(t1 - ageMs),
          );
          if (!req.ok) return simWorldFailure('rail-open', `openRequest failed: ${req.reason}`);
          openedRailIds.push(req.id);
        }

        const measured = measureStageSlots({ stateRoot, now: t1, recordQueues: true, review: null, landActiveTick: null });
        const runId = 'm5-author-gate-rail';
        if (!publishStageSlots(measured.snapshot, 'live', [], runId, stateRoot)) {
          return simWorldFailure('live-publish', 'failed to publish live stage-slots snapshot');
        }

        // Check all three stage-slots table rows (`authoring`, `gate`, `rail`) and stage-runs.jsonl.
        const { rows } = stageSlotRows({ stateRoot }, t1);
        const table = stageSlotsTable({ stateRoot }, t1);
        const rowOf = (name: string) => rows.find(r => r[0] === name);
        const authorRow = rowOf('authoring');
        const gateRow = rowOf('gate');
        const railRow = rowOf('rail');
        const runs = parseSignalFile(stageRunsPath(stateRoot)) as Array<{ stage?: string; slotsBefore?: number; slotsAfter?: number; runId?: string }>;

        const rowsOk =
          authorRow?.[1] === '10' && authorRow?.[2] === '10' && authorRow?.[3] === '2→3' && authorRow?.[5] === runId &&
          gateRow?.[1] === '3' && gateRow?.[2] === '11' && gateRow?.[3] === '1→3' && gateRow?.[5] === runId &&
          railRow?.[1] === '3' && railRow?.[2] === '11' && railRow?.[3] === '1→3' && railRow?.[5] === runId;

        const runsOk =
          runs.filter(r => r.runId === runId && r.stage === 'author' && r.slotsBefore === 2 && r.slotsAfter === 3).length === 1 &&
          runs.filter(r => r.runId === runId && r.stage === 'gate' && r.slotsBefore === 1 && r.slotsAfter === 3).length === 1 &&
          runs.filter(r => r.runId === runId && r.stage === 'rail' && r.slotsBefore === 1 && r.slotsAfter === 3).length === 1;

        const tableOk = /^authoring\s+10\s+10\s+2→3\s/mu.test(table)
          && /^gate\s+3\s+11\s+1→3\s/mu.test(table)
          && /^rail\s+3\s+11\s+1→3\s/mu.test(table);
        if (!rowsOk || !runsOk || !tableOk) {
          return simWorldFailure('stage-slot-rows', JSON.stringify({ authorRow, gateRow, railRow, runs, table }));
        }

        // Verify consumer paths after resize:
        // 1) Authoring consumer reads the resized cap (3) and runs nodeWrite at concurrency 3.
        const signalCount = parseSignalFile(signalsPath).length;
        const peak2 = await runAuthorWrite(t1, 't2');
        if (peak2 !== 3) return simWorldFailure('author-t2-peak', `expected resized author concurrency 3, got ${peak2}`);
        const authorSignals = parseSignalFile(signalsPath).slice(signalCount) as Array<{ stage?: string; cap?: number; done?: number; waitMinutes?: number[] }>;
        const authorSignal = authorSignals.find(s => s.stage === 'author' && s.cap === 3 && (s.done ?? 0) > 0 && s.waitMinutes?.length === 12);
        if (!authorSignal) {
          return simWorldFailure('author-t2-signal', `expected a new author completion signal at cap 3, got ${JSON.stringify(authorSignals)}`);
        }

        // 2) Gate consumer reads the pregate test allocator cap (6) alongside the 3 queued pregate-light jobs.
        const gateRoom = liveDispatchRoom(stateRoot, t1, deskStore);
        if (gateRoom.laneCap('pregate') !== 6) {
          return simWorldFailure('gate-lane-cap', `expected pregate laneCap 6, got ${String(gateRoom.laneCap('pregate'))}`);
        }

        // 3) Rail keeps its exclusive install lock and clearing open requests drains the rail queue to 0.
        const railDir = join(stateRoot, 'rail');
        const lock1 = acquireRailLock(railDir, 'sim:rail-1', new Date(t1));
        if (!lock1.ok) return simWorldFailure('rail-lock-1', `expected exclusive rail lock, got ${lock1.reason}`);
        const lock2 = acquireRailLock(railDir, 'sim:rail-2', new Date(t1));
        lock1.release();
        if (lock2.ok || lock2.reason !== 'rail-locked') {
          return simWorldFailure('rail-lock-2', `expected rail-locked contention, got ${JSON.stringify(lock2)}`);
        }
        for (const id of openedRailIds) {
          if (!closeRequest(railIo, { id, kind: 'rail', door: 'rail run', actor: 'RELEASE-ROCKET' }, { rc: 0, outcome: 'ok' }, new Date(t1 + 1000))) {
            return simWorldFailure('rail-close', `failed to close rail request ${id}`);
          }
        }
        const afterDrain = measureStageSlots({ stateRoot, now: t1 + 2000, recordQueues: true, review: null, landActiveTick: null });
        const railAfter = afterDrain.snapshot.stages.rail;
        const railDepth = 'queueDepth' in railAfter ? railAfter.queueDepth : null;
        if (railDepth !== 0 || !STAGES.includes('rail') || !STAGES.includes('gate') || !STAGES.includes('author')) {
          return simWorldFailure('rail-drain', `expected rail queueDepth 0 after closing requests, got ${JSON.stringify(railAfter)}`);
        }

        const arg = await observeArg(ctx);
        ctx.recorder.event('stage-slots.author-gate-rail', {
          arg,
          peaks: [peak0, peak1, peak2],
          authorSignal,
          table,
          authorRow,
          gateRow,
          railRow,
          gateLaneCap: gateRoom.laneCap('pregate'),
          railDrainedDepth: railDepth,
        });
        const checks = [rowsOk, runsOk, tableOk, peak2 === 3, gateRoom.laneCap('pregate') === 6, railDepth === 0, arg.cycle === 'fail', arg.rollback === 'ok', arg.card.status === 'open', arg.after > arg.before];
        ctx.recorder.event('simkit.metric', { tasks: checks.length, completed: checks.filter(Boolean).length });
        return { ok: true };
      } finally {
        for (const [k, v] of savedEnv) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        resetResourceFactsCache();
      }
    },
  },
];
