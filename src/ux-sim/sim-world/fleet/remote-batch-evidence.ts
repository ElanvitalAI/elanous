// Done-when: a synthetic gate-host GREEN precedes one cross-host dispatch.
// Done-when: the conductor harvests a successful result from the dispatched host and batch ID.
import { writeFileSync } from 'node:fs';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export type RemoteBatchEvidence =
  | { readonly kind: 'gate'; readonly host: string; readonly verdict: 'GREEN' }
  | { readonly kind: 'batch'; readonly sourceHost: string; readonly destinationHost: string; readonly runId: string };

export const remoteBatchEvidenceScene: SimWorldScenario = {
  id: 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-5',
  title: 'Gate GREEN precedes a completed cross-host batch',
  async run(ctx) {
    // These hosts exist only in the fixture. Live placement uses the resource-facts route.
    const world = { source: 'sim-source', destination: 'sim-destination', gate: 'sim-gate' };
    const cell = 'SIM-REMOTE-PROBE';
    const pr = 50001;
    const policy = loadFleetConductorPolicy();
    const now = new Date('2026-12-07T00:00:00Z');
    const evidence = (row: RemoteBatchEvidence) => ctx.recorder.event('fleet.evidence', row);
    let launched: { host: string; id: string } | undefined;
    const ports: ConductorPorts = {
      boards: () => [],
      throughput: () => ({ lands: null, target: null }),
      boardList: () => [],
      boardSet: () => false,
      brain: async () => null,
      hosts: (purpose) => purpose === policy.placement.purpose ? [world.destination] : [],
      accountPin: () => ({ account: null, why: 'Synthetic batch' }),
      launch(host, id, goals) {
        if (launched || host !== world.destination || goals.length !== 1 || goals[0]?.cellId !== cell) {
          return { ok: false, detail: 'Unexpected synthetic dispatch' };
        }
        launched = { host, id };
        return { ok: true, detail: 'Synthetic dispatch accepted' };
      },
      readBatch(host, id) {
        if (host !== launched?.host || id !== launched.id) return null;
        return JSON.stringify({
          plan: { slots: { slots: 1 } },
          envelopes: [{ id: cell, state: 'done', summary: `CHILD_RESULT ${cell} pr=${pr} head=aaaaaaaaaaaa expect=green` }],
        });
      },
      pregateStart: () => ({ ok: false, detail: 'No follow-up pregate in this scene' }),
      pregatePoll: () => null,
      prView: () => null,
      prReady: () => false,
      mail: () => false,
    };
    const deps: ConductorDeps = { now, dir: ctx.universeRoot, runId: 'sim-conductor-run', policy, ports };
    const ledger: Ledger = {
      goals: { [cell]: {
        id: cell, version: '0.4.7', kind: policy.board.eligible.dispatchKinds[0] ?? '', world: 'fleet',
        priority: policy.board.priorities[0] ?? '', title: 'Remote probe', done: 'The probe completes on its assigned host',
        route: 'goal', why: 'Synthetic probe', status: 'verified', attempts: 0, at: now.toISOString(),
        goal: 'Complete the synthetic remote probe', triedHosts: [],
      } },
      batches: {}, pregates: {},
    };
    writeFileSync(ledgerPath(deps), JSON.stringify(ledger));
    evidence({ kind: 'gate', host: world.gate, verdict: 'GREEN' });
    const placed = nodePlace(deps);
    const harvested = nodeHarvest(deps);
    const observed = readLedger(deps);
    const batch = launched && observed.batches[launched.id];
    if (placed.outcome !== 'placed' || harvested.outcome !== 'ok' || batch?.state !== 'harvested'
      || batch.host !== world.destination || observed.goals[cell]?.status !== 'done' || observed.goals[cell]?.pr !== pr) {
      return { ok: false, diff: `Expected one successful remote batch: ${JSON.stringify({ placed, harvested, batch, goal: observed.goals[cell] })}` };
    }
    evidence({ kind: 'batch', sourceHost: world.source, destinationHost: batch.host, runId: batch.id });
    return { ok: true };
  },
};

export const simWorldScenarios = [remoteBatchEvidenceScene];
