import { afterEach, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createHandFleetDriver } from '../worker/fleet-hand.js';
import { createWorkerFleet } from '../worker/fleet.js';
import { appendRunLedgerEntry, loadRunLedger, runLedgerDir } from './run-ledger.js';
import { dispatchDoctorFleetGraph, readDoctorVisits, runDoctorHandoff } from './doctor-visit.js';
import { recordRunChartDecision } from './run-chart.js';

const roots: string[] = [];
const fixtureHost = { hostname: 'doctor-host', totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 };
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function seedHandoff() {
  const root = mkdtempSync(join(tmpdir(), 'run-doctor-handoff-'));
  roots.push(root);
  const runId = 'run-22222222-2222-4222-8222-222222222222';
  const dir = runLedgerDir(root);
  const stopKey = `${runId}:wait-streak:1`;
  appendRunLedgerEntry({ timestamp: new Date().toISOString(), runId, event: 'start', data: { feature: 'wait handoff fixture' } }, dir);
  appendRunLedgerEntry({ timestamp: new Date().toISOString(), runId, event: 'run-chart-cell',
    data: { device: 'run-supervisor', stopKey, observed: 'consecutive waits=3', verdict: 'wait', action: 'wait',
      waitCount: 3, handoff: 'run-doctor', failureClass: 'implement-aborted', readStopKeys: [], why: 'stalled' } }, dir);
  return { runId, dir, stopKey };
}

test('run doctor reads the persisted handoff, selects the PR1 graph prescription, acts once, and records the result', async () => {
  const fixture = seedHandoff();
  const actions: string[] = [];
  const input = { ...fixture, dispatch: (action: string) => { actions.push(action); return { outcome: 'heal-graph-requested' }; } };

  const result = await runDoctorHandoff(input);
  expect(result).toMatchObject({ status: 'acted', action: 'reauthor-from-materialized', outcome: 'heal-graph-requested' });
  expect(actions).toEqual(['reauthor-from-materialized']);
  expect(readDoctorVisits(fixture.runId, { dir: fixture.dir })).toEqual([
    expect.objectContaining({ from: 'supervisor', symptom: 'no-progress', evidence: 'consecutive wait decisions=3' }),
  ]);
  const rx = loadRunLedger(fixture.runId, fixture.dir)!.filter((entry) => entry.event === 'doctor-rx');
  expect(loadRunLedger(fixture.runId, fixture.dir)!.at(-1)?.data).toMatchObject({ device: 'run-doctor',
    stopKey: fixture.stopKey, handoff: 'reauthor', action: 'reauthor-from-materialized' });
  expect(rx.map((entry) => entry.data.status)).toEqual(['started', 'completed']);
  expect(rx.at(-1)?.data).toMatchObject({ action: 'reauthor-from-materialized', executed: true, outcome: 'heal-graph-requested' });
  await expect(runDoctorHandoff(input)).resolves.toMatchObject({ status: 'already-acted', action: 'reauthor-from-materialized' });
  expect(actions).toHaveLength(1);
});

test('run doctor records needs-human when the chosen executor cannot act', async () => {
  const fixture = seedHandoff();
  const result = await runDoctorHandoff({ ...fixture, dispatch: () => { throw new Error('heal intake unavailable'); } });
  expect(result).toMatchObject({ status: 'needs-human', action: 'reauthor-from-materialized', outcome: 'needs-human' });
  expect([...loadRunLedger(fixture.runId, fixture.dir)!].reverse().find((entry) => entry.event === 'doctor-rx')?.data).toMatchObject({
    device: 'run-doctor', status: 'needs-human', action: 'reauthor-from-materialized', executed: false,
  });
  expect(loadRunLedger(fixture.runId, fixture.dir)!.at(-1)?.data).toMatchObject({
    device: 'run-doctor', handoff: 'outer-supervisor', verdict: 'needs-human',
  });
});

test('run doctor does not infer a handoff from an empty or unrelated ledger', async () => {
  const fixture = seedHandoff();
  await expect(runDoctorHandoff({ ...fixture, stopKey: `${fixture.runId}:other`, dispatch: () => ({ outcome: 'unexpected' }) }))
    .resolves.toMatchObject({ status: 'missing-handoff' });
});

test('run doctor reports an unapproved execute graph as needs-human without running a hand', async () => {
  const root = mkdtempSync(join(tmpdir(), 'run-doctor-unapproved-'));
  roots.push(root);
  const graph = join(root, 'pregate.yaml');
  writeFileSync(graph, `apiVersion: elanous.dev/graph/v2
graph: { id: unapproved-pregate, version: 1.0.0, layer: flow, purpose: Check approval }
entry: execute
terminal: [done]
nodes:
  - { id: execute, type: execute }
  - { id: done, type: gate }
edges:
  - { from: execute, to: done }
`);
  const turns: string[] = [];
  const store = new WorkerRegistryStore(':memory:');
  const fleet = createWorkerFleet({ store, drivers: [createHandFleetDriver(async () => { throw new Error('unexpected tab'); }, {
    hand: { driver: { executeTurn() { turns.push('hand'); throw new Error('unexpected hand'); } } },
    runOptions: { quiet: true, routeGraphEvents: false, deps: { root } },
  })] });
  try {
    const result = await dispatchDoctorFleetGraph({ runId: 'run-unapproved', stopKey: 'run-unapproved:pregate', graph,
      fleet: { fleet, runtime: 'synthetic-hand', sleep: () => Promise.resolve(),
        host: fixtureHost } });
    expect(result).toMatchObject({ outcome: 'needs-human', detail: "fleet pregate graph did not run: This step needs a person's approval on every path: execute" });
    expect(turns).toEqual([]);
  } finally {
    store.close();
  }
});

// HETERO-M1-VERB-ON-HAND-TAB-5-2 — a pregate fleet handoff runs the shared hand graph that doctor-visit dispatches.
test('run doctor dispatches a pregate fleet handoff through the shared hand graph and returns collected verb outputs', async () => {
  const fixture = seedHandoff();
  const root = mkdtempSync(join(tmpdir(), 'run-doctor-fleet-'));
  roots.push(root);
  mkdirSync(join(root, 'units'), { recursive: true });
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(join(root, 'units', 'recipes.yaml'), '{}\n');
  copyFileSync(new URL('../../graphs/units/verbs/decide.yaml', import.meta.url), join(root, 'units', 'verb-decide.yaml'));
  const graph = join(root, 'pregate.yaml');
  writeFileSync(graph, `apiVersion: elanous.dev/graph/v2
graph: { id: doctor-fleet-pregate, version: 1.0.0, layer: flow, purpose: Doctor reruns the pregate on a shared hand }
entry: hand
terminal: [done, failed]
nodes:
  - id: hand
    type: hand-mission
    with: { task: $input.task }
  - id: pregate
    type: decide
    contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence] }
    with: { prior: $hand.result }
  - { id: done, type: gate }
  - { id: failed, type: gate }
edges:
  - { from: hand, on: outcome, map: { done: pregate, failed: failed, needs-human: failed, usage_limit: failed } }
  - { from: pregate, on: outcome, map: { done: done, failed: failed, rework: failed, needs-human: failed } }
`);
  const stopKey = `${fixture.runId}:pregate:1`;
  expect(recordRunChartDecision({ ...fixture, device: 'run-supervisor', stopKey, observed: 'pregate red',
    verdict: 'wait', action: 'wait', waitCount: 1, handoff: 'run-doctor', failureClass: 'implement-aborted',
    readStopKeys: [], why: 'pregate', pregateGraph: graph })).toBe('recorded');
  const elsOps: string[] = [];
  const turns: string[] = [];
  const legacy: string[] = [];
  const now = () => new Date('2026-12-13T00:00:00Z');
  const store = new WorkerRegistryStore(':memory:', now);
  const fleet = createWorkerFleet({ store, now, drivers: [createHandFleetDriver(async (request) => {
    elsOps.push(request.op);   // new = open-tab dispatch · do = first-message dispatch · read = forty-line harvest
    throw new Error(`legacy tab path reached: ${request.op}`);
  }, {
    hand: { now, driver: { executeTurn(request) {
      turns.push(request.nodeId);
      const ref = { ts: now().toISOString(), sessionId: 'doctor-session', turnId: 'doctor-turn' };
      return { missionId: 'doctor-mission', turnId: ref.turnId, events: [{ ...ref, type: 'turn.started' },
        { ...ref, type: 'turn.terminal', status: 'completed', disposition: 'reusable' }] };
    } } },
    runOptions: { quiet: true, routeGraphEvents: false, eventNow: now, deps: { root, inProcessHandlers: { 'ta-decide': async ({ input }) => {
      const prior = (input as { prior?: { receipt?: { verified?: boolean; missionId?: string } } }).prior;
      return prior?.receipt?.verified && prior.receipt.missionId === 'doctor-mission'
        ? { ok: true, outcome: 'done', result: 'LIGHT_PASS', evidence: { verb: 'decide', head: 'doctor-head' }, undo: 'none' }
        : { ok: false, outcome: 'failed', error: 'pregate missed the verified hand receipt' };
    } } } },
  })] });
  try {
    const result = await runDoctorHandoff({ ...fixture, stopKey,
      dispatch: (action) => { legacy.push(action); return { outcome: 'legacy-dispatch' }; },
      dispatchPregate: (graph) => dispatchDoctorFleetGraph({ runId: fixture.runId, stopKey, graph,
        fleet: { fleet, runtime: 'synthetic-hand', owner: 'OP', sleep: () => Bun.sleep(5),
          host: fixtureHost } }) });
    expect(legacy).toEqual([]);
    expect(elsOps).toEqual([]);
    expect(turns).toEqual(['hand']);
    expect(result).toMatchObject({ status: 'acted', outcome: 'fleet-graph-done', graph: {
      ok: true, graphId: 'doctor-fleet-pregate', runtime: 'synthetic-hand',
      verbOutputs: [{ nodeId: 'pregate', verb: 'decide', outcome: 'done', result: 'LIGHT_PASS', evidence: { verb: 'decide', head: 'doctor-head' } }] } });
    expect([...loadRunLedger(fixture.runId, fixture.dir)!].reverse().find((entry) => entry.event === 'doctor-rx')?.data)
      .toMatchObject({ status: 'completed', stopKey, outcome: 'fleet-graph-done', executed: true });
  } finally {
    store.close();
  }
}, 60_000);
