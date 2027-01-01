import { admittedWorkers } from '../fleet/admitted-workers.js';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostBatchCapacity, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { runFleetHostMultiBatchProof } from '../supervisors/goal-fleet-host-multi-batch-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-HOST-MULTI-BATCH',
  title: 'Five simultaneous missions on a free 32-core fleet host',
  async run(ctx) {
    // Reuse the contract's cap override, capsule, harvest ordering, running-hot and hold checks.
    const proof = await runFleetHostMultiBatchProof(ctx);
    if (!proof.ok) return proof;

    const host = 'msb1';
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0 } }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
    const now = new Date('2026-12-17T00:00:00Z');
    const goals: Record<string, GoalRow> = {};
    for (let i = 0; i < 7; i++) {
      const id = `CELL-${i}`;
      goals[id] = { id, title: id, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal',
        done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: 'Make it real. Commit; push; gh pr create --draft.' };
    }
    // 28 / 32 exceeds the shared capacity limit; the hot host must launch nothing.
    for (const [load1, expected, waiting] of [[4, 5, 2], [28, 0, 7]] as const) {
      const dir = mkdtempSync(join(ctx.universeRoot, 'msb1-'));
      const runId = 'tick';
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: runId, paths: { local: { implement: 'mission' }, spot: {} }, limited: { local: false, spot: false } }));
      const unexpected = (): never => { throw new Error('Unexpected fleet port'); };
      let launches = 0;
      const d: ConductorDeps = { now, dir, runId, policy, ports: {
        boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
        pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected, prView: () => null,
        hosts: admittedWorkers([host], { [host]: load1 / 32 }), preemptible: () => false,
        batchHost: () => ({ hostname: host, cpus: 32, load1, totalRamMb: 131072, freeRamMb: 120000 }),
        accountPin: () => ({ account: null, why: 'sim' }), readBatch: unexpected, launch: unexpected,
        missionAvailable: () => ({ door: 'native', why: 'sim' }),
        readMission: (_host, _batch, id) => ({ status: 'running', id }),
        launchMission: () => ({ ok: true, id: `mission-${++launches}` }),
      } };
      const { slots } = hostBatchCapacity(d, host);
      const out = nodePlace(d);
      const ledger = readLedger(d);
      const placed = Object.values(ledger.batches).filter(b => b.host === host && b.state === 'placed');
      const queued = Object.values(ledger.goals).filter(g => g.status === 'verified').length;
      ctx.recorder.event('fleet.placement', { host, load1, slots, launches, queued, placed: placed.length });
      if ((expected > 0 && slots <= 0) || launches !== expected || placed.length !== expected || queued !== waiting) {
        return simWorldFailure(JSON.stringify({ load1, slots, expected, launches, queued, out }));
      }
      if (expected === 5) {
        const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
          .filter(e => e.kind === 'placed' && e.host === host && e.run === runId);
        const ids = new Set(events.map(e => e.batch));
        if (events.length !== 5 || ids.size !== 5 || placed.some(b => !ids.has(b.id))) {
          return simWorldFailure('Expected five distinct msb1 placement events matching the ledger: ' + JSON.stringify(events));
        }
      }
    }
    return { ok: true };
  },
}];
