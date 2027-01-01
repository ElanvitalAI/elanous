import assert from 'node:assert/strict';
import { createLiveEyes, type LiveEyesPolicy, type WatchEvents } from '../../../live-eyes/session.js';
import { handleLiveEyes, LIVE_EYES_PATH } from '../../../nexus/api/live-eyes.js';
import shippedPolicy from '../../../../graphs/policies/live-eyes.yaml';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-DAEMON-LIMIT',
  title: 'Daemon warns and ends a talk at the shared daily limit',
  async run(ctx) {
    // source: graphs/policies/live-eyes.yaml — controlled prices and timeouts for this scene.
    const policy: LiveEyesPolicy = { ...(shippedPolicy as unknown as LiveEyesPolicy), usd_per_minute: { voice: 1, seeing: 0, standby: 0 }, day_limit_usd: 2, quiet_end_s: 1000, page_gone_s: 1000 };
    let now = new Date('2027-01-01T12:00:00Z').getTime();
    let tick: (() => void) | undefined;
    let events: WatchEvents | undefined;
    const sent: Record<string, unknown>[] = [];
    const eyes = createLiveEyes({
      root: ctx.universeRoot, policy, now: () => now,
      keyOf: async () => 'scene-key',
      post: async () => Response.json({ session: { id: 'scene' }, transport: { sdp: 'v=0 answer' } }),
      attach: (_url, _key, handlers) => { events = handlers; handlers.open(); return { send: (event) => sent.push(event), close: () => {} }; },
      everySecond: (run) => { tick = run; return () => { tick = undefined; }; },
    });
    const call = async (body: Record<string, unknown>) => (await handleLiveEyes(new Request(`http://scene${LIVE_EYES_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), eyes)).json() as Promise<Record<string, unknown>>;
    const start = await call({ do: 'start', sdp: 'v=0 offer' });
    assert.equal(start.ok, true, 'talk should start');
    const id = String(start.id);
    events?.event({ type: 'session.output_transcript.delta', delta: 'The sentence is still in progress' });
    now += 60_000;
    tick?.();
    assert.deepEqual(sent.filter((event) => event.type === 'response.create'), [{ type: 'response.create', response: { instructions: 'Tell the person that the daily talk limit will be reached in one minute.' } }], 'daemon should send a one-minute warning');
    tick?.();
    assert.equal(sent.filter((event) => event.type === 'response.create').length, 1, 'warning must not repeat');
    assert.equal((await call({ do: 'beat', id })).on, true, 'warning must not end the talk');
    now += 60_000;
    tick?.();
    const ended = await call({ do: 'beat', id });
    assert.equal(ended.why, 'day-limit', 'daemon should stop an unresponsive talk at the limit');
    assert.equal(sent.filter((event) => event.type === 'session.close').length, 1, 'daemon should close the service once');
    const other = createLiveEyes({
      root: ctx.universeRoot, policy, now: () => now,
      keyOf: async () => 'scene-key',
      post: async () => Response.json({ session: { id: 'other' }, transport: { sdp: 'v=0 answer' } }),
      attach: () => ({ send: () => {}, close: () => {} }),
      everySecond: () => () => {},
    });
    const secondDevice = await handleLiveEyes(new Request(`http://scene${LIVE_EYES_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'start', sdp: 'v=0 offer' }) }), other);
    assert.equal((await secondDevice.json() as { why?: string }).why, 'day-limit', 'second device should be refused on the same day');
    const raised = createLiveEyes({
      root: ctx.universeRoot, policy: { ...policy, day_limit_usd: 3 }, now: () => now,
      keyOf: async () => 'scene-key',
      post: async () => Response.json({ session: { id: 'raised' }, transport: { sdp: 'v=0 answer' } }),
      attach: () => ({ send: () => {}, close: () => {} }), everySecond: () => () => {},
    });
    const raisedStart = await handleLiveEyes(new Request(`http://scene${LIVE_EYES_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'start', sdp: 'v=0 offer' }) }), raised);
    assert.equal((await raisedStart.json() as { ok?: boolean }).ok, true, 'higher limit should allow a start on the same day');
    raised.shutdown();
    now += 86_400_000;
    assert.equal((await call({ do: 'start', sdp: 'v=0 offer' })).ok, true, 'next day should allow a start');
    eyes.shutdown();
    ctx.recorder.event('LIVE-EYES-DAEMON-LIMIT', { warning: true, stopped: true, secondDeviceRefused: true, nextDayAllowed: true });
    return { ok: true };
  },
}];
