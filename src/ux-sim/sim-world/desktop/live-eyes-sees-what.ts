// LIVE-EYES-SEES-WHAT — partial evidence: a pause discards an in-flight picture.
import assert from 'node:assert/strict';
import { startFrames, type Seen } from '../../../../apps/pwa/src/lib/live-eyes/frames.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './LIVE-EYES-TALK.js';
import { join } from 'node:path';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-SEES-WHAT', title: 'A pause discards an in-flight picture',
  async run(ctx) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, 'document');
    let sent = 0, finish!: (seen: Seen) => void;
    const track = { requestFrame() { sent++; }, stop() {} };
    const canvas = { width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() {} }), captureStream: () => ({ getVideoTracks: () => [track] }) };
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
    const frames = startFrames(() => new Promise<Seen>((resolve) => { finish = resolve; }), 10000, () => {}); // not-policy: scene interval
    try {
      frames.pause(true);
      assert.equal(sent, 0, `expected no frame upon pause, observed ${sent}`);
      finish({ why: 'private' });
      await Promise.resolve(); await Promise.resolve();
      assert.equal(sent, 0, `expected no in-flight frame after pause, observed ${sent}`);
      const w = world(join(ctx.universeRoot, 'live-talk'));
      const talk = await w.press();
      try {
        const deadline = Date.now() + 5000; // not-policy: scene patience
        while (!w.frames() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 5)); // wait-reason: the fake service opens asynchronously
        assert.ok(w.frames(), 'expected video frames to start');
        w.service({ type: 'session.started' });
        await new Promise((done) => setTimeout(done, 0)); // wait-reason: sender replacement is asynchronous
        assert.ok(w.seeing(), 'expected the video sender attached before pause');
        talk.pauseSeeing(true);
        await new Promise((done) => setTimeout(done, 0)); // wait-reason: sender replacement is asynchronous
        assert.equal(w.seeing(), null, 'expected the video sender detached while paused');
        assert.equal(w.micStopped(), 0, 'expected microphone to continue while paused');
        assert.deepEqual(w.quiet, [], 'expected speaker to remain uninterrupted while paused');
        talk.pauseSeeing(false);
        await new Promise((done) => setTimeout(done, 0)); // wait-reason: sender replacement is asynchronous
        assert.ok(w.seeing(), 'expected the video sender reattached after explicit resume');
      } finally { talk.end(); }
      ctx.recorder.event('desktop.live-eyes-pause-in-flight', { seed: ctx.seed });
      return { ok: true };
    } finally {
      frames.stop();
      if (prior) Object.defineProperty(globalThis, 'document', prior); else delete (globalThis as { document?: unknown }).document;
    }
  },
}];
