import assert from 'node:assert/strict';
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { simWorldScenarios as weave } from '../graph/RTCU-WEAVE-PLAY-NODE.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48807-PROOF',
  title: 'Screen Action replay passes and the train admits only the matching green head',
  async run(ctx) {
    const result = await weave.find(scene => scene.id === 'GRAPH-RTCU-WEAVE-PLAY-NODE')!.run(ctx);
    if (!result.ok) return result;

    // Only the parent can issue the real receipt. Exercise train intake with isolated fixtures.
    const root = join(ctx.universeRoot, `repair-48807-${ctx.engine}-${ctx.seed}`);
    const dir = join(root, 'PREGATE-GREEN');
    const queue = fileQueueStore(join(root, 'queue'));
    const old = '0b24094aa4396c4e55df46cb8aa886d77d4c59b7';
    const current = { head: 'b'.repeat(40), state: 'OPEN' as const, draft: false, roundCap: false };
    let live = current.head;
    const at = Date.UTC(2026, 11, 21, 12, 34);
    const intake = createGreenIntake({
      dir, queue, ledgerFile: join(root, 'train.jsonl'), now: () => at,
      ledger: ({ event, why, receipt }) => ctx.recorder.event('train.intake', { event, why, receipt }),
      facts: async () => new Map([[48807, current]]), readCurrent: () => ({ ...current, head: live }),
    }, { cap: 2, windowMs: 60_000, tickMs: 1000 });
    writePregateReceipt(join(dir, '48807-0b24094aa439-old'), {
      pr: 48807, head: old, status: 'GATES_PASS_REVIEW_REQUIRED',
    });
    utimesSync(join(dir, '48807-0b24094aa439-old', 'receipt.json'), at / 1000, at / 1000);
    await intake.sweep();
    assert.equal(queue.snapshot().trim(), '');
    writePregateReceipt(join(dir, '48807-bbbbbbbbbbbb-new'), {
      pr: 48807, head: current.head, status: 'GATES_PASS_REVIEW_REQUIRED',
    });
    utimesSync(join(dir, '48807-bbbbbbbbbbbb-new', 'receipt.json'), at / 1000, at / 1000);
    live = 'c'.repeat(40);
    await intake.sweep();
    assert.equal(queue.snapshot().trim(), '');
    live = current.head;
    await intake.sweep();
    assert.equal(queue.snapshot(), '48807|p1 green-intake head=bbbbbbbbbbbb receipt=48807-bbbbbbbbbbbb-new green=2026-12-21T12:34Z\n');
    return { ok: true };
  },
}];
