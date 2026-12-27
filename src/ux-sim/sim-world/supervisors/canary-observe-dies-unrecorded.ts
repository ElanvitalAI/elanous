import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { harvestCanary, observeCanary, type Ports } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-OBSERVE-DIES-UNRECORDED', title: 'An observation that dies during policy loading remains visible',
  async run(ctx) {
    const root = ctx.universeRoot, sha = 'a'.repeat(40);
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
    const req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const opened = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    assert.ok(opened.ok);
    assert.ok(closeRequest(io, { ...req, id: opened.id }, { rc: 0, target: sha }));
    const db = canaryLedger(root);
    try {
      db.query('INSERT INTO probes VALUES (?,?)').run(opened.id, JSON.stringify({ kind: 'fleet-canary', installSha: sha, host: 'one', spot: false, goal: `implement-${sha.slice(0,12)}-1`, stage: 'S10', reason: 'ok', owner: 'OP', sha, pr: 1, ms: 1, detail: '' }));
      const hosts = ['one','two','three'].map(host => ({ host, preemptible: false, source: 'ledger', roles: ['hand'], readiness: { verdict: 'ready', failed: [], passed: ['base','work_tree','git_identity','eln_version','gh','codex'], at: new Date().toISOString() }, hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 0, ncpu: 8, note: null }));
      const facts = { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts } as unknown as Ports['facts'];
      const base = parse(readFileSync('graphs/policies/fleet-canary.yaml', 'utf8'));
      const ports: Ports = { facts, sleep: async () => {}, canaryPolicy: stringify({ ...base, observe_min: 0.001 }), observe: async args => {
        // A launched child enters the real observation door and dies before its policy can load.
        await assert.rejects(observeCanary(root, args[0]!, args[1]!, Number(args[2]), { canaryPolicy: ':' }));
      } };
      await harvestCanary(root, opened.id, ports);
      const rows = () => (db.query('SELECT row FROM results WHERE installSha=? ORDER BY goal').values(sha) as [string][]).map(([r]) => JSON.parse(r)).filter(r => r.observed);
      assert.equal(rows().length, 2, 'one row for each of two launched observations');
      assert.deepEqual(rows().map(r => r.reason), ['observe/started', 'observe/started']);
      await Bun.sleep(100);
      await harvestCanary(root, opened.id, ports);
      assert.deepEqual(rows().map(r => [r.host, r.goal, r.stage, r.reason]), [
        ['two', `repair-aaaaaaaaaaaa-2`, 'dead', 'observe/dead'],
        ['three', `repair-aaaaaaaaaaaa-3`, 'dead', 'observe/dead'],
      ], 'expired policy-read deaths retain their names');
      await harvestCanary(root, opened.id, ports);
      assert.equal(rows().length, 2, 'repeated harvest does not duplicate rows');
      ctx.recorder.step('dead-observations-retain-names');
      return { ok: true };
    } finally { db.close(); }
  },
}];
