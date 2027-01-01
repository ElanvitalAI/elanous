import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { simWorldScenarios as brd } from './HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48894-PROOF',
  title: 'Split BRD scenes pass on main and the train admits only the repaired green head',
  async run(ctx) {
    const result = await brd[0]!.run(ctx);
    if (!result.ok) return result;

    // Synthetic receipts stay inside this run's universe. The live receipt comes from the parent gate.
    const pr = 48894;
    const head = 'b'.repeat(40);
    const current = { head, state: 'OPEN' as const, draft: false, roundCap: false };
    let liveHead = head;
    const dir = join(ctx.universeRoot, 'PREGATE-GREEN');
    const queue = fileQueueStore(join(ctx.universeRoot, 'queue'));
    const admissions: unknown[] = [];
    const intake = createGreenIntake({
      dir, queue, ledgerFile: join(ctx.universeRoot, 'train.jsonl'),
      ledger: ({ event, why, receipt }) => {
        if (event === 'train.green-intake') admissions.push(receipt);
        ctx.recorder.event('train.intake', { event, why, receipt });
      },
      facts: async () => new Map([[pr, current]]), readCurrent: () => ({ ...current, head: liveHead }),
    }, { cap: 2, windowMs: 60_000, tickMs: 1000 });
    writePregateReceipt(join(dir, '48894-aaaaaaaaaaaa-old'), {
      pr, head: 'a'.repeat(40), status: 'GATES_PASS_REVIEW_REQUIRED',
    });
    await intake.sweep();
    assert.equal(queue.snapshot().trim(), '');
    writePregateReceipt(join(dir, '48894-bbbbbbbbbbbb-new'), {
      pr, head, status: 'GATES_PASS_REVIEW_REQUIRED',
    });
    // The PR can move between the snapshot and the live head check.
    liveHead = 'c'.repeat(40);
    await intake.sweep();
    assert.deepEqual(admissions, []);
    assert.equal(queue.snapshot().trim(), '');
    liveHead = head;
    await intake.sweep();
    await intake.sweep();
    assert.deepEqual(admissions, ['48894-bbbbbbbbbbbb-new']);
    assert.match(queue.snapshot().trim(), /^48894\|.*head=bbbbbbbbbbbb receipt=48894-bbbbbbbbbbbb-new(?: green=\S+)?$/);
    return { ok: true };
  },
}];
