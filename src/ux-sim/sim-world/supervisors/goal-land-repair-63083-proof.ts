import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from '../desktop/LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)); // wait-reason: real card and microphone timers
const until = async (what: string, seen: () => boolean) => {
  const end = Date.now() + 8000;
  while (!seen()) { assert.ok(Date.now() < end, `timed out waiting for ${what}`); await sleep(10); }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63083-PROOF',
  title: 'The displayed sentence receives its late words and speech holds the next job',
  async run(ctx) {
    const root = join(ctx.universeRoot, `live-${ctx.seed}`); mkdirSync(root, { recursive: true });
    const w = world(root); const talk = await w.press();
    try {
      await until('session', () => talk.view().money !== null);
      w.service({ type: 'session.started' });
      w.service({ type: 'session.input_transcript.delta', delta: 'Make a table' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'one', target: 'client' } });
      await until('displayed card', () => talk.view().job?.startsAt !== undefined);
      const firstDeadline = talk.view().job!.startsAt!;
      w.service({ type: 'session.input_transcript.delta', delta: ' for me' });
      assert.equal(talk.view().job?.sentence, 'Make a table for me');
      await until('updated card displayed', () => talk.view().job?.startsAt !== undefined);
      assert.ok(talk.view().job!.startsAt! >= firstDeadline);
      // Keep the empty-queue narrowing local: asynchronous work later appends to the same array.
      function assertInitiallyEmpty() {
      assert.deepEqual(w.asked, []);
      }
      assertInitiallyEmpty();
      await until('updated work', () => w.asked.length === 1);
      assert.deepEqual(w.asked.map((row) => row.sentence), ['Make a table for me']);
      w.service({ type: 'session.input_transcript.delta', delta: 'Show a chart' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'two', target: 'client' } });
      await until('second card', () => talk.view().job?.state === 'heard');
      w.levels.person = 0.2;
      await until('speech holds card', () => talk.view().job?.state === 'correcting');
      await sleep(2200);
      assert.deepEqual(w.asked.map((row) => row.sentence), ['Make a table for me']);
      talk.dropJob(); w.levels.person = 0;
      assert.equal(talk.view().job, null);
      ctx.recorder.event('goal-land-repair-63083.verified', { seed: ctx.seed });
      return { ok: true };
    } finally { talk.end(); }
  },
}];
