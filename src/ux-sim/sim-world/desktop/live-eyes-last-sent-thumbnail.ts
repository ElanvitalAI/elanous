// LIVE-EYES-SEES-WHAT-REST-REMAINING-1 — the sender-boundary frame and the real card follow each other.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { LastSeen } from '../../../../apps/pwa/src/components/look/LastSeen.js';
import { startFrames, type Seen } from '../../../../apps/pwa/src/lib/live-eyes/frames.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './LIVE-EYES-TALK.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as typeof import('../../../../apps/pwa/node_modules/@types/react/index.js');
const { renderToStaticMarkup } = requirePwa('react-dom/server') as typeof import('../../../../apps/pwa/node_modules/@types/react-dom/server.js');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-LAST-SENT-THUMBNAIL',
  title: 'The thumbnail follows the last transmitted frame',
  async run(ctx) {
    const documentBefore = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const bitmapBefore = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
    let painted = '', captures = 0, take: ((seen: Seen) => void) | undefined;
    const sent: string[] = [];
    const track = { requestFrame() { if (rig.seeing() !== null) sent.push(painted); }, stop() {} };
    const canvas = {
      width: 0, height: 0,
      getContext: () => ({ drawImage(image: { pixel: string }) { painted = image.pixel; }, fillRect() { painted = 'grey'; } }),
      toDataURL: () => `data:image/png;base64,${painted}`,
      captureStream: () => ({ getVideoTracks: () => [track] }),
    };
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
    Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async (file: File) => ({ width: 2, height: 2, pixel: await file.text(), close() {} }) });
    const rig = world(join(ctx.universeRoot, `thumbnail-${ctx.seed}`), {
      frameSource: (_source, _interval, changed) => startFrames(() => { captures++; return new Promise<Seen>((resolve) => { take = resolve; }); }, 0, changed),
    });
    const talk = await rig.press();
    // source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts — scene patience for asynchronous service setup.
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
      assert.equal(talk.view().lastFrame ?? null, null);
      take!({ file: new File(['Zmlyc3Q='], 'first.png') });
      await until(() => sent.length === 1 && !!talk.view().lastFrame);
      assert.deepEqual(sent, ['Zmlyc3Q=']);
      assert.equal(talk.view().lastFrame?.src, 'data:image/png;base64,Zmlyc3Q=');
      assert.match(renderToStaticMarkup(createElement(LastSeen, { frame: talk.view().lastFrame })), /src="data:image\/png;base64,Zmlyc3Q="/);
      await until(() => captures === 2);
      assert.equal(talk.view().lastFrame?.src, 'data:image/png;base64,Zmlyc3Q=');
      take!({ file: new File(['c2Vjb25k'], 'second.png') });
      await until(() => sent.length === 2 && talk.view().lastFrame?.src === 'data:image/png;base64,c2Vjb25k');
      assert.deepEqual(sent, ['Zmlyc3Q=', 'c2Vjb25k']);
      assert.match(renderToStaticMarkup(createElement(LastSeen, { frame: talk.view().lastFrame })), /src="data:image\/png;base64,c2Vjb25k"/);
      await until(() => captures === 3);
      talk.pauseSeeing(true);
      take!({ file: new File(['dGhpcmQ='], 'third.png') });
      await Promise.resolve(); await Promise.resolve();
      assert.equal(talk.view().lastFrame, null);
      assert.equal(sent.length, 2);
      assert.equal(rig.micStopped(), 0);
      ctx.recorder.event('desktop.live-eyes-last-sent-thumbnail', { sent, captures });
      return { ok: true };
    } finally {
      talk.end();
      if (documentBefore) Object.defineProperty(globalThis, 'document', documentBefore); else delete (globalThis as { document?: unknown }).document;
      if (bitmapBefore) Object.defineProperty(globalThis, 'createImageBitmap', bitmapBefore); else delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
    }
  },
}];
