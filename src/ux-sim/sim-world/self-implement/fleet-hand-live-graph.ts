// HETERO-M1-VERB-ON-HAND-TAB-5-2 — a pregate handoff runs as a fleet graph job on the shared hand node, dispatched by the
// run doctor. Real runDoctorHandoff · createWorkerFleet · createHandFleetDriver · runGraph in a temp universe; the only fakes
// are the hand turn transport and the pregate verb handler. Edge: a handoff without a pregate graph keeps the caller's dispatch.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { runDoctorHandoff } from '../../../self-implement/doctor-visit.js';
import { appendRunLedgerEntry, loadRunLedger, runLedgerDir } from '../../../self-implement/run-ledger.js';
import { createHandFleetDriver } from '../../../worker/fleet-hand.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HETERO-M1-VERB-ON-HAND-TAB-5-2';

const PREGATE_GRAPH = `apiVersion: elanous.dev/graph/v2
graph: { id: doctor-fleet-pregate, version: 1.0.0, layer: flow, purpose: Doctor reruns the pregate on a shared hand }
entry: hand
terminal: [done, failed]
nodes:
  - id: hand
    type: hand-mission
    with: { task: $input.task }
  - id: pregate
    type: execute
    contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence, undo] }
    with: { prior: $hand.result }
  - { id: done, type: gate }
  - { id: failed, type: gate }
edges:
  - { from: hand, on: outcome, map: { done: pregate, failed: failed, needs-human: failed, usage_limit: failed } }
  - { from: pregate, on: outcome, map: { done: done, failed: failed, rework: failed, needs-human: failed } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Pregate fleet jobs execute the shared hand graph instead of the legacy tab path',
  async run(ctx) {
    const root = join(ctx.universeRoot, `doctor-fleet-${ctx.engine}-${ctx.seed}`);
    mkdirSync(join(root, 'units'), { recursive: true });
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(join(root, 'units', 'recipes.yaml'), '{}\n');
    copyFileSync(new URL('../../../../graphs/units/verbs/execute.yaml', import.meta.url), join(root, 'units', 'verb-execute.yaml'));
    const graph = join(root, 'pregate.yaml');
    writeFileSync(graph, PREGATE_GRAPH);
    const dir = runLedgerDir(root);
    const runId = `run-5e5e5e5e-0000-4000-8000-${String(ctx.seed).padStart(12, '0')}`;
    const cell = (stopKey: string, extra: Record<string, unknown>) => appendRunLedgerEntry({ timestamp: new Date().toISOString(), runId,
      event: 'run-chart-cell', data: { device: 'run-supervisor', stopKey, observed: 'stalled', verdict: 'wait', action: 'wait', waitCount: 3,
        handoff: 'run-doctor', failureClass: 'implement-aborted', readStopKeys: [], why: 'stalled', ...extra } }, dir);
    appendRunLedgerEntry({ timestamp: new Date().toISOString(), runId, event: 'start', data: { feature: id } }, dir);

    const elsOps: string[] = [];
    const turns: string[] = [];
    const legacy: string[] = [];
    const now = () => new Date('2026-12-13T00:00:00Z');
    const store = new WorkerRegistryStore(':memory:', now);
    const fleet = createWorkerFleet({ store, now, drivers: [createHandFleetDriver(async (request) => {
      elsOps.push(request.op);
      throw new Error(`legacy tab path reached: ${request.op}`);
    }, {
      hand: { now, driver: { executeTurn(request) {
        turns.push(request.nodeId);
        const ref = { ts: now().toISOString(), sessionId: 'doctor-session', turnId: 'doctor-turn' };
        return { missionId: 'doctor-mission', turnId: ref.turnId, events: [{ ...ref, type: 'turn.started' },
          { ...ref, type: 'turn.terminal', status: 'completed', disposition: 'reusable' }] };
      } } },
      runOptions: { quiet: true, routeGraphEvents: false, eventNow: now, deps: { root, inProcessHandlers: { 'ta-execute': async ({ input }) => {
        const prior = (input as { prior?: { receipt?: { verified?: boolean; missionId?: string } } }).prior;
        return prior?.receipt?.verified && prior.receipt.missionId === 'doctor-mission'
          ? { ok: true, outcome: 'done', result: 'LIGHT_PASS', evidence: { verb: 'execute', head: 'doctor-head' }, undo: 'none' }
          : { ok: false, outcome: 'failed', error: 'pregate missed the verified hand receipt' };
      } } } },
    })] });
    const fleetInput = { fleet, runtime: 'synthetic-hand', owner: 'OP', sleep: () => Bun.sleep(5),
      host: { hostname: 'doctor-host', totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 } };
    const dispatch = (action: string) => { legacy.push(action); return { outcome: 'heal-graph-requested' }; };
    try {
      const pregateKey = `${runId}:pregate:1`;
      cell(pregateKey, { pregateGraph: graph });
      const live = await runDoctorHandoff({ runId, stopKey: pregateKey, dir, dispatch, fleet: fleetInput });
      const rx = [...(loadRunLedger(runId, dir) ?? [])].reverse().find((entry) => entry.event === 'doctor-rx')?.data;
      ctx.recorder.event('doctor-fleet.pregate', { live, elsOps, turns, legacy });
      const coreOk = live.status === 'acted' && live.outcome === 'fleet-graph-done'
        && elsOps.length === 0 && legacy.length === 0 && isDeepStrictEqual(turns, ['hand'])
        && live.graph?.ok === true
        && isDeepStrictEqual(live.graph.verbOutputs.map((v) => [v.nodeId, v.verb, v.outcome, v.result]), [['pregate', 'execute', 'done', 'LIGHT_PASS']])
        && rx?.status === 'completed' && rx.executed === true;
      if (!coreOk) return { ok: false, reason: 'pregate handoff did not run through the shared hand graph', diff: JSON.stringify({ live, elsOps, turns, legacy, rx }) };

      const waitKey = `${runId}:wait-streak:2`;
      cell(waitKey, {});
      const edge = await runDoctorHandoff({ runId, stopKey: waitKey, dir, dispatch, fleet: fleetInput });
      ctx.recorder.event('doctor-fleet.edge', { edge, legacy });
      const edgeOk = edge.status === 'acted' && edge.outcome === 'heal-graph-requested' && edge.graph === undefined
        && isDeepStrictEqual(legacy, ['reauthor-from-materialized']) && elsOps.length === 0 && turns.length === 1;
      return edgeOk ? { ok: true } : { ok: false, reason: 'a handoff without a pregate graph changed dispatch', diff: JSON.stringify({ edge, legacy }) };
    } finally {
      store.close();
    }
  },
}];
