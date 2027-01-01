import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderLiveMoney } from '../../../../apps/pwa/src/components/look/LiveMoney.sim';
import { createLiveEyes, type LiveEyesPolicy, type WatchEvents } from '../../../live-eyes/session.js';
import { readRows, spentOn } from '../../../live-eyes/money.js';
import shippedPolicy from '../../../../graphs/policies/live-eyes.yaml';
import { handleLiveEyes } from '../../../nexus/api/live-eyes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'LIVE-EYES-MONEY-LINE', title: 'A live talk shows its cost and stops at the daily limit without its page',
  async run(ctx) {
    mkdirSync(join(ctx.universeRoot, 'device-door'), { recursive: true });
    writeFileSync(join(ctx.universeRoot, 'device-door', 'can-do.json'), '{"guests":false}', { mode: 0o600 });
    let now = Date.parse('2030-01-01T12:00:00Z');
    let tick = () => {};
    let events: WatchEvents | undefined;
    let stopped = 0;
    const policy = { ...(shippedPolicy as unknown as LiveEyesPolicy), page_gone_s: 10000, quiet_end_s: 10000, watch_must_open_s: 10000 }; // not-policy: isolate the spending limit from other timeouts in this simulated talk
    const eyes = createLiveEyes({ root: ctx.universeRoot, policy, now: () => now, keyOf: async () => 'fake',
      post: async () => Response.json({ session: { id: 'fake' }, transport: { sdp: 'v=0 answer' } }),
      attach: (_url, _key, watch) => { events = watch; queueMicrotask(() => watch.open()); return { send: () => { stopped++; }, close() {} }; },
      everySecond: (run) => { tick = run; return () => {}; },
    });
    const call = async (body: object) => {
      const response = await handleLiveEyes(new Request('http://localhost/v1/live-eyes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), eyes);
      return await response.json() as Record<string, any>;
    };
    const checks: Record<string, { ok: boolean; observed: unknown }> = {};
    const limit = await call({ do: 'set-limit', limit: 0.10 });
    const first = await call({ do: 'start', sdp: 'v=0 offer' });
    const secondDevice = await call({ do: 'start', sdp: 'v=0 offer' });
    now += 20_000;
    const clock = await call({ do: 'beat', id: first.id });
    const card = renderLiveMoney({ seconds: clock.seconds, usd: clock.usd, today: clock.today, limit: clock.limit });
    checks.card = { ok: card.includes('0:20') && card.includes('$0.02') && card.includes('Today $0.02') && card.includes('Remaining today $0.08'), observed: card };
    checks.clock = { ok: clock.usd > 0.023 && clock.usd < 0.024, observed: clock.usd };
    events?.event({ type: 'session.usage.updated', usage: { seconds: 60, active_seconds: 60 } });
    const reported = await call({ do: 'beat', id: first.id });
    checks.reported = { ok: Math.abs(reported.usd - 0.05) < 0.00001, observed: reported.usd };
    checks.warning = { ok: reported.limitWarning === true, observed: reported.limitWarning };
    checks.twoDevices = { ok: secondDevice.ok === false && secondDevice.why === 'busy', observed: secondDevice };
    now += 43_000;
    tick();
    const ended = await call({ do: 'beat', id: first.id });
    const refused = await call({ do: 'start', sdp: 'v=0 offer' });
    checks.limit = { ok: limit.limit === 0.10 && stopped === 1 && ended.why === 'day-limit' && refused.why === 'day-limit', observed: { limit, stopped, ended, refused } };
    const rows = readRows(ctx.universeRoot);
    checks.ledger = { ok: rows.length === 1 && spentOn(rows, new Date(now)) > 0.09, observed: rows };
    await call({ do: 'set-limit', limit: 0.20 });
    const afterRaise = await call({ do: 'start', sdp: 'v=0 offer' });
    checks.raise = { ok: afterRaise.ok === true, observed: afterRaise };
    if (afterRaise.ok) await call({ do: 'stop', id: afterRaise.id });
    now += 86400_000;
    await call({ do: 'set-limit', limit: 0.10 });
    const tomorrow = await call({ do: 'start', sdp: 'v=0 offer' });
    checks.tomorrow = { ok: tomorrow.ok === true, observed: tomorrow };
    if (tomorrow.ok) await call({ do: 'stop', id: tomorrow.id });
    const failed = Object.entries(checks).filter(([, check]) => !check.ok);
    return failed.length ? simWorldFailure(failed.map(([name, check]) => `${name}: expected true; observed ${JSON.stringify(check.observed)}`).join('; ')) : { ok: true };
  },
}];
