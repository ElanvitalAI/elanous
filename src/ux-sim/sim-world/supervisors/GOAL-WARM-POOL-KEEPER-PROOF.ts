import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';
import type { WarmInput, WarmState } from '../../../res-graphs/warm-pool-keeper.js';
import { machineLifecycle, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldScenarios as lifecycleScenes } from './GOAL-REPLACED-MACHINE-DELETE-ASKS-PROOF.js';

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
async function offMachine(root: string, successor: boolean) {
  const dir = join(root, 'machine-lifecycle');
  mkdirSync(dir, { recursive: true });
  if (successor) writeFileSync(join(dir, 'old.json'), JSON.stringify({ at: '', failures: 0, successor: 'fresh' }));
  const calls: string[] = [];
  const doors: MachineDoors = {
    async provision() { calls.push('buy'); return 'fresh'; }, async join() { calls.push('join'); },
    async verify() { return true; }, live(host) { calls.push('live:' + host); },
    withdraw() { calls.push('withdraw'); }, busy() { return false; }, serving() { return true; },
    retire() { calls.push('retire'); }, async deleteDevice() { calls.push('delete-device'); },
    async terminate() { calls.push('terminate'); }, async reuse() { calls.push('reuse'); },
    escalate(message) { calls.push('ask:' + message.split(':')[0]); },
    async growDisk() { calls.push('grow'); return { outcome: 'grown', volumeGb: 250, targetGb: 300 }; },
    hold() { calls.push('hold'); },
  };
  const host = { host: 'old', paid: true, preemptible: false, paidApproved: true, hq: false,
    roles: ['gate'], health: 'healthy', registryHealth: 'ready', priority: 1, ncpu: 8,
    note: null, source: 'ledger', diskFreeMb: 25 * 1024 } as unknown as HostFact;
  await machineLifecycle(root, host, { measuredAt: new Date(1000).toISOString(), diskPercent: 90,
    outcome: 'not-ready', failed: ['disk'] }, doors);
  return calls;
}

async function offWarm(root: string) {
  const now = new Date('2026-12-21T18:00:00Z');
  const w = spotWorld(root, { now, deskRunning: () => ({}), placedBatches: () => ({}), stageSlots: () => ({ stages: {} }) });
  try {
    const dir = join(w.root, 'spot-workers');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'warm-input.json'), JSON.stringify({ at: +now, cut: +now + 60 * 60_000,
      publish: +now + 180 * 60_000, releaseLocalGreen: true, hosts: {}, approved: 8,
      spotMinutes: 3000, idleMinutes: 100, demand: {} }));
    const path = await w.walk('warm-pool-keeper', { ...w.deps(), stateRoot: root });
    const state = JSON.parse(readFileSync(join(dir, 'warm.json'), 'utf8'));
    return { path, state };
  } finally { w.restoreEnv(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WARM-POOL-KEEPER-PROOF', title: 'S9 release cut, fresh spots, immediate hit and scale-in',
  async run(ctx) {
    const root = ctx.universeRoot;
    const cases: { part: string; event: () => Promise<unknown>; expect: unknown }[] = [
      { part: 'C1.1 warm-pool-keeper scene', event: async () => { await cutScene(join(root, 'C1.1')); return 'green'; }, expect: 'green' },
      { part: 'C1.2 machine-lifecycle scene', event: async () => (await lifecycleScenes[0]!.run({ ...ctx, universeRoot: join(root, 'C1.2') })).ok, expect: true },
      { part: 'C1.2 original live-wiring test', event: async () => {
        const test = Bun.spawn([process.execPath, 'test', join(import.meta.dir, 'GOAL-MACHINE-LIFECYCLE-LIVE-WIRING-PROOF.test.ts')], {
          stdout: 'pipe', stderr: 'pipe', env: process.env,
        });
        const [stdout, stderr, exit] = await Promise.all([new Response(test.stdout).text(), new Response(test.stderr).text(), test.exited]);
        return exit === 0 ? 'green' : `live-wiring test failed (exit ${exit}): ${(stderr || stdout).match(/\d+ fail/)?.[0] ?? 'failure details unavailable'}`;
      }, expect: 'green' },
      { part: 'E1.1 spending path', event: () => offMachine(join(root, 'E1.1'), false), expect: ['grow', 'ask:replace'] },
      { part: 'E1.2 deletion path', event: () => offMachine(join(root, 'E1.2'), true), expect: ['ask:delete'] },
      { part: 'U1.1 warm-pool-keeper before switch', event: () => offWarm(join(root, 'U1.1')), expect: { path: ['reconcile', 'done'], state: { enabled: false } } },
      { part: 'U1.2 machine-lifecycle before switch', event: () => offMachine(join(root, 'U1.2'), false), expect: ['grow', 'ask:replace'] },
    ];
    const failures: string[] = [];
    for (const row of cases) {
      let observed: unknown;
      try { observed = await row.event(); } catch (e) { observed = e instanceof Error ? e.message : String(e); }
      if (JSON.stringify(observed) !== JSON.stringify(row.expect)) failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(observed)}`);
    }
    if (failures.length) throw Error(failures.join('\u2028'));
    return { ok: true };
  },
}];
