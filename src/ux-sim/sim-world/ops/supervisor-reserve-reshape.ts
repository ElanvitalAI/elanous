// SUPERVISOR-RESERVE-RESHAPE — replay the HQ ledger with an isolated clock and slot holders.
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyReserve } from '../../../loops/trigger-launch.js';
import { bounded, declsOf, ledgerPath, oldPack, readLedger, replay, runRate, SHIPPED, TICKS } from '../../../loops/fixtures/supervisor-reserve-replay.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPERVISOR-RESERVE-RESHAPE',
  title: 'Replay December 11 supervisor reserve partitions against the old pack',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'supervisors.json');
    copyFileSync(ledgerPath, path);
    const ledger = readLedger(path);
    for (const [id, from, to] of [
      ['1154-1238', '2026-12-11T02:54:00Z', '2026-12-11T03:38:00Z'],
      ['1300-1400', '2026-12-11T04:00:00Z', '2026-12-11T05:00:00Z'],
    ] as const) {
      const scene = ledger.scenes[id];
      if (scene?.from !== from || scene.to !== to) return simWorldFailure(id, 'Missing December 11 ledger window');
      const policy = classifyReserve(SHIPPED, declsOf(scene), ctx.universeRoot);
      const current = replay(policy, bounded(scene));
      const old = replay(oldPack(ledger.oldReserve), scene);
      const rate = runRate(current.stats, TICKS);
      const desk = current.stats.get('gate-desk');
      const fleet = current.stats.get('fleet-conductor');
      const evidence = { id, rate, desk, fleet, floorZero: current.floorZero, oldFloorZero: old.floorZero };
      ctx.recorder.event('supervisors.replay', evidence);
      if (policy.reserve?.mode !== 'partition' || !TICKS.some(g => (current.stats.get(g)?.started ?? 0) > 0)
        || rate < 0.9 || current.floorZero !== 0 || old.floorZero <= 0
        || [desk, fleet].some(s => !s || s.started <= 0 || s.capCoalesced !== 0 || s.deferTicks !== 0)) {
        return simWorldFailure(JSON.stringify(evidence), 'Supervisor execution, backlog or ordinary floor violated');
      }
    }
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });
    return { ok: true, reason: 'Both windows cleared 90% or better with no backlog or ordinary starvation. The old pack starved ordinary work in both.' };
  },
}];
