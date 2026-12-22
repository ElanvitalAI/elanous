import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { harvestCanary, verifyCanary } from '../../../worker/fleet-canary.js';
import { capsule, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { git } from '../fleet/spot-edge-conductor.js';
import { loadFleetConductorPolicy, nodeRead, nodeReport, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { canaryPolicy } from '../../../kit/pr-steward/fleet-canary.js';
import { openRequest, closeRequest, loadRailPolicy } from '../../../kit/stage-ledger/rail.js';
import { bulkHeld, canaryLedger, launchIfOpen } from '../../../worker/fleet-canary-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-CANARY-OBSERVE-DELAY-SCENE-PROOF', title: 'Late canary harvest opens only on a later observation',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const policy = loadFleetConductorPolicy();
    const rule = canaryPolicy();
    assert.deepEqual(rule.gates, [0]);
    const devices: CapsuleDevice[] = [];
    await capsule(root, 'implement', 'bash', '', { spot: true, ready: d => devices.push(d) });
    const { host, hq, seams } = devices[0]!;
    git(hq, ['config', 'user.name', 'SimKit']);
    git(hq, ['config', 'user.email', 'sim@example.invalid']);
    const sha = git(hq, ['rev-parse', 'HEAD']).trim();
    const facts = resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') });
    let harvest: Promise<string> | undefined;
    const now = Date.now(), at = (min: number) => new Date(now + min * 60_000);
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'sim' };
    const req = openRequest(io, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'sim' } }, at(0));
    assert(req.ok, JSON.stringify(req));
    assert(closeRequest(io, { ...req, kind: 'rail', door: 'rail run', actor: 'graph:rail' }, { rc: 0, target: sha }, at(0)));
    const db = canaryLedger(root);
    let starts = 0, launches = 0;
    try {
      const ports: ConductorPorts = {
        boards: () => [], boardList: () => [], throughput: () => ({ lands: null, target: null }),
        boardSet: () => false, brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => { throw Error('unexpected dispatch'); }, readBatch: () => null,
        pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
        prView: () => null, prReady: () => false, mail: () => true,
        fleetLead: {
          sinceInstall: () => [], railNow: () => false,
          canary: async request => {
            starts++;
            // Dispatch returns while the capsule is still running. Only harvest owns the lease and results.
            harvest = harvestCanary(root, request, {
              sleep: async () => {},
              facts: { ...facts, hosts: [{ host, preemptible: true, source: 'ledger', roles: ['hand'],
                readiness: { verdict: 'ready', failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: at(0).toISOString() }, hq: false, paid: false,
                paidApproved: false, health: 'healthy', priority: 0, ncpu: 8, note: null }] },
              device: () => ({ repo: hq, seams, gh: args => {
                if (args[1] === 'create' && args.includes('--draft')) return 'https://sim.invalid/pull/1';
                assert.equal(args[1], 'close');
                return '';
              } }),
            });
          },
        },
      };
      const tick = async (min: number) => {
        const d = { dir, now: at(min), policy, ports, runId: 'tick-' + min };
        await nodeRead(d); nodeReport(d);
        const row = db.query('SELECT row FROM chain WHERE run=?').get(d.runId) as { row: string };
        assert(row);
        const observed = JSON.parse(row.row);
        ctx.recorder.event('observe', observed);
        return observed;
      };
      await tick(1); // dispatch canary
      assert.equal(starts, 1);
      const missing = await tick(2); // first observation, before mission completes
      assert.equal(missing.fact, 'fleet-canary-pending');
      assert(!missing.actions.includes('fleet-bulk-open'));
      assert(!bulkHeld(root));
      assert.equal(launchIfOpen(root, () => launches++), true);
      assert.equal(db.query('SELECT 1 FROM results WHERE installSha=?').get(sha), null);
      assert.equal(await harvest, sha);
      const verified = verifyCanary(root, sha);
      assert.equal(verified.passed, rule.required, JSON.stringify(verified));
      assert(!bulkHeld(root));
      assert.equal(launchIfOpen(root, () => launches++), true);
      const opened = await tick(3);
      assert.equal(opened.fact, 'fleet-canary-open');
      assert(opened.actions.includes('fleet-bulk-open'));
      assert.equal(launchIfOpen(root, () => launches++), true);
      assert.equal(launches, 3);
      assert.equal(starts, 1);
      return { ok: true };
    } finally { db.close(); await harvest; }
  },
}];
