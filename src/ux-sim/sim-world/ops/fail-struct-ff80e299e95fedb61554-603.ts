// FAIL-STRUCT-FF80E299E95FEDB61554-603 — "Fleet canary below target" x5 (canary_pass_ratio 0 · fleet otherwise healthy).
// On 12-22 an install whose only result was a lease timeout expired its hold into one audited decision and the fleet opened, yet
// director-catch raised "Fleet canary below target" on every tick. The measured ratio must stay 0; only the repeated alarm ends once
// the install is decided open. Before the decision the alarm still rings.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeReport, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { observeAxes } from '../../../kit/director-catch/axes.js';
import { openRequest, closeRequest, loadRailPolicy } from '../../../kit/stage-ledger/rail.js';
import { bulkHeld, canaryLedger, launchIfOpen } from '../../../worker/fleet-canary-ledger.js';
import { simWorldFailure, type SimWorldScenarioOutcome, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-FF80E299E95FEDB61554-603',
    title: 'A canary decided open keeps its measured ratio and stops repeating its alarm',
    async run(ctx) {
      // The reported install first: its probes never answered, so the lease ran out. Then an install whose probes did answer.
      const lease = await decidedOpen(ctx, join(ctx.universeRoot, 'lease'), false);
      return lease.ok ? decidedOpen(ctx, join(ctx.universeRoot, 'answered'), true) : lease;
    },
  },
];

async function decidedOpen(ctx: SimWorldScenarioContext, root: string, answered: boolean): Promise<SimWorldScenarioOutcome> {
      const dir = join(root, 'loop-agents/fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const policy = loadFleetConductorPolicy();
      const start = Date.now(), at = (min: number) => new Date(start + min * 60_000);
      const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'sim' };
      const sha = 'd'.repeat(40), calls: string[] = [];
      // The reported install: verified 16h (960 min) before the observation.
      const req = openRequest(io, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'sim' } }, at(-960));
      assert(req.ok, JSON.stringify(req));
      assert(closeRequest(io, { ...req, kind: 'rail', door: 'rail run', actor: 'graph:rail' }, { rc: 0, target: sha }, at(-960)));
      const db = canaryLedger(root);
      try {
        const ports: ConductorPorts = {
          boards: () => ['0.4.24'], boardList: () => [], throughput: () => ({ lands: null, target: null }),
          boardSet: () => false, brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }),
          launch: () => { throw Error('unexpected dispatch'); }, readBatch: () => null,
          pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
          prView: () => null, prReady: () => false, mail: (key, _, to) => { calls.push(to + '/' + key.split(':')[0]); return true; },
          fleetLead: {
            sinceInstall: () => [], railNow: () => false,
            canary: async request => {
              assert.equal(db.query('UPDATE installs SET started=? WHERE request=? AND installSha=?').run(at(-959).getTime(), request, sha).changes, 1);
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
        const alarms = (now: Date) => {
          const hit: string[] = [];
          observeAxes(root, now.getTime(), null, null, () => 1, line => hit.push(line), []);
          return hit.filter(line => line === 'Fleet canary below target').length;
        };
        const pending = await tick(0);
        if (pending.health.canary_pass_ratio !== null || alarms(at(0)) !== 0)
          return simWorldFailure('Pending probes must not produce a ratio or alarm', JSON.stringify(pending.health));
        if (answered) {
        db.query('INSERT INTO results VALUES (?, ?, ?)').run(sha, 'probe-one', JSON.stringify({ goal: 'probe-one', stage: 'verify', reason: 'focused test failed' }));
        db.query('INSERT INTO results VALUES (?, ?, ?)').run(sha, 'probe-two', JSON.stringify({ goal: 'probe-two', stage: 'launch' }));
        db.query('INSERT INTO results VALUES (?, ?, ?)').run(sha, 'probe-three', JSON.stringify({ goal: 'probe-three', stage: 'ship', reason: 'ship refused' }));
        }
        const waiting = await tick(1);
        if (waiting.health.canary_pass_ratio !== 0 || alarms(at(1)) !== 1)
          return simWorldFailure('An undecided install must ring', JSON.stringify(waiting.health));
        if (!answered) {
          const rows = (db.query('SELECT row FROM results WHERE installSha=?').all(sha) as { row: string }[]).map(r => JSON.parse(r.row) as { goal: string; stage: string; reason: string });
          assert.deepEqual(rows.map(({ goal, stage, reason }) => ({ goal, stage, reason })), [{ goal: 'lease', stage: 'timeout', reason: 'lease expired' }]);
        } else {
        let evidence = '';
        observeAxes(root, at(1).getTime(), null, null, () => 1, (line, _ref, detail) => {
          if (line === 'Fleet canary below target') evidence = detail;
        }, []);
        const healthFile = JSON.parse(readFileSync(join(root, 'loop-agents/fleet-lead/last-tick.json'), 'utf8'));
        const expectedFailures = [
          { goal: 'probe-one', stage: 'verify', reason: 'focused test failed' },
          { goal: 'probe-three', stage: 'ship', reason: 'ship refused' },
          { goal: 'probe-two', stage: 'launch' },
        ];
        const actualFailures = healthFile.canary_failures?.slice().sort((a: {goal: string}, b: {goal: string}) => a.goal.localeCompare(b.goal));
        if (healthFile.canary_install_sha !== 'dddddddddddddddddddddddddddddddddddddddd' ||
          JSON.stringify(actualFailures) !== JSON.stringify(expectedFailures))
          return simWorldFailure('Fleet canary below target: last-tick lacks complete probe diagnostics', evidence);
        const diagnostic = JSON.parse(evidence);
        if (diagnostic.canary_install_sha !== sha || !diagnostic.canary_failures?.some((r: any) =>
          r.goal === 'probe-one' && r.stage === 'verify' && r.reason === 'focused test failed') ||
          !diagnostic.canary_failures?.some((r: any) => r.goal === 'probe-two' && r.stage === 'launch' && r.reason === undefined))
          return simWorldFailure('Canary finding lacks actual probe diagnostics', evidence);
        db.query('INSERT INTO results VALUES (?, ?, ?)').run(sha, 'probe-pass', JSON.stringify({ goal: 'probe-pass', stage: 'S10', reason: 'ok' }));
        const mixed = await tick(1.5);
        if (mixed.health.canary_pass_ratio !== 1 / 4 || alarms(at(1.5)) !== 1)
          return simWorldFailure('A passing probe must preserve the measured ratio and alarm', JSON.stringify(mixed.health));
        db.query('DELETE FROM results WHERE installSha=? AND goal=?').run(sha, 'probe-pass');
        }
        // The hold past hold_min (15) expires into one audited decision row and opens (a lease timeout is no regression).
        if (bulkHeld(root, true)) return simWorldFailure('Bulk stayed held 16h without a regression result', 'bulk held');
        assert.equal((db.query('SELECT COUNT(*) AS n FROM decisions WHERE installSha=?').get(sha) as { n: number }).n, 1);
        assert.equal(launchIfOpen(root, () => calls.push('wave')), true);
        // The fleet is healthy and open: 4 goals done in the last hour, 0 failed, no hold, canary decided open.
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(['a','b','c','d'].map(id =>
          [id, { id, status: 'done', at: at(1).toISOString(), progressAt: at(1).toISOString() }])), batches: {} }));
        const report = await tick(2);
        if (report.health.fleet_goals_done_per_hour !== 4 || report.health.failed_1h !== 0)
          return simWorldFailure('Healthy fleet shape not reproduced', JSON.stringify(report.health));
        if (report.fact !== 'fleet-canary-open') return simWorldFailure('Install not open', JSON.stringify(report));
        if (report.health.canary_pass_ratio !== 0 || report.health.canary_decided_open !== true)
          return simWorldFailure('The measured ratio must stay as it was', JSON.stringify(report.health));
        if (alarms(at(2)) !== 0) return simWorldFailure('The alarm repeats on an install decided open', JSON.stringify(report.health));
        let refused = !answered;
        if (answered) {
          db.query('INSERT INTO results VALUES (?, ?, ?)').run(sha, 'broken', '{');
          try { await tick(3); } catch { refused = true; }
        }
        if (!refused) return simWorldFailure('An unreadable result must not become an invented cause', 'malformed result was accepted');
        return { ok: true };
      } finally { db.close(); }
}
