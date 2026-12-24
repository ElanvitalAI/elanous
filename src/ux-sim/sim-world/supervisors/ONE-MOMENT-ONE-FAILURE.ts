import { hostHealthTick, hostObservation, loadHostObservationPolicy } from '../../../kit/host-liveness/observations.js';
import type { WorldHostCognitionEvent, WorldHostObservationEvent } from '../../../resource-ledger/world-ledger-events.js';
import { simWorldScenarios as landed } from './GOAL-ONE-MOMENT-ONE-FAILURE-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...landed[0]!,
  id: 'ONE-MOMENT-ONE-FAILURE',
  async run(ctx) {
    try {
      const core = await landed[0]!.run(ctx);
      if (!core.ok) return core;
      const p = loadHostObservationPolicy();
      const base = Date.parse('2026-12-22T23:06:00.000Z');
      const n = p.downAfterConsecutiveFail;
      // E1 is the closest wrong input: n failures, but closer than the probe timeout.
      // U1 independently drives the same two C1 cases and checks the tick's writes and receipt.
      for (const row of ['E1', 'U1'] as const) {
        for (const c of [
          { name: 'clustered', seconds: Array.from({ length: n }, (_, i) => i * p.probeTimeoutSec / (n + 1)), health: 'ready' },
          { name: 'separate', seconds: Array.from({ length: n }, (_, i) => i * 60), health: p.downHealth },
        ]) {
          const observation = (sec: number, ok: boolean, host = 'worker') => hostObservation({
            host, signal: 'probe', ok, source: 'guardian:lease-probe',
            at: new Date(base + sec * 1000).toISOString(), ...(ok ? {} : { rc: 255 }),
          });
          const events: (WorldHostObservationEvent | WorldHostCognitionEvent)[] = [
            observation(-110, true), ...c.seconds.map(s => observation(s, false)),
            ...['other-a', 'other-b', 'other-c'].map(h => observation(c.seconds.at(-1)!, true, h)),
          ];
          let health = 'ready';
          let calls = 0;
          const writes: string[] = [];
          const report = hostHealthTick({
            now: new Date(base + (c.seconds.at(-1)! + 5) * 1000), policy: p,
            rows: () => [{ host: 'worker', health, reason: null, hq: false }],
            events: () => events,
            probe: () => { calls++; return []; },
            record: rows => { events.push(...rows); },
            write: (host, to) => { writes.push(`${host}:${to}`); health = to; return health; },
          });
          const expectedWrites = c.health === 'ready' ? [] : [`worker:${p.downHealth}`];
          if (calls !== 0 || report.probed.length !== 0)
            return simWorldFailure(`${row} ${c.name}: the tick unexpectedly probed a recently observed worker; expected 0 probes, observed ${calls} calls and ${JSON.stringify(report.probed)}.`);
          if (row === 'E1' && health !== c.health)
            return simWorldFailure(`E1 ${c.name}: the tick chose the wrong health; expected ${c.health}, observed ${health}.`);
          if (row === 'U1') {
            const observedWrites = JSON.stringify(writes);
            if (health !== c.health || observedWrites !== JSON.stringify(expectedWrites))
              return simWorldFailure(`U1 ${c.name}: the tick did not apply the correct health; expected ${c.health} and writes ${JSON.stringify(expectedWrites)}, observed ${health} and writes ${observedWrites}.`);
            const applied = report.applied.map(t => `${t.host}:${t.to}`);
            if (JSON.stringify(applied) !== JSON.stringify(expectedWrites) || report.failed.length !== 0)
              return simWorldFailure(`U1 ${c.name}: the tick did not verify the real write; expected applied ${JSON.stringify(expectedWrites)} and 0 failed, observed ${JSON.stringify(applied)} and ${report.failed.length} failed.`);
            const acted = events.filter(e => e.event === 'world-host-cognition' && e.host === 'worker' && e.result === 'acted').length;
            if (acted !== expectedWrites.length)
              return simWorldFailure(`U1 ${c.name}: the tick did not record its applied action; expected ${expectedWrites.length} acted rows, observed ${acted}.`);
          }
          ctx.recorder.event('one.moment.entry', { row, case: c.name, health, writes, applied: report.applied });
        }
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`The tick measurement did not complete; expected a completed tick, observed ${String(error)}.`);
    }
  },
}];
