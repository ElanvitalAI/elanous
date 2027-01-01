import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MISSION-WAVE-VERIFY-COLLECT-PROOF',
  title: 'Verify registered missions and collect RESULT without losing blocked work',
  async run({ universeRoot, recorder }) {
    const missionHarvest = loadMissionHarvestPolicy();
    const start = new Date('2026-12-21T12:00:00Z');
    const cell = 'SIM-WAVE';
    const registration = { missionId: '11111111-aaaa-4bbb-8ccc-000000000001', host: 'sim-pad', cell,
      version: '0.4.24', priority: 'P0', title: 'Simulated mission', branch: 'OP/sim-wave',
      checkout: '~/sim/wave', base: 'main', seat: 'SIM', claim: false };
    for (const mode of ['pr', 'blocked', 'already', 'mismatch', 'malformed', 'unread', 'timeout']) {
      const dir = join(universeRoot, mode);
      assert(registerSupervisorMission(dir, missionHarvest, registration, start).ok);
      let reachable = mode !== 'timeout';
      let terminal = false, branchReads = 0, prReadable = mode !== 'unread';
      const summary = mode === 'blocked' ? `RESULT: ${cell} blocked=May I make tests stricter?`
        : mode === 'already' ? `RESULT: ${cell} already-done`
        : mode === 'malformed' ? 'RESULT: OTHER pr=42 head=abcdef0'
        : `RESULT: ${cell} pr=42 head=${'a'.repeat(40)}`;
      const ports = {
        readMission: () => !reachable ? { unreachable: 'mirror status unavailable' }
          : terminal ? { status: 'done', summary } : { status: 'running' },
        missionPushCheck: () => ({ ok: true }), missionBranch: () => { branchReads++; return { ahead: 0, head: 'a'.repeat(40) }; },
        prView: () => prReadable ? { state: 'OPEN', branch: registration.branch,
          head: (mode === 'mismatch' ? 'b' : 'a').repeat(40), isDraft: false, labels: [] } : null,
      } as unknown as ConductorPorts;
      const d = { dir, now: start, policy: loadFleetConductorPolicy(), missionHarvest, ports, runId: 'sim-wave' };
      nodeHarvest(d);
      let ledger = readLedger(d);
      const batch = `mission-${registration.missionId}`;
      assert.equal(!!ledger.batches[batch]!.adopted!.verifiedAt, mode !== 'timeout');
      assert.equal(ledger.goals[cell]!.status, 'placed');
      terminal = true;
      const later = { ...d, now: new Date(start.getTime() + missionHarvest.verifyMinutes * 60_000) };
      nodeHarvest(later);
      ledger = readLedger(d);
      if (mode === 'unread') {
        assert.equal(ledger.goals[cell]!.status, 'placed');
        assert(!ledger.pregates['42']);
        prReadable = true;
        nodeHarvest(later);
        ledger = readLedger(d);
      }
      if (['pr', 'unread'].includes(mode)) {
        assert.equal(ledger.goals[cell]!.pr, 42);
        assert.equal(ledger.pregates['42']!.state, 'queued');
      } else if (mode === 'already') {
        assert.equal(ledger.goals[cell]!.status, 'done');
        assert.equal(branchReads, 1, 'already-done must still verify branch facts');
      } else {
        assert.equal(ledger.goals[cell]!.status, 'card');
        assert(!ledger.pregates['42']);
      }
      if (mode !== 'already') assert.equal(branchReads, 0, 'structured results must not fall through to no-change');
      nodeHarvest(later); // persisted state, not process memory: no repeated collection after restart
      const rows = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(row => JSON.parse(row));
      assert.equal(rows.filter(row => row.kind === 'mission-result-collected').length, mode === 'timeout' ? 0 : 1);
      assert.equal(rows.filter(row => row.kind === 'mission-launch-verified').length, mode === 'timeout' ? 0 : 1);
      if (mode === 'timeout') {
        assert.equal(rows.filter(row => row.kind === 'mission-launch-unverified').length, 1);
        reachable = true; terminal = false;
        nodeHarvest(later);
        const recovered = readLedger(d);
        assert.equal(recovered.goals[cell]!.status, 'placed');
        assert(recovered.batches[batch]!.adopted!.verifiedAt);
      }
      recorder.event(mode, { status: ledger.goals[cell]!.status, branchReads, result: ledger.batches[batch]!.adopted!.result });
    }
    return { ok: true };
  },
}];
