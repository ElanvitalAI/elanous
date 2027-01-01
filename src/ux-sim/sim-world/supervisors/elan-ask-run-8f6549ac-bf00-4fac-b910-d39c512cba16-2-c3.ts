import { createLiveEyes, type LiveEyesPolicy } from '../../../live-eyes/session.js';
import { handleLiveEyes, LIVE_EYES_PATH } from '../../../nexus/api/live-eyes.js';
import shippedPolicy from '../../../../graphs/policies/live-eyes.yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-8F6549AC-BF00-4FAC-B910-D39C512CBA16-2-C3',
  title: 'Concurrent devices share one daily limit',
  async run(ctx) {
    // source: graphs/policies/live-eyes.yaml — controlled rate and daily cap.
    const policy: LiveEyesPolicy = { ...(shippedPolicy as unknown as LiveEyesPolicy), usd_per_minute: { voice: 1, seeing: 0, standby: 0 }, day_limit_usd: 1 };
    const makeDevice = () => createLiveEyes({ root: ctx.universeRoot, policy, keyOf: async () => 'scene-key', post: async () => Response.json({ session: { id: 'fake' }, transport: { sdp: 'answer' } }), attach: (_url, _key, events) => { events.open(); return { send() {}, close() {} }; }, everySecond: () => () => {} });
    const first = makeDevice(), second = makeDevice();
    const start = async (eyes: ReturnType<typeof createLiveEyes>) => (await handleLiveEyes(new Request(`http://scene${LIVE_EYES_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'start', sdp: 'v=0 offer' }) }), eyes)).json() as Promise<{ ok: boolean }>;
    try {
      const answers = await Promise.all([start(first), start(second)]);
      if (answers.filter((answer) => answer.ok).length !== 1) return simWorldFailure('two devices must not each spend the full daily limit', 'two devices must not each spend the full daily limit');
      return { ok: true };
    } finally { first.shutdown(); second.shutdown(); }
  },
}];
