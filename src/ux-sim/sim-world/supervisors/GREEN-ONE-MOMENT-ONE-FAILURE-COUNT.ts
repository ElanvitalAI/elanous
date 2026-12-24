import { judgeHostHealth, loadHostObservationPolicy } from '../../../kit/host-liveness/observations.js';
import type { WorldHostObservationEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-ONE-MOMENT-ONE-FAILURE-COUNT', title: 'Five failures in one moment count once',
  async run(ctx) {
    const p = loadHostObservationPolicy();
    const base = Date.parse('2026-12-22T23:06:00.000Z');
    const row = (ms: number, ok: boolean, host = 'worker'): WorldHostObservationEvent => ({
      event: 'world-host-observation', at: new Date(base + ms).toISOString(), by: 'GUARDIAN', host,
      signal: 'probe', ok, source: 'guardian:lease-probe', ...(ok ? {} : { rc: 255 }),
    }) as WorldHostObservationEvent;
    const offsets = [1860, 1965, 2134, 2139, 2486];
    const hosts = [{ host: 'worker', health: p.readyHealth, reason: null, hq: false }];
    const events = [row(-110_000, true), ...offsets.map(ms => row(ms, false)), ...['other-a', 'other-b', 'other-c'].map(h => row(2486, true, h))];
    const now = new Date(base + 3000);
    const countJudge = judgeHostHealth(hosts, events, { ...p, downAfterConsecutiveFail: 1 }, now);
    const openJudge = judgeHostHealth(hosts, events, p, now);
    const count = Number(countJudge.transitions[0]?.reason.match(/host-health: ([\d.]+) transport failures/)?.[1]);
    const errors: string[] = [];
    if (count !== 1) errors.push(`C1.1 failure count expected 1, observed ${count}`);
    if (count !== 1) errors.push(`U1.4 five-failure count expected 1, observed ${count}`);
    if (openJudge.transitions.length !== 0) errors.push(`U1.4 answering server closed: ${JSON.stringify(openJudge.transitions)}`);
    ctx.recorder.event('one-moment-count', { countJudge, openJudge, count });
    return errors.length ? { ok: false, reason: 'one-moment failure count or open-host promise failed', diff: errors.join('; ') } : { ok: true };
  },
}];
