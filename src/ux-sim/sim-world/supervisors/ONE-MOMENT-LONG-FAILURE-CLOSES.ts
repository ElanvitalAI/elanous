// Regression: a continuous chain of close failures must not extend one moment forever.
import { failStreak, judgeHostHealth, loadHostObservationPolicy } from '../../../kit/host-liveness/observations.js';
import type { WorldHostObservationEvent } from '../../../resource-ledger/world-ledger-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-MOMENT-LONG-FAILURE-CLOSES', title: 'A long chain of close failures closes the host',
  async run(ctx) {
    const failures: string[] = [];
    try {
      const p = loadHostObservationPolicy();
      const gap = p.probeTimeoutSec, limit = p.downAfterConsecutiveFail;
      const step = gap - 1;
      if (step <= 0 || limit < 2) return simWorldFailure(`C1 policy cannot express this scene; expected gap > 1 and limit >= 2, observed gap ${gap} and limit ${limit}.`);
      const base = Date.parse('2026-01-01T00:00:00.000Z');
      const row = (sec: number, ok: boolean, host = 'worker'): WorldHostObservationEvent => ({
        event: 'world-host-observation', at: new Date(base + sec * 1000).toISOString(), by: 'GUARDIAN', host,
        signal: 'probe', ok, source: 'guardian:lease-probe', ...(ok ? {} : { rc: 255 }),
      }) as WorldHostObservationEvent;
      const judge = (seconds: number[]) => {
        const events = seconds.map(sec => row(sec, false));
        const last = seconds[seconds.length - 1]!;
        const all = [...events, ...['other-a', 'other-b', 'other-c'].map(host => row(last, true, host))];
        const result = judgeHostHealth([{ host: 'worker', health: p.readyHealth, reason: null, hq: false }], all, p, new Date(base + last * 1000));
        return { count: failStreak(events, p), transitions: result.transitions.map(t => `${t.host}:${t.to}`) };
      };
      const perMoment = Math.ceil(gap / step);
      const closeAt = (limit - 1) * perMoment + 1;
      const total = Math.max(closeAt + perMoment * limit, Math.ceil(gap * limit * 3 / step));
      const long = Array.from({ length: total }, (_, i) => i * step);
      const check = (part: string, label: string, observed: unknown, expected: unknown) => {
        if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${part} ${label}; expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
      };
      // Test every prefix, not merely the final state: the exact failure that closes is observable.
      const timeline = long.map((_, i) => judge(long.slice(0, i + 1)));
      const firstClosed = timeline.findIndex(x => x.transitions.includes(`worker:${p.downHealth}`)) + 1;
      check('C1', 'the host closed at the wrong failure', firstClosed, closeAt);
      for (let i = 0; i < timeline.length; i++) {
        const expected = i + 1 >= closeAt ? [`worker:${p.downHealth}`] : [];
        check('C1', `failure ${i + 1} had the wrong transition`, timeline[i]!.transitions, expected);
      }
      const cluster = Array.from({ length: limit }, (_, i) => i * (gap - 0.001) / (limit - 1));
      const single = judge(cluster);
      check('E1', 'one moment had the wrong failure count', single.count, 1);
      check('E1', 'one moment changed the open host', single.transitions, []);
      // Independently exercise the exported shipped judgement on the same long-run input.
      const universe = judge(long);
      check('U1', 'the shipped judgement did not close the host in the test universe', universe.transitions, [`worker:${p.downHealth}`]);
      ctx.recorder.event('one.moment.long', { gap, limit, step, closeAt, firstClosed, total, single, universe });
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } catch (error) {
      failures.push(`scene execution did not complete; expected completed judgement, observed ${String(error)}.`);
      return simWorldFailure(failures.join('\u2028'));
    }
  },
}];
