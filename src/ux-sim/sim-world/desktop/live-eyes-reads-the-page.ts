// LIVE-EYES-READS-THE-PAGE — partial evidence: an unsolicited service signal cannot cancel an existing approval.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)); // wait-reason: exercise the real service settling and countdown
const until = async (check: () => boolean) => {
  const end = Date.now() + 8000; // not-policy: scene patience
  while (!check()) { assert.ok(Date.now() < end, 'expected live session or card; observed timeout'); await sleep(10); }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-READS-THE-PAGE', title: 'An unsolicited signal cannot cancel a pending voice job',
  async run(ctx) {
    const root = join(ctx.universeRoot, `pending-${ctx.seed}`); mkdirSync(root, { recursive: true });
    const w = world(root, { autoDisplay: false });
    const talk = await w.press();
    try {
      await until(() => talk.view().money !== null);
      w.service({ type: 'session.started' });
      w.service({ type: 'session.input_transcript.delta', delta: 'Make a table' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'person', target: 'client' } });
      await until(() => talk.view().job?.state === 'heard');
      talk.jobShown('Make a table');
      w.service({ type: 'session.delegation.created', delegation: { id: 'unsolicited', target: 'client' } });
      await until(() => w.asked.length > 0);
      assert.deepEqual(w.asked.map((a) => a.sentence), ['Make a table'], `expected only the approved sentence, observed ${JSON.stringify(w.asked)}`);
      assert.equal(talk.view().job?.state, 'working', `expected existing job working, observed ${talk.view().job?.state}`);
      ctx.recorder.step('pending-card-survives-unsolicited-signal');
      return { ok: true };
    } finally { talk.end(); }
  },
}];
