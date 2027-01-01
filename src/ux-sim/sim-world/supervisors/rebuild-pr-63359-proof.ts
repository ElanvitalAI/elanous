import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from '../desktop/LIVE-EYES-TALK.js';
import { simWorldScenarios as boundaryScenes } from '../desktop/live-eyes-keeps-the-facts-rest-open.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-63359-PROOF',
  title: 'Live talk keeps confirmed facts across a memory reset',
  async run(ctx) {
    const root = join(ctx.universeRoot, `long-talk-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const w = world(root);
    const talk = await w.press();
    try {
      // source: src/ux-sim/sim-world/desktop/live-eyes-keeps-the-facts-rest-open.ts
      const end = Date.now() + 8000;
      while (talk.view().money === null) {
        assert.ok(Date.now() < end, 'timed out waiting for live talk');
        // Wait for the real controller to finish its asynchronous session setup.
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      w.service({ type: 'session.started' });
      w.service({ type: 'session.input_transcript.delta', delta: 'Confirmed price: 129000 won.' });
      // source: src/ux-sim/sim-world/desktop/live-eyes-keeps-the-facts-rest-open.ts
      for (let i = 0; i < 8; i += 1) {
        w.advanceVoice(2000);
        w.service({ type: 'session.input_transcript.delta', delta: 'Let us continue discussing the plan.' });
      }
      const before = w.fromPage.length;
      w.service({ type: 'session.memory_reset' });
      const notes = w.fromPage.slice(before).filter((event) => event.type === 'session.instructions.append');
      assert.equal(notes.length, 1, 'a memory reset sends one facts note');
      assert.ok(String(notes[0]?.content).includes('129000 won'), 'the agreed price survives the long talk');
    } finally {
      talk.end();
    }
    const boundaries = boundaryScenes[0];
    assert.ok(boundaries, 'the existing fact boundaries scene is registered');
    assert.deepEqual(await boundaries.run(ctx), { ok: true });
    ctx.recorder.event('supervisors.rebuild-pr-63359-proof', { seed: ctx.seed });
    return { ok: true };
  },
}];
