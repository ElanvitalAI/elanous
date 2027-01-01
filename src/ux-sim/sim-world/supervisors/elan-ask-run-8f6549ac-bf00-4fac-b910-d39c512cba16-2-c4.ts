import assert from 'node:assert/strict';
import { createLiveEyes, type LiveEyesPolicy, type WatchEvents } from '../../../live-eyes/session.js';
import { handleLiveEyes, LIVE_EYES_PATH } from '../../../nexus/api/live-eyes.js';
import shippedPolicy from '../../../../graphs/policies/live-eyes.yaml';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-8F6549AC-BF00-4FAC-B910-D39C512CBA16-2-C4',
  title: 'Warning while the sentence is unfinished',
  async run(ctx) {
    // source: graphs/policies/live-eyes.yaml — synthetic two-minute budget, clock and rate.
    const policy: LiveEyesPolicy = { ...(shippedPolicy as unknown as LiveEyesPolicy), usd_per_minute: { voice: 1, seeing: 0, standby: 0 }, day_limit_usd: 2, quiet_end_s: 1000, page_gone_s: 1000 };
    let clock = new Date('2027-01-01T12:00:00Z').getTime();
    let tick: (() => void) | undefined;
    let events: WatchEvents | undefined;
    const sent: Record<string, unknown>[] = [];
    const eyes = createLiveEyes({ root: ctx.universeRoot, policy, now: () => clock, keyOf: async () => 'scene-key',
      post: async () => Response.json({ session: { id: 'scene' }, transport: { sdp: 'v=0 answer' } }),
      attach: (_url, _key, handlers) => { events = handlers; handlers.open(); return { send: (event) => sent.push(event), close() {} }; },
      everySecond: (run) => { tick = run; return () => {}; },
    });
    const call = async (body: Record<string, unknown>) => (await handleLiveEyes(new Request(`http://scene${LIVE_EYES_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), eyes)).json() as Promise<Record<string, unknown>>;
    try {
      const started = await call({ do: 'start', sdp: 'v=0 offer' });
      assert.equal(started.ok, true, 'talk starts');
      events?.event({ type: 'session.output_transcript.delta', delta: 'The sentence continues' });
      clock += 60_000;
      tick?.();
      assert.deepEqual(sent, [{ type: 'response.create', response: { instructions: 'Tell the person that the daily talk limit will be reached in one minute.' } }], 'daemon requests a warning one minute before the cap while the sentence is unfinished');
      events?.event({ type: 'session.output_transcript.delta', delta: ' without finishing' });
      clock += 60_000;
      tick?.();
      assert.equal((await call({ do: 'beat', id: started.id })).why, 'day-limit', 'daemon ends even while the sentence remains unfinished');
      assert.equal(sent.filter((event) => event.type === 'session.close').length, 1, 'daemon closes the service once');
      return { ok: true };
    } finally { eyes.shutdown(); }
  },
}];
