import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { idlePolicy, runIdleCapacity } from '../../../kit/res-organs/idle-capacity.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { lifecycleHold, machineLifecycle, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import { idleFixture } from './guardian-idle-while-queued.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51280', title: 'A disk hold is released only by a measured recovery',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, label: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part}: ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}.`);
    };
    const fixture = (part: string) => {
      const root = join(ctx.universeRoot, part); mkdirSync(root, { recursive: true });
      let minute = 0;
      const s = { health: 'ready', freeGb: 34, calls: [] as string[] };
      const now = () => new Date(Date.parse('2026-12-22T18:07:00Z') + minute * 60_000);
      const host = () => ({ ...idleFixture().hosts[1]!, host: 'worker', paid: true, paidApproved: true, preemptible: false, roles: [],
        registryHealth: s.health, diskFreeMb: s.freeGb * 1024, readiness: { verdict: 'ready', at: now().toISOString(), failed: [] } }) as unknown as HostFact;
      const doors: MachineDoors = {
        async provision() { throw Error('no replacement'); }, async join() {}, async verify() { return true; },
        live() { s.calls.push('open'); s.health = 'ready'; }, withdraw() {}, busy: () => false, retire() {}, async deleteDevice() {},
        async terminate() {}, async reuse() {}, escalate(step) { if (step.startsWith('disk:')) s.calls.push('alarm'); },
        growDisk: async () => ({ outcome: 'capped', volumeGb: 300 }), reclaim: async () => s.freeGb,
        hold() { s.calls.push('hold'); s.health = 'degraded'; },
      };
      const tick = async () => { minute++; try { await machineLifecycle(root, host(), { measuredAt: now().toISOString(), outcome: 'ready' }, doors); } catch (e) { if (!String(e).includes('failed at provision')) throw e; } };
      const pulses = () => {
        let reprobes = 0;
        for (let i = 0; i < 2; i++) {
          minute += 3; const f = idleFixture();
          runIdleCapacity(root, now(), { post: () => 1, reprobe: () => { reprobes++; return true; },
            clearReady: h => { s.calls.push('reopen ' + h.host); s.health = 'ready'; return true; } },
          { ...f, desk: { ...f.desk!, at: now().toISOString() }, hosts: [...f.hosts.map(h => ({ ...h, loadAt: now().toISOString() })), host()], held: h => lifecycleHold(root, h.host) }, idlePolicy(root));
        }
        return reprobes;
      };
      return { root, s, tick, pulses };
    };
    try {
      const c = fixture('C1');
      await c.tick(); c.pulses();
      check('C1', 'disk cap remains held after idle checks', [c.s.health, lifecycleHold(c.root, 'worker'), c.s.calls], ['degraded', 'disk at the cap', ['hold', 'alarm']]);
      c.s.freeGb = 0; await c.tick();
      check('C1', 'unmeasured disk does not release the hold', [c.s.health, lifecycleHold(c.root, 'worker'), c.s.calls], ['degraded', 'disk at the cap', ['hold', 'alarm']]);
      c.s.freeGb = 120; await c.tick();
      check('C1', 'measured disk recovery opens the host', [c.s.health, lifecycleHold(c.root, 'worker'), c.s.calls], ['ready', null, ['hold', 'alarm', 'open']]);

      const e = fixture('E1'); e.s.health = 'degraded'; e.s.freeGb = 120;
      const reprobes = e.pulses();
      check('E1', 'idle check reopens a ready host without any hold', [reprobes, e.s.health, e.s.calls], [1, 'ready', ['reopen worker']]);

      const u = fixture('U1');
      await u.tick(); u.pulses();
      check('U1', 'real lifecycle and idle checks keep disk hold', [u.s.health, lifecycleHold(u.root, 'worker'), u.s.calls], ['degraded', 'disk at the cap', ['hold', 'alarm']]);
      u.s.health = 'ready'; await u.tick();
      check('U1', 'still short and externally opened is held again without another alarm', [u.s.health, u.s.calls], ['degraded', ['hold', 'alarm', 'hold']]);
      u.s.freeGb = 0; await u.tick();
      check('U1', 'unmeasured disk remains held and is not opened', [u.s.health, lifecycleHold(u.root, 'worker'), u.s.calls], ['degraded', 'disk at the cap', ['hold', 'alarm', 'hold']]);
      u.s.freeGb = 120; await u.tick();
      check('U1', 'measured disk recovery opens the real lifecycle host', [u.s.health, lifecycleHold(u.root, 'worker'), u.s.calls], ['ready', null, ['hold', 'alarm', 'hold', 'open']]);
      ctx.recorder.event('disk-hold', { failures });
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } catch (error) {
      return simWorldFailure(`scene: expected the lifecycle to complete, observed ${String(error)}.`);
    }
  },
}];
