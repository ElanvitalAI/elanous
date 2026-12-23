import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { isSpotFact } from '../../../kit/resource-facts/spot-fact.js';
import { fanout } from '../../../land-graph/win-scenario-fanout.js';
import { eligibleWinHosts, runScenario, type ScenarioTransport } from '../../../land-graph/win-scenario-runner.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic guardian facts and SSH/UIA events; admission, recipe validation,
// host locking, evidence verification, fanout reduction and receipts are real.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-FANOUT-VM-SPOT-HANDS-PROOF',
  title: 'One spot Windows VM runs one screen recipe without overlapping desktop work',
  async run(ctx) {
    const host = `sim-${randomUUID()}`;
    const facts = resolveFacts({ ledger: null, actors: [], policy: { hosts: { [host]: {
      roles: ['hand'], paid: true, paidApproved: true, hq: false, health: 'healthy',
      registryHealth: 'ready', preemptible: true,
      tags: ['os:windows', 'role:win-test', 'billing:spot'],
    } } } });
    assert.equal(facts.hosts.length, 1);
    assert(isSpotFact(facts.hosts[0]!));
    assert.deepEqual(eligibleWinHosts(facts.hosts), [host]);
    for (const change of [{ paidApproved: false }, { registryHealth: 'down' }, { hq: true }])
      assert.deepEqual(eligibleWinHosts(facts.hosts.map(h => ({ ...h, ...change }))), []);
    const frame = Buffer.from('synthetic masked Windows frame');
    const sha256 = createHash('sha256').update(frame).digest('hex');
    const store = winStore(ctx.universeRoot, () => 'b'.repeat(40));
    let release!: () => void, entered!: () => void;
    const hold = new Promise<void>(r => { release = r; });
    const started = new Promise<void>(r => { entered = r; });
    let deployments = 0;
    let evicted = false;
    const input = { root: ctx.universeRoot, store, pr: 117, head: 'a'.repeat(40),
      scenario: 'first-run-no-wsl', hosts: facts.hosts,
      transport(alias: string, dir: string): ScenarioTransport {
        assert.equal(alias, host);
        let steps: Parameters<ScenarioTransport['deploy']>[0] = [];
        return {
          async deploy(plan) {
            deployments++;
            steps = plan;
            assert.deepEqual(plan.map(s => s.id), ['install', 'first-window', 'no-wsl', 'doctor', 'atelier']);
            entered();
            if (deployments === 1) await hold;
            if (evicted) throw Error('synthetic spot eviction');
          },
          async *run() {
            for (const step of steps) yield JSON.stringify({ id: step.id, result: 'pass', ms: 1, sha256,
              ...(step.action === 'run_cli' ? { rc: 0 } : {}),
              ...(step.action === 'launch' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 1 } } : {}),
            });
          },
          async stop() { return true; },
          async fetch(files) { for (const file of files) writeFileSync(join(dir, file), frame); },
        };
      },
    };
    const target = { target: host, kind: 'ledger' as const, run: async () => ({ ...await runScenario(input) }) };
    const first = fanout([target]);
    try {
      await started;
      const overlapping = await fanout([target]);
      assert.equal(overlapping.result, 'fail');
      assert.match(overlapping.rows[0]!.error!, /already held/);
      assert.equal(deployments, 1);
      assert.deepEqual(store.show(117), []);
    } finally { release(); await first; }
    assert.equal((await first).result, 'pass');
    const receipt = store.show(117)[0]!;
    assert(receipt.result === 'pass');
    assert.equal(receipt.host, createHash('sha256').update(host).digest('hex'));
    const log = (await runScenario({ ...input, pr: 118 })).log!;
    const evidence = JSON.parse(readFileSync(join(ctx.universeRoot, winPolicy().receipt_dir, log), 'utf8'));
    assert.equal(evidence.rows.length, 5);
    assert.equal(evidence.reason, 'pass');
    evicted = true;
    assert.equal((await fanout([target])).result, 'fail');
    evicted = false;
    assert.equal((await fanout([target])).result, 'pass');
    assert.equal(deployments, 4);
    ctx.recorder.event('rtcu.spot-recipe', { recipe: input.scenario, passed: true, overlap: 'refused', eviction: 'failed', recovery: 'passed' });
    // No process lifecycle implementation changes: setsid, double-fork, sync-busy,
    // reaper, Windows child lifecycle and inherited-fd edges are not applicable.
    return { ok: true };
  },
}];
