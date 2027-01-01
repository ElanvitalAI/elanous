import assert from 'node:assert/strict';
import { createLiveEyes, type LiveEyesPolicy } from '../../../live-eyes/session.js';
import { handleLiveEyes, LIVE_EYES_PATH } from '../../../nexus/api/live-eyes.js';
import type { SimWorldScenario } from '../types.js';

const minute = 0.06;
const policy: LiveEyesPolicy = {
  model: 'scene-live-model',
  voice: { ko: 'scene-ko', other: 'scene-other' },
  sessions_url: 'https://scene.invalid/live/sessions',
  watch_url: 'wss://scene.invalid/live/sessions/{id}/attach',
  keys: ['OPENAI_LIVE_TRIAL_KEY'],
  usd_per_minute: { voice: 0.05, seeing: 0.01, standby: 0.01 },
  day_limit_usd: minute * 2,
  frame_every_ms: 1000,
  quiet_end_s: 1000,
  page_gone_s: 1000,
  watch_must_open_s: 8,
  note_every_s: 15,
};

type FakeWorld = ReturnType<typeof makeWorld>;
function makeWorld(root: string) {
  let at = 0;
  let tick: (() => void) | undefined;
  let posts = 0;
  const toService: Record<string, unknown>[] = [];
  const eyes = createLiveEyes({
    root,
    policy,
    now: () => at,
    keyOf: async () => 'member-scene-key',
    post: async (_url, init) => {
      posts += 1;
      assert.equal(init.headers.authorization, 'Bearer member-scene-key', 'C2 expected the house key to stay at the daemon boundary');
      return Response.json({ session: { id: `scene-session-${posts}` }, transport: { sdp: 'v=0 answer' } });
    },
    attach: (_url, key, events) => {
      assert.equal(key, 'member-scene-key', 'C2 expected the member computer to receive no house key');
      events.open();
      return { send: (event: Record<string, unknown>) => toService.push(event), close: () => {} };
    },
    everySecond: (run) => { tick = run; return () => { tick = undefined; }; },
  });
  const call = async (body: Record<string, unknown>) => {
    const response = await handleLiveEyes(new Request(`http://scene${LIVE_EYES_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), eyes, async () => ({ stopped: true }));
    return JSON.parse(await response.text()) as Record<string, unknown>;
  };
  return {
    call,
    toService,
    run() { tick?.(); },
    set(seconds: number) { at = seconds * 1000; },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-1BCB1B62166F7822E914-19048-PROOF',
  title: "A member's talk reserves each minute before it starts and stops at zero credits",
  async run(ctx) {
    const world: FakeWorld = makeWorld(ctx.universeRoot);
    const started = await world.call({ do: 'start', sdp: 'v=0 member offer', private: false });
    assert.equal(started.ok, true, 'C1 expected a member talk to open with two minutes of credit');
    assert.equal(started.today, 0, 'C1 expected no credit to be consumed before the first minute starts');

    world.set(60);
    world.run();
    const firstMinute = await world.call({ do: 'beat', id: String(started.id) });
    assert.equal(firstMinute.on, true, 'C1 expected the talk to remain on while its second minute is reserved');
    assert.equal(firstMinute.usd, 0.060000000000000005, 'C1 expected exactly one minute of credit after one minute');

    world.set(120);
    world.run();
    const exhausted = await world.call({ do: 'beat', id: String(started.id) });
    assert.equal(exhausted.on, false, 'C1 expected the talk to end before a minute it cannot pay for starts');
    assert.equal(exhausted.why, 'day-limit', 'C1 expected zero remaining credits, not a success or unknown state');
    assert.equal(exhausted.usd, 0.12000000000000001, 'C1 expected the two reserved minutes to be charged independently');
    assert.equal(world.toService.filter(event => event.type === 'session.close').length, 1, 'C1 expected one close at credit exhaustion');

    const second = await world.call({ do: 'start', sdp: 'v=0 second offer', private: false });
    assert.equal(second.ok, false, 'C1 expected a second talk not to open with the last credits already reserved');
    assert.equal(second.why, 'day-limit', 'C1 expected the last-credit race to refuse the second talk');
    assert.equal(world.toService.filter(event => event.type === 'session.close').length, 1, 'C1 expected no second service session');

    ctx.recorder.event('GOAL-FU-RECOVERY-1BCB1B62166F7822E914-19048-PROOF.C1', {
      minuteCredits: 2,
      chargedAfterFirstMinute: minute,
      exhaustedAtSeconds: 119,
      secondTalk: 'refused',
      houseKey: 'daemon-only',
    });
    return { ok: true };
  },
}];
