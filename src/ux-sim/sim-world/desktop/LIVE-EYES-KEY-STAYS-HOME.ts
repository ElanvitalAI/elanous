// LIVE-EYES-KEY-STAYS-HOME — the page receives only the WebRTC answer and session number.
// The live service, clock, microphone and pictures are made up by LIVE-EYES-TALK's shipped entry;
// this scene never calls a paid provider.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { liveEyesKeyPlan } from '../../../live-eyes/key.js';
import { world } from './LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

const until = async (what: string, seen: () => boolean): Promise<void> => {
  const deadline = Date.now() + 8_000; // not-policy: bounded scene patience
  while (!seen()) {
    assert.ok(Date.now() < deadline, `expected ${what}; observed timeout`);
    await Bun.sleep(10); // wait-reason: the made-up page completes its shipped entry on another turn
  }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-KEY-STAYS-HOME', title: 'The live key stays in the daemon',
  async run(ctx) {
    const key = 'made-up-key-that-must-not-be-seen';
    const refused = world(join(ctx.universeRoot, `refused-${ctx.seed}`), { refuse: 401 });
    const missing = world(join(ctx.universeRoot, `missing-${ctx.seed}`), { keyed: false });
    const first = world(join(ctx.universeRoot, `busy-${ctx.seed}`));
    const opened: Array<Awaited<ReturnType<typeof refused.press>>> = [];
    try {
      // U1/C1/E1: the made-up provider repeats the key, but the daemon's refusal is fixed
      // before it crosses the shipped HTTP entry or reaches a log-like page response.
      const talk = await refused.press(); opened.push(talk);
      await until('the refused live talk', () => talk.view().phase === 'ended');
      const refusedText = refused.replies.join('\n');
      assert.equal(refusedText.includes(key), false, `C1 expected no key in the page answer; observed ${refusedText}`);
      assert.match(refusedText, /Settings/, 'E1 expected one plain Settings sentence in the refusal');
      assert.equal(refused.fromPage.some((event) => JSON.stringify(event).includes(key)), false, 'C1 expected no key in page messages');

      // C2: the person's daemon asks only for OPENAI_API_KEY, and names the missing owner key.
      const absent = await missing.press(); opened.push(absent);
      await until('the missing-key refusal', () => absent.view().phase === 'ended');
      const absentText = missing.replies.join('\n');
      assert.match(absentText, /own OpenAI key/i, `C2 expected the person's missing key; observed ${absentText}`);
      assert.equal(absentText.includes(key), false, 'C1 expected the missing-key answer not to contain a key');

      // E2: the daemon owns the single opening slot, even when the page presses twice.
      const one = await first.press(); opened.push(one);
      await until('the first live session', () => one.view().money !== null);
      const two = await first.press(); opened.push(two);
      await until('the second-start refusal', () => two.view().phase === 'ended');
      assert.match(first.replies.at(-1) ?? '', /busy|open/i, `E2 expected a busy refusal; observed ${first.replies.at(-1)}`);

      const person = liveEyesKeyPlan(['OPENAI_LIVE_TRIAL_KEY', 'OPENAI_API_KEY'], false);
      const hq = liveEyesKeyPlan(['OPENAI_LIVE_TRIAL_KEY', 'OPENAI_API_KEY'], true);
      assert.equal(person.name === hq.name, false, 'C1 expected the person and headquarters key homes to remain distinct');
      assert.equal(person.name, 'OPENAI_API_KEY', "C2 expected a person's own OpenAI key; observed the policy trial key");
      assert.equal(hq.name, 'OPENAI_LIVE_TRIAL_KEY', 'C2 expected headquarters to use the policy installation key');
      ctx.recorder.event('desktop.live-eyes-key-stays-home', { seed: ctx.seed });
      return { ok: true };
    } finally { for (const talk of opened) (await talk).end(); }
  },
}];
