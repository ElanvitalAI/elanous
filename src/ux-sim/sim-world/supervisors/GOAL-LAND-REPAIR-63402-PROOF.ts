import assert from 'node:assert/strict';
import { join } from 'node:path';
import { world } from '../desktop/LIVE-EYES-TALK';
import type { SimWorldScenario } from '../types';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63402-PROOF',
  title: 'Holding the microphone and hiding the video work together',
  async run(ctx) {
    const w = world(join(ctx.universeRoot, `live-repair-${ctx.seed}`));
    const talk = await w.press();
    try {
      const deadline = Date.now() + 5000;
      while (!w.frames() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(w.frames(), 'session opened');
      w.service({ type: 'session.started' });
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.notEqual(w.seeing(), null);
      talk.setTalkMode('hold');
      assert.equal(w.microphoneEnabled(), false);
      talk.holdToTalk(true);
      assert.equal(w.microphoneEnabled(), true);
      talk.pauseSeeing(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(w.seeing(), null);
      assert.equal(w.microphoneEnabled(), true);
      talk.holdToTalk(false);
      assert.equal(w.microphoneEnabled(), false);
      talk.pauseSeeing(false);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.notEqual(w.seeing(), null);
      assert.equal(w.microphoneEnabled(), false);
      return { ok: true };
    } finally { talk.end(); }
  },
}];
