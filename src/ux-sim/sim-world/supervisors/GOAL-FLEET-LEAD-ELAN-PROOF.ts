import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { loadFleetConductorPolicy, nodeRead, nodeReport, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { openRequest, closeRequest, loadRailPolicy } from '../../../kit/stage-ledger/rail.js';
import { acquireRailLock } from '../../../kit/stage-ledger/rail-desired.js';
import { bulkHeld, canaryLedger, launchIfOpen } from '../../../worker/fleet-canary-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-LEAD-ELAN-PROOF', title: 'Fleet repair through verified bulk release and stalled lease recovery',
  async run(ctx) {
    const graphs = join(import.meta.dir, '../../../../graphs');
    assert.deepEqual(lintAgentDir(join(graphs, 'loop-agents/fleet-lead')).errors, []);
    assert.equal(readGraphFile(join(graphs, 'triggers/fleet-conductor.yaml')).supervisors[0].ref, 'loop:fleet-lead@1');
    const map = loadLiaisonMap()!;
    assert.equal(map.actors.get('FLEET-LEAD')?.up, 'TC');
    assert.equal(map.kpiTree.stages.find(s => s.kpi === 'fleet_goals_done_per_hour')?.owner, 'FLEET-LEAD');
    const policy = loadFleetConductorPolicy();
    for (const mode of ['pass', 'fail', 'observe', 'noproof', 'lease']) {
      const root = join(ctx.universeRoot, mode), dir = join(root, 'loop-agents/fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const start = Date.now(), at = (min: number) => new Date(start + min * 60_000);
      const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'sim' };
      const install = (target: string, min: number) => {
        const req = openRequest(io, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'sim' } }, at(min));
        assert(req.ok, JSON.stringify(req));
        assert(closeRequest(io, { ...req, kind: 'rail', door: 'rail run', actor: 'graph:rail' }, { rc: 0, target }, at(min)));
      };
      const old = 'a'.repeat(40), sha = 'b'.repeat(40), calls: string[] = [];
      const db = canaryLedger(root);
      try {
        install(old, -5);
        let repair = '';
        let lastInstallAt = '';
        const ports: ConductorPorts = {
          boards: () => ['0.4.22'], boardList: () => repair ?
            [{ id: repair, status: 'yellow', priority: 'P0', owner: 'DSP', evidence: 'pr:1' }] : [], throughput: () => ({ lands: null, target: null }),
          boardSet: () => false, brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }),
          launch: () => { throw Error('unexpected dispatch'); }, readBatch: () => null,
          pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
          prView: () => null, prReady: () => false, mail: (key, _, to) => { calls.push(to + '/' + key.split(':')[0]); return true; },
          fleetLead: {
            lastInstallAt: () => lastInstallAt,
            sinceInstall: base => base === old ? ['fix (FLEET-REPAIR)'] : [],
            railNow: cell => { calls.push('rail.now/' + cell); return true; },
            canary: async request => {
              assert(!bulkHeld(root));
              assert.equal(db.query('UPDATE installs SET started=? WHERE request=? AND installSha=?').run(at(3).getTime(), request, sha).changes, 1);
              calls.push('canary');
            },
          },
        };
        const tick = async (min: number) => {
          const d = { dir, now: at(min), policy, ports, runId: 'tick-' + min };
          await nodeRead(d);
          nodeReport(d);
          const row = db.query('SELECT row FROM chain WHERE run=?').get(d.runId) as { row: string };
          assert(row, 'missing fleet supervisor chain');
          ctx.recorder.event(mode, JSON.parse(row.row));
          return JSON.parse(row.row);
        };
        const lock = acquireRailLock(join(root, 'rail'), 'sim', at(0));
        assert(lock.ok);
        assert.equal((await tick(0)).blocker, 'rail lock');
        assert.equal(calls.length, 0);
        lock.release();
        assert((await tick(1)).errors.includes('install spacing held: last install time unreadable'));
        function assertNoCalls(calls: string[]) {
        assert.deepEqual(calls, []);
        }
        assertNoCalls(calls);
        lastInstallAt = at(-1440).toISOString();
        await tick(1.5);
        assert.deepEqual(calls, ['rail.now/FLEET-REPAIR']);
        install(sha, 2);
        await tick(3);
        assert.equal(calls.at(-1), 'canary');
        if (mode !== 'lease') for (const [i, kind] of ['implement', 'repair', 'repair'].entries()) {
          const goal = kind + '-' + sha.slice(0, 12) + '-' + (i+1);
          // FLEET-CANARY-ONE-PROBE: fail breaks the gating implement probe · observe breaks a repair probe (reported, never held).
          const failed = (mode === 'fail' && i === 0) || (mode === 'observe' && i === 2);
          // noproof: S10/ok rows without a published sha/pr never open (same proof bar as verifyCanary).
          const proof = failed || mode === 'noproof' ? {} : { sha: 'c'.repeat(40), pr: 10 + i };
          db.query('INSERT INTO results VALUES (?, ?, ?)').run(sha, goal, JSON.stringify({ goal, stage: failed ? 'S1' : 'S10', reason: failed ? 'failed' : 'ok', owner: 'TC', ...proof }));
        }
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { a: { id: 'a', status: 'done', at: at(3).toISOString() }, b: { id: 'b', status: 'failed', at: at(3).toISOString() } } }));
        const row = await tick(mode === 'lease' ? 50 : 4);
        assert.equal(row.health.fleet_goals_done_per_hour, 1);
        assert.equal(row.health.fleet_fail_ratio, 0.5);
        assert.equal(launchIfOpen(root, () => calls.push('wave')), true);
        if (mode === 'noproof') {
          assert(!row.actions.includes('fleet-bulk-open'));
          assert.equal(row.fact, 'fleet-canary-pending');
          assert(!bulkHeld(root));
        } else if (mode === 'observe') {
          assert(row.failed && row.health.canary_pass_ratio < 1);
          assert(row.actions.includes('fleet-bulk-open'));
          assert(!row.actions.includes('fleet-bulk-hold'));
          assert(calls.some(c => c.endsWith('/fleet-autopsy')));
          assert.equal(row.blocker, null);
          assert(!bulkHeld(root));
        } else if (mode === 'pass') {
          assert.equal(row.health.canary_pass_ratio, 1);
          assert(row.actions.includes('fleet-bulk-open'));
          await tick(5);
          repair = 'FLEET-PRIORITY';
          const request = await tick(6);
          assert.equal(request.owner, 'DSP');
          assert.equal(request.blocker, repair);
          assert(calls.includes('TRAIN-MANAGER/fleet-priority'));
          repair = 'FLEET-SECOND';
          assert((await tick(7)).errors.includes('fleet-chain-push capped at 2'));
          assert.equal(calls.filter(c => c.startsWith('TRAIN-MANAGER/')).length, 1);
        } else {
          assert(row.failed && row.health.canary_pass_ratio < 1);
          assert(row.actions.includes('fleet-bulk-hold'));
          assert(!row.actions.includes('fleet-bulk-open'));
          assert(calls.some(c => c.endsWith('/fleet-autopsy')));
          assert(!calls.includes('OP/fleet-stall'));
          assert.equal((await tick(62)).age, 60);
          assert(!calls.includes('OP/fleet-stall'));
          assert((await tick(64)).age > 60);
          assert(calls.includes('OP/fleet-stall'));
          assert(!bulkHeld(root));
        }
        assert.equal(calls.filter(c => c === 'canary').length, 1);
      } finally { db.close(); }
    }
    return { ok: true };
  },
}];
