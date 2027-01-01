import assert from 'node:assert/strict';
import { join } from 'node:path';
import { world } from '../desktop/LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63337-PROOF',
  title: 'A live talk hides the keys page while retaining filtered names',
  async run(ctx) {
    const subject = world(join(ctx.universeRoot, `live-eyes-${ctx.seed}`), {
      secretPage: true,
      names: async () => ['릴리스', 'private@example.com'],
    });
    const talk = await subject.press();
    try {
      const deadline = Date.now() + 8000; // source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts
      while ((subject.posted.length === 0 || talk.view().blind === null) && Date.now() < deadline) {
        await Bun.sleep(10); // wait-reason: the real page opens its session asynchronously
      }
      assert.equal(subject.posted.length, 1, 'expected one live session');
      const instructions = String(subject.posted[0]!.body.session.instructions);
      assert.match(instructions, /릴리스/, 'expected the allowed name');
      assert.doesNotMatch(instructions, /private@example\.com/, 'expected the email to be filtered');
      subject.service({ type: 'session.started' });
      assert.equal(talk.view().phase, 'on', 'expected the live voice to continue');
      assert.equal(talk.view().blind, 'secret-page', 'expected the keys page to stay hidden');
      assert.equal(subject.frames(), 0, 'expected no keys-page picture');
      return { ok: true };
    } finally {
      talk.end();
    }
  },
}];
