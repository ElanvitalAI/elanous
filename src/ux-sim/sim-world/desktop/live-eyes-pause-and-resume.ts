// LIVE-EYES-SEES-WHAT-REST-REMAINING-2 — pause and resume at the sender boundary.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startFrames, type Seen } from '../../../../apps/pwa/src/lib/live-eyes/frames.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './LIVE-EYES-TALK.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-PAUSE-AND-RESUME',
  title: 'Seeing stays paused until the user resumes it',
  async run(ctx) {
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const oldBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
    let painted = '', captures = 0, take: ((seen: Seen) => void) | undefined;
    const sent: string[] = [];
    const track = { requestFrame() { if (rig.seeing() === track) sent.push(painted); }, stop() {} };
    const canvas = {
      width: 0, height: 0,
      getContext: () => ({ drawImage(image: { pixel: string }) { painted = image.pixel; }, fillRect() { painted = 'grey'; } }),
      toDataURL: () => `data:image/png;base64,${painted}`,
      captureStream: () => ({ getVideoTracks: () => [track] }),
    };
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
    Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async (file: File) => ({ width: 2, height: 2, pixel: await file.text(), close() {} }) });
    const rig = world(join(ctx.universeRoot, `pause-${ctx.seed}`), {
      frameSource: (_source, _interval, changed) => startFrames(() => { captures++; return new Promise<Seen>((resolve) => { take = resolve; }); }, 0, changed),
    });
    const talk = await rig.press();
    // source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts — patience for asynchronous setup.
    const until = async (condition: () => boolean) => {
      const end = Date.now() + 8000;
      while (!condition()) {
        assert.ok(Date.now() < end, 'timed out waiting for the frame path');
        await new Promise((resolve) => setTimeout(resolve, 10)); // wait-reason: the fake service and bitmap decoding complete asynchronously
      }
    };
    try {
      await until(() => !!take && talk.view().money !== null);
      rig.service({ type: 'session.started' });
      await until(() => rig.seeing() === track);
      take!({ file: new File(['before'], 'before.png') });
      await until(() => sent.length === 1 && captures === 2);
      assert.deepEqual(sent, ['before']);
      talk.pauseSeeing(true);
      talk.pauseSeeing(true);
      take!({ file: new File(['in-flight'], 'in-flight.png') });
      await until(() => rig.seeing() === null);
      await new Promise((resolve) => setTimeout(resolve, 30)); // wait-reason: allow a discarded capture and paused capture rounds to settle; source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts
      assert.deepEqual(sent, ['before']);
      assert.equal(talk.view().phase, 'on');
      assert.equal(rig.microphoneEnabled(), true);
      assert.equal(rig.micStopped(), 0);
      assert.deepEqual(rig.quiet, []);
      rig.service({ type: 'session.input_transcript.delta', delta: 'Can you hear me?' });
      rig.service({ type: 'session.output_transcript.delta', delta: 'Yes, I can hear you.' });
      assert.deepEqual(talk.view().transcript.map(({ speaker, text }) => ({ speaker, text })), [
        { speaker: 'person', text: 'Can you hear me?' },
        { speaker: 'assistant', text: 'Yes, I can hear you.' },
      ]);
      rig.service({ type: 'session.started' });
      await new Promise((resolve) => setTimeout(resolve, 30)); // wait-reason: the repeated session event schedules sender synchronization; source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts
      assert.equal(rig.seeing(), null);
      assert.deepEqual(sent, ['before']);
      assert.equal(talk.view().phase, 'on');
      talk.pauseSeeing(false);
      await until(() => rig.seeing() === track && captures === 3);
      take!({ file: new File(['after'], 'after.png') });
      await until(() => sent.length === 2);
      assert.deepEqual(sent, ['before', 'after']);
      assert.equal(talk.view().phase, 'on');
      assert.equal(rig.microphoneEnabled(), true);
      ctx.recorder.event('desktop.live-eyes-pause-and-resume', { sent, phase: talk.view().phase });
      return { ok: true };
    } finally {
      talk.end();
      if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else delete (globalThis as { document?: unknown }).document;
      if (oldBitmap) Object.defineProperty(globalThis, 'createImageBitmap', oldBitmap); else delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
    }
  },
}];
