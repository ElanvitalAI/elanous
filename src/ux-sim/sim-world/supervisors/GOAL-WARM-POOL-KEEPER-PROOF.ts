import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';
import type { WarmInput, WarmState } from '../../../res-graphs/warm-pool-keeper.js';

export async function cutScene(root: string, enabled = true) {
  const cut = Date.parse('2026-12-22T04:00:00+09:00'), minute = 60_000;
  const w = spotWorld(root, { now: new Date(cut - 61 * minute), deskRunning: () => ({}),
    placedBatches: () => ({}), stageSlots: () => ({ stages: {} }) });
  const dir = join(w.root, 'spot-workers');
  mkdirSync(dir, { recursive: true });
  const deps = () => ({ ...w.deps(), warmEnabled: +w.now < cut - 60 * minute || enabled, stateRoot: root });
  const input: WarmInput = { at: +w.now, cut, publish: cut + 120 * minute, releaseLocalGreen: true,
    hosts: {}, approved: 8, spotMinutes: 3000, idleMinutes: 100, demand: {} };
  const tick = async () => {
    input.at = +w.now;
    writeFileSync(join(dir, 'warm-input.json'), JSON.stringify(input));
    assert.equal((await w.walk('warm-pool-keeper', deps())).at(-1), 'done');
    return JSON.parse(readFileSync(join(dir, 'warm.json'), 'utf8')) as WarmState;
  };
  const stage = 'warm/B-PREGATE';
  try {
    assert.equal((await tick()).target?.[stage], 1, 'normal floor');
    input.demand['B-FLEET'] = { forecast: 4, requests: [] };
    assert.equal((await tick()).target['warm/B-FLEET'], 4);
    input.demand = {};
    w.tick(1);
    assert.equal((await tick()).target?.[stage], 3, 'cut minus sixty');
    const blocked = deps();
    blocked.runRateUsd = () => Number.MAX_SAFE_INTEGER;
    assert.ok(!(await w.walk('guardian-spot-workers', blocked)).includes('launch'), 'money guard');
    const path = await w.walk('guardian-spot-workers', deps());
    // #52187: join and onboarding run inside the separate prepare graph.
    assert.deepEqual(path, ['facts', 'guard', 'decide', 'launch', 'report', 'done', 'prepare', 'done']);
    const workers = w.fleet().workers;
    assert.equal(workers.length, 3);
    assert.ok(workers.every(x => x.market === 'spot' && x.state === 'ready'));
    const sweep = () => {
      for (const x of workers) input.hosts[x.host] = { instanceId: x.instanceId!, capability: Object.fromEntries(
        ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'data_disk', 'build_smoke'].map(k => [k, { ok: true, at: w.now.toISOString() }])) };
    };
    w.tick(5);
    sweep();
    const first = workers[0]!.host;
    input.hosts[first]!.capability.gate_mirror!.ok = false;
    assert.equal((await tick()).warm['B-PREGATE']!.length, 2);
    sweep();
    assert.equal((await tick()).warm['B-PREGATE']!.length, 3);
    const ledger = join(w.root, 'onboard-ledger.json');
    const proof = readFileSync(ledger);
    writeFileSync(ledger, '[]');
    assert.equal((await tick()).warm['B-PREGATE']!.length, 0);
    writeFileSync(ledger, proof);
    input.approved = 0;
    assert.deepEqual((await tick()).retire, [], 'join grace');
    input.approved = 8;
    await tick();
    await w.walk('guardian-spot-workers', deps());
    w.tick(55);
    assert.equal((await tick()).warm['B-PREGATE']!.length, 0, 'stale probes');
    sweep();
    await tick();
    await w.walk('guardian-spot-workers', deps());
    input.demand['B-PREGATE'] = { forecast: 0, requests: ['cut'] };
    const hit = await tick();
    assert.ok(workers.some(x => x.host === hit.hits.cut));
    assert.equal(hit.target[stage], 4, 'reserve a refill');
    assert.deepEqual((await tick()).hits, hit.hits, 'same request retains assignment');
    assert.equal(w.calls.filter(c => c.startsWith('launch:')).length, 3);
    input.demand = {};
    input.wave = +w.now + 20 * minute;
    assert.equal((await tick()).target['warm/B-FLEET'], 2);
    input.approved = 0;
    assert.equal((await tick()).target['warm/B-FLEET'], 0);
    input.approved = 8;
    input.idleMinutes = 600;
    assert.equal((await tick()).target['warm/B-FLEET'], 0);
    input.idleMinutes = 100;
    w.tick(181);
    sweep();
    assert.equal((await tick()).retire.length, 2);
    await w.walk('guardian-spot-workers', deps());
    // #49548: even a single servable request protects the whole spot supply.
    assert.equal(w.fleet().workers.filter(x => x.state === 'ready').length, 3);
    assert.ok(w.events().some(e => e.kind === 'guard-deny' && String(e.deny).includes('Servable demand 1')));
    input.approved = 0;
    await tick();
    await w.walk('guardian-spot-workers', deps());
    assert.equal(w.fleet().workers.filter(x => x.state === 'ready').length, 0);
  } finally { w.restoreEnv(); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WARM-POOL-KEEPER-PROOF', title: 'S9 release cut, fresh spots, immediate hit and scale-in',
  async run(ctx) { await cutScene(ctx.universeRoot); return { ok: true }; },
}];
