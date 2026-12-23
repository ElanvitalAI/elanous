import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { idlePolicy, runIdleCapacity } from '../../../kit/res-organs/idle-capacity.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { lifecycleHold, machineLifecycle, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import type { SimWorldScenario } from '../types.js';
import { idleFixture } from './guardian-idle-while-queued.js';

/** Replay of 2026-12-23: 03:08 the guardian closed a fixed VM at its 300 GB cap, 03:24 the idle-capacity probe reopened it with the
 *  disk still short. The real lifecycle graph and the real idle-capacity pass share one state root; only the cloud is synthetic. */
async function world(run: (w: ReturnType<typeof build>) => Promise<void>) {
  const w = build();
  try { await run(w); } finally { rmSync(w.root, { recursive: true, force: true }); }
}
function build() {
  const root = mkdtempSync(join(tmpdir(), 'hold-cause-'));
  const s = { health: 'ready', freeGb: 34, calls: [] as string[] };
  const start = Date.parse('2026-12-22T18:07:00Z');
  let minute = 0;
  const now = () => new Date(start + minute * 60_000);
  const host = () => ({ ...idleFixture().hosts[1]!, host: 'worker', paid: true, paidApproved: true, preemptible: false, roles: [],
    registryHealth: s.health, diskFreeMb: s.freeGb * 1024, readiness: { verdict: 'ready', at: now().toISOString(), failed: [] } }) as unknown as HostFact;
  const doors: MachineDoors = {
    async provision() { throw Error('no replacement'); }, async join() {}, async verify() { return true; },
    live() { s.calls.push('open'); s.health = 'ready'; }, withdraw() {}, busy: () => false, retire() {}, async deleteDevice() {},
    async terminate() {}, async reuse() {}, escalate(step) { if (step.startsWith('disk:')) s.calls.push('alarm'); },
    growDisk: async () => ({ outcome: 'capped', volumeGb: 300 }), reclaim: async () => s.freeGb,
    hold() { s.calls.push('hold'); s.health = 'degraded'; },
  };
  /** One hourly lifecycle pass; at the cap the missing replacement fails it, as it did that night. */
  const guard = async () => {
    minute += 1;
    await machineLifecycle(root, host(), { measuredAt: now().toISOString(), outcome: 'ready' }, doors).catch(() => {});
  };
  /** Two pulses with fresh «ready» evidence between them: what made the probe reopen a degraded host. */
  const pulses = () => {
    let reprobes = 0;
    for (let i = 0; i < 2; i++) {
      minute += 3;
      const f = idleFixture();
      runIdleCapacity(root, now(), { post: () => 1, reprobe: () => { reprobes++; return true; },
        clearReady: h => { s.calls.push('reopen ' + h.host); s.health = 'ready'; return true; } },
      { ...f, desk: { ...f.desk!, at: now().toISOString() }, hosts: [...f.hosts.map(h => ({ ...h, loadAt: now().toISOString() })), host()],
        held: h => lifecycleHold(root, h.host) }, idlePolicy(root));
    }
    return reprobes;
  };
  return { root, s, guard, pulses, state: (row: string) => writeFileSync(join(root, 'machine-lifecycle/worker.json'), row) };
}

export const holdScenes = {
  'replay: closed at the disk cap, the ready probe leaves it closed': () => world(async ({ root, s, guard, pulses }) => {
    await guard();
    assert.deepEqual([s.calls, s.health], [['hold', 'alarm'], 'degraded']);
    assert.equal(lifecycleHold(root, 'worker'), 'disk at the cap');
    assert.equal(pulses(), 0);
    assert.deepEqual([s.calls, s.health], [['hold', 'alarm'], 'degraded']);
  }),
  'the cause is gone: the graph that closed it opens it': () => world(async ({ root, s, guard }) => {
    await guard();
    s.freeGb = 120;
    await guard();
    assert.deepEqual([s.calls, s.health, lifecycleHold(root, 'worker')], [['hold', 'alarm', 'open'], 'ready', null]);
  }),
  'nobody holds it: the ready probe still reopens a stale «degraded»': () => world(async ({ s, pulses }) => {
    s.health = 'degraded'; s.freeGb = 120;
    assert.equal(pulses(), 1);
    assert.deepEqual([s.calls, s.health], [['reopen worker'], 'ready']);
  }),
  'edge: reopened by someone else while the disk is short, closed again without a second alarm': () => world(async ({ s, guard }) => {
    await guard();
    s.health = 'ready';
    await guard();
    await guard();
    assert.deepEqual([s.calls, s.health], [['hold', 'alarm', 'hold'], 'degraded']);
  }),
  'edge: a machine handing over its work, and an unreadable state, stay closed': () => world(async ({ s, guard, pulses, state }) => {
    await guard();
    for (const row of ['{"at":"","failures":0,"successor":"fresh"}', '{']) {
      state(row);
      s.health = 'degraded';
      assert.equal(pulses(), 0);
      assert.equal(s.health, 'degraded');
    }
  }),
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOLD-RELEASED-BY-ITS-CAUSE-PROOF',
  title: 'A server closed for its disk opens only when the disk is no longer short',
  async run(ctx) {
    for (const [name, scene] of Object.entries(holdScenes)) { await scene(); ctx.recorder.event('hold-cause', { scene: name }); }
    return { ok: true };
  },
}];
