// An empty talk must not turn a recurrence request into new work.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { world } from './LIVE-EYES-TALK.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)); // wait-reason: wait for the live transcript settlement timer
const until = async (check: () => boolean) => {
  const end = Date.now() + 8000; // not-policy: scene timeout
  while (!check()) { assert.ok(Date.now() < end, 'expected live session; observed timeout'); await sleep(10); }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-WEAVE-FROM-TALK', title: 'An empty talk cannot become recurring work',
  async run(ctx) {
    const root = join(ctx.universeRoot, `empty-talk-${ctx.seed}`); mkdirSync(root, { recursive: true });
    const w = world(root); const talk = await w.press();
    try {
      await until(() => talk.view().money !== null);
      w.service({ type: 'session.started' });
      w.service({ type: 'session.input_transcript.delta', delta: '이거 매주 월요일에 해 줘' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'recurrence', target: 'client' } });
      await until(() => w.fromPage.some((event) => String(event.content ?? '').includes('No work has finished')) || talk.view().job !== null);
      assert.ok(w.fromPage.some((event) => String(event.content ?? '').includes('No work has finished in this talk yet')), `E2 expected the voice to be told no work finished; observed ${JSON.stringify(w.fromPage)}`);
      assert.equal(talk.view().job, null, `E2 expected no job card; observed ${JSON.stringify(talk.view().job)}`);
      assert.equal(w.asked.length, 0, `E2 expected no agent job; observed ${w.asked.length}`);

      w.service({ type: 'session.input_transcript.delta', delta: '표를 만들어 줘' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'work', target: 'client' } });
      await until(() => talk.view().job?.state === 'heard');
      talk.startJob();
      await until(() => w.asked.length === 1);
      w.finish('The table is ready.');
      await until(() => talk.view().result === 'The table is ready.');
      w.service({ type: 'session.input_transcript.delta', delta: '이거 매주 월요일에 해 줘' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'again', target: 'client' } });
      await until(() => w.fromPage.some((event) => String(event.content ?? '').includes('no recurrence was created or scheduled')) || talk.view().job !== null);
      assert.ok(w.fromPage.some((event) => String(event.content ?? '').includes('no recurrence was created or scheduled')), `expected a candid unavailable message after work; observed ${JSON.stringify(w.fromPage)}`);
      assert.equal(talk.view().job, null, `expected no recurrence job card; observed ${JSON.stringify(talk.view().job)}`);
      assert.equal(w.asked.length, 1, `expected no recurrence sent as ordinary work; observed ${w.asked.length} jobs`);
      ctx.recorder.event('desktop.live-eyes-weave-empty', { seed: ctx.seed });
      return { ok: true };
    } finally { talk.end(); }
  },
}];
