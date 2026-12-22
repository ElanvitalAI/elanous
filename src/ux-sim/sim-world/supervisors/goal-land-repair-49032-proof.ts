import { equal } from 'node:assert/strict';
import { LandWorld } from '../../land-graph-world.js';
import { loadHostHealPolicy, runHostHeal, type HealPorts } from '../../../kit/host-liveness/host-heal-act.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49032-PROOF',
  title: 'Late LAN discovery respects RES ownership and only a clean same-head receipt admits #49032',
  async run(ctx) {
    const events: { event: string }[] = [];
    const policy = loadHostHealPolicy();
    const ports: HealPorts = {
      record: rows => events.push(...rows),
      delegate: (_host, due) => {
        equal(due, '2026-12-18T00:30:00.000Z');
        return true;
      },
      reup: () => { throw new Error('Unexpected reconnect during RES ownership'); },
      routeAway: () => { throw new Error('Unexpected route change'); },
    };
    const tick = (at: string, alt: string | null) => runHostHeal({
      stateRoot: ctx.universeRoot, now: new Date(at), policy, downHealth: 'down', events, ports,
      hosts: [{ host: 'host-a', health: 'down', downSince: '2026-12-18T00:00:00Z',
        lanAddress: null, evidence: { class: 'tailnet-tcp-blocked', alt, at } }],
    })[0]!;
    const first = tick('2026-12-18T00:00:00Z', null);
    equal(first.step, 'delegate');
    equal(first.ok, true);
    const before = tick('2026-12-18T00:29:59Z', 'lan-ok(192.168.1.9)');
    const due = tick('2026-12-18T00:30:00Z', 'lan-ok(192.168.1.9)');
    ctx.recorder.event('host.heal.delegation', { first, before, due });
    equal(before.step, null);
    equal(before.why.includes('RES owns it until 2026-12-18T00:30:00.000Z'), true);
    equal(due.step, null);
    equal(due.why.includes('super-cover'), true);
    equal(events.length, 1);

    for (const outcome of ['stale-head', 'baseline-failing-focused', 'merge-conflict', 'landed']) {
      const world = new LandWorld(ctx.seed, outcome === 'merge-conflict'
        ? { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) } : {});
      try {
        const pr = world.add({
          number: 49032, files: ['src/kit/host-liveness/host-heal-act.ts'],
          ...(outcome === 'stale-head' && { receiptHead: 'b043eac7c3d43bdd67bc4d7fdf16f7fc27f9e852' }),
          ...(outcome === 'baseline-failing-focused' && { focused: { pass: 1, fail: 1 } }),
        });
        await world.tick();
        const merged = world.merges.get(pr.number) ?? 0;
        const observed = merged ? 'landed' : world.lastClass(pr.number);
        ctx.recorder.event('land.host-heal.admission', { observed, merged });
        equal(observed, outcome);
        equal(merged, outcome === 'landed' ? 1 : 0);
        equal(world.violations.length, 0);
      } finally {
        world.dispose();
      }
    }
    return { ok: true };
  },
}];
