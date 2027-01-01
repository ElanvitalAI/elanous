import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { simWorldScenarios as office } from './win-union-member-adapter.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50856-PROOF',
  title: 'Windows office checks survive main and train admission requires the current head',
  async run(ctx) {
    const result = await office[0]!.run(ctx);
    if (!result.ok) return result;
    const pr = 50856, head = 'b'.repeat(40);
    const dir = join(ctx.universeRoot, 'PREGATE-GREEN');
    const queue = fileQueueStore(join(ctx.universeRoot, 'train-queue'));
    let liveHead = head;
    const current = { head, state: 'OPEN' as const, draft: false, roundCap: false };
    const intake = createGreenIntake({ dir, queue, ledgerFile: join(ctx.universeRoot, 'train.jsonl'),
      ledger: () => {}, facts: async () => new Map([[pr, current]]),
      readCurrent: () => ({ ...current, head: liveHead }),
    }, { cap: 2, windowMs: 60_000, tickMs: 1000 });
    writePregateReceipt(join(dir, '50856-aaaaaaaaaaaa-old'), {
      pr, head: 'a'.repeat(40), status: 'GATES_PASS_REVIEW_REQUIRED',
    });
    await intake.sweep();
    assert.equal(queue.snapshot().trim(), '');
    writePregateReceipt(join(dir, '50856-bbbbbbbbbbbb-new'), {
      pr, head, status: 'GATES_PASS_REVIEW_REQUIRED',
    });
    liveHead = 'c'.repeat(40);
    await intake.sweep();
    assert.equal(queue.snapshot().trim(), '');
    liveHead = head;
    await intake.sweep();
    await intake.sweep();
    assert.match(queue.snapshot().trim(), /^50856\|p1 green-intake head=bbbbbbbbbbbb receipt=50856-bbbbbbbbbbbb-new green=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/);
    return { ok: true };
  },
}];
