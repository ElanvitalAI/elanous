import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import { simWorldScenarios as deskScenes } from './DESK-HOST-SLOTS-FROM-THE-LEDGER.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-53683-REST-REMAINING',
  title: 'The desk ledger remains sound and the train admits only the current green receipt',
  async run(ctx) {
    const desk = deskScenes.find(scene => scene.id === 'DESK-HOST-SLOTS-FROM-THE-LEDGER');
    assert.ok(desk);
    const result = await desk.run(ctx);
    if (!result.ok) return result;

    // All receipts here are synthetic. Only the parent gate can supply the actual PR receipt.
    const pr = 53683;
    const head = 'b'.repeat(40);
    const current = { head, state: 'OPEN' as const, draft: false, roundCap: false };
    const dir = join(ctx.universeRoot, 'PREGATE-GREEN');
    const queue = fileQueueStore(join(ctx.universeRoot, 'queue'));
    const admissions: unknown[] = [];
    const intake = createGreenIntake({
      dir, queue, ledgerFile: join(ctx.universeRoot, 'train.jsonl'),
      ledger: ({ event, receipt }) => { if (event === 'train.green-intake') admissions.push(receipt); },
      facts: async () => new Map([[pr, current]]), readCurrent: () => current,
    }, { cap: 2, windowMs: 60_000, tickMs: 1000 });
    writePregateReceipt(join(dir, '53683-aaaaaaaaaaaa-old'), {
      pr, head: 'a'.repeat(40), status: 'GATES_PASS_REVIEW_REQUIRED',
    });
    await intake.sweep();
    assert.equal(queue.snapshot().trim(), '');
    writePregateReceipt(join(dir, '53683-bbbbbbbbbbbb-new'), {
      pr, head, status: 'GATES_PASS_REVIEW_REQUIRED',
    });
    await intake.sweep();
    await intake.sweep();
    assert.deepEqual(admissions, ['53683-bbbbbbbbbbbb-new']);
    const queued = parseQueue(queue.snapshot());
    assert.equal(queued.length, 1);
    assert.equal(queued[0]?.pr, 53683);
    assert.match(queued[0]?.note ?? '', /head=bbbbbbbbbbbb receipt=53683-bbbbbbbbbbbb-new\b/);
    ctx.recorder.event('land-repair-53683', { desk: 'passed', admissions });
    return { ok: true };
  },
}];
