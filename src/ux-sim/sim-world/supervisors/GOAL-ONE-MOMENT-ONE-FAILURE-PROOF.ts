// ONE-MOMENT-ONE-FAILURE · test universe: the shipped host judgement and policy over recorded observations.
// S: three failed probes in a row close a server. C: at 23:06:02 UTC on 12-22 five probes ran side by side and all broke within one second,
//    after the server had already answered with its load. That one moment closed it. Q: is one moment one failure, and is a dead server still closed?
import assert from 'node:assert/strict';
import { judgeHostHealth, loadHostObservationPolicy } from '../../../kit/host-liveness/observations.js';
import type { WorldHostObservationEvent } from '../../../resource-ledger/world-ledger-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-MOMENT-ONE-FAILURE-PROOF', title: 'Probes that break in the same moment count as one failure',
  async run(ctx) {
    try {
      const p = loadHostObservationPolicy(), base = Date.parse('2026-12-22T23:06:00.000Z');
      const judge = (failSec: readonly number[], okSec: readonly number[] = [-110]) => {
        const row = (sec: number, ok: boolean, host = 'worker') => ({ event: 'world-host-observation', at: new Date(base + sec * 1000).toISOString(), by: 'GUARDIAN', host,
          signal: 'probe', ok, source: 'guardian:lease-probe', ...(ok ? {} : { rc: 255 }) }) as WorldHostObservationEvent;
        const others = ['other-a', 'other-b', 'other-c'].map(h => row(Math.max(...failSec), true, h));
        const events = [...okSec.map(s => row(s, true)), ...failSec.map(s => row(s, false)), ...others];
        return judgeHostHealth([{ host: 'worker', health: 'ready', reason: null, hq: false }], events, p, new Date(base + (Math.max(...failSec) + 5) * 1000)).transitions.map(t => t.to);
      };
      const n = p.downAfterConsecutiveFail, gap = p.probeTimeoutSec;
      const seen = {
        recorded: judge([1.965, 2.139, 2.486, 2.134, 1.860]),
        // edges: a dead server failing pulse after pulse · side-by-side probes in each pulse · one failure short · an answer in between
        dead: judge(Array.from({ length: n }, (_, i) => i * 60)),
        deadInBursts: judge(Array.from({ length: n }, (_, i) => [i * 60, i * 60 + 0.3]).flat()),
        oneShort: judge(Array.from({ length: n - 1 }, (_, i) => [i * 60, i * 60 + 0.3]).flat()),
        answered: judge(Array.from({ length: n }, (_, i) => i * 60), [90]),
        atTheLimit: judge(Array.from({ length: n }, (_, i) => i * gap)),
      };
      ctx.recorder.event('one.moment', seen);
      const expected = { recorded: [], dead: [p.downHealth], deadInBursts: [p.downHealth], oneShort: [], answered: [], atTheLimit: [p.downHealth] };
      if (JSON.stringify(seen) !== JSON.stringify(expected))
        return simWorldFailure(`C1 failure moments were counted incorrectly; expected ${JSON.stringify(expected)}, observed ${JSON.stringify(seen)}.`);
      assert.deepEqual(seen, { recorded: [], dead: [p.downHealth], deadInBursts: [p.downHealth], oneShort: [], answered: [], atTheLimit: [p.downHealth] });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
