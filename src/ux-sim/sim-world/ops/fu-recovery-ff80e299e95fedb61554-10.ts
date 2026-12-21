// FU-RECOVERY-FF80E299E95FEDB61554-10 — "Fleet canary below target": canary_pass_ratio 0 · bulk_hold_hours 21.05 · stall 10.2 min.
// Drives the real fleet-lead supervision (nodeRead/nodeReport) and the real canary ledger hold against a fake rail install that is
// 21.05h old whose only canary result is a lease timeout (no regression reason). Literals are independent of product output.
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeReport, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { openRequest, closeRequest, loadRailPolicy } from '../../../kit/stage-ledger/rail.js';
import { bulkHeld, canaryLedger, launchIfOpen } from '../../../worker/fleet-canary-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-FF80E299E95FEDB61554-10',
    title: 'A 21h canary hold with zero passes is bounded, opened and escalated',
    async run(ctx) {
      const root = ctx.universeRoot, dir = join(root, 'loop-agents/fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const policy = loadFleetConductorPolicy();
      const start = Date.now(), at = (min: number) => new Date(start + min * 60_000);
      const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'sim' };
      const sha = 'd'.repeat(40), calls: string[] = [];
      // The reported install: verified 21.05h (1263 min) before the observation.
      const req = openRequest(io, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'sim' } }, at(-1263));
      assert(req.ok, JSON.stringify(req));
      assert(closeRequest(io, { ...req, kind: 'rail', door: 'rail run', actor: 'graph:rail' }, { rc: 0, target: sha }, at(-1263)));
      const db = canaryLedger(root);
      try {
        const ports: ConductorPorts = {
          boards: () => ['0.4.23'], boardList: () => [], throughput: () => ({ lands: null, target: null }),
          boardSet: () => false, brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }),
          launch: () => { throw Error('unexpected dispatch'); }, readBatch: () => null,
          pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
          prView: () => null, prReady: () => false, mail: (key, _, to) => { calls.push(to + '/' + key.split(':')[0]); return true; },
          fleetLead: {
            sinceInstall: () => [], railNow: () => false,
            // The probe starts 1262 min ago and never harvests — the lease (45 min) is long expired.
            canary: async request => {
              assert.equal(db.query('UPDATE installs SET started=? WHERE request=? AND installSha=?').run(at(-1262).getTime(), request, sha).changes, 1);
              calls.push('canary');
            },
          },
        };
        const tick = async (min: number) => {
          const d = { dir, now: at(min), policy, ports, runId: 'tick-' + min };
          await nodeRead(d); nodeReport(d);
          const row = db.query('SELECT row FROM chain WHERE run=?').get(d.runId) as { row: string } | null;
          if (!row) throw Error('missing fleet supervisor chain');
          ctx.recorder.event('observe', JSON.parse(row.row));
          return JSON.parse(row.row);
        };
        await tick(0);
        const held = await tick(1);
        // The reported shape: nothing passed, the hold is 21h old, the failed probe is a lease timeout (not a regression).
        if (held.health.canary_pass_ratio !== 0 || !(held.health.bulk_hold_hours > 21 && held.health.bulk_hold_hours < 21.1))
          return simWorldFailure('Reported failure shape not reproduced', JSON.stringify(held.health));
        assert.equal(held.failed.reason, 'lease expired');
        assert.deepEqual(calls.filter(c => c !== 'TC/fleet-autopsy' && c !== 'OP/fleet-stall'), ['canary']);
        // Autopsy to the owner and the stall to OP fire once the chain is 1264 min old (limit 60).
        assert(calls.includes('TC/fleet-autopsy'));
        assert(calls.includes('OP/fleet-stall'));
        assert(held.age > 1263 && held.age < 1265, 'stall age ' + held.age);
        // A lease timeout is no regression: the ledger hold past hold_min (15) expires into one audited decision and opens.
        if (bulkHeld(root)) return simWorldFailure('Bulk stayed held 21h without a regression result', JSON.stringify(held));
        assert.equal((db.query('SELECT COUNT(*) AS n FROM decisions WHERE installSha=?').get(sha) as { n: number }).n, 1);
        assert.equal(launchIfOpen(root, () => calls.push('wave')), true);
        const opened = await tick(2);
        assert.equal(opened.fact, 'fleet-canary-open');
        assert.equal(opened.health.bulk_hold_hours, 0);
        assert(opened.actions.includes('fleet-bulk-open'));
        assert(!opened.actions.includes('fleet-bulk-hold'));
        assert.equal(calls.filter(c => c === 'canary').length, 1);
        return { ok: true };
      } finally { db.close(); }
    },
  },
];
