// Partial evidence: a disconnected live transport releases the microphone and ends the talk.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-INTO-THE-CHAT-REST-OPEN', title: 'A lost live connection ends safely',
  async run(ctx) {
    const root = join(ctx.universeRoot, `live-disconnect-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const w = world(root);
    const talk = await w.press();
    try {
      const deadline = Date.now() + 8000;
      while (!talk.view().money) { assert.ok(Date.now() < deadline, 'session did not open'); await Bun.sleep(10); }
      w.service({ type: 'session.started' });
      w.service({ type: 'session.output_transcript.delta', delta: 'Hi', start_ms: 30 });
      w.service({ type: 'session.input_transcript.delta', delta: 'Hello', start_ms: 10 });
      w.service({ type: 'session.input_transcript.delta', delta: ' there', start_ms: 20 });
      w.disconnect();
      assert.equal(talk.view().phase, 'ended', 'disconnected transport must end the talk');
      assert.equal(talk.view().why, 'lost');
      assert.deepEqual(talk.view().transcript.map(({ speaker, text }) => [speaker, text]), [['person', 'Hello'], ['person', ' there'], ['assistant', 'Hi']], 'all received speech remains ordered after disconnect');
      assert.equal(w.micStopped(), 1, 'the disconnected talk must release its microphone');
      w.disconnect();
      assert.equal(w.micStopped(), 1, 'repeated disconnect must not release twice');
      return { ok: true };
    } finally { talk.end(); }
  },
}];
