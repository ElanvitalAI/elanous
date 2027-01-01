// Synthetic service: this checks the instructions and transcript projection, not a model's language choice.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { instructionsFor } from '../../../live-eyes/session.js';
import { world } from '../desktop/LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-63286-PROOF',
  title: 'Live talk language instruction and card transcript with a synthetic service',
  async run(ctx) {
    for (const korean of [true, false]) assert.match(instructionsFor(korean), /(?:language the person speaks|person speaks another language, answer in that one)/i);
    const root = join(ctx.universeRoot, `language-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const w = world(root);
    const talk = await w.press();
    try {
      const deadline = Date.now() + 8000;
      while (talk.view().money === null) {
        assert.ok(Date.now() < deadline, 'session did not open');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      w.service({ type: 'session.started' });
      const instruction = String(w.posted[0]?.body.session.instructions ?? '');
      assert.match(instruction, /person speaks another language, answer in that one/i);
      w.service({ type: 'session.input_transcript.delta', delta: 'What color is it?', start_ms: 1000, end_ms: 2000 });
      w.service({ type: 'session.output_transcript.delta', delta: 'It is blue.', start_ms: 3000, end_ms: 4000 });
      assert.equal(talk.view().heard, 'What color is it?');
      assert.equal(talk.view().said, 'It is blue.');
      w.service({ type: 'session.input_transcript.delta', delta: '무슨 색이에요?', start_ms: 6000, end_ms: 7000 });
      w.service({ type: 'session.output_transcript.delta', delta: '파란색이에요.', start_ms: 8000, end_ms: 9000 });
      assert.equal(talk.view().heard, '무슨 색이에요?');
      assert.equal(talk.view().said, '파란색이에요.');
      ctx.recorder.event('supervisors.rebuild-pr-63286-proof', { seed: ctx.seed, service: 'synthetic' });
      return { ok: true };
    } finally { talk.end(); }
  },
}];
