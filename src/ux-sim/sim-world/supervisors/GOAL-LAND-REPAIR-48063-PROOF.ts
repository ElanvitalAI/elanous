import assert from 'node:assert/strict';
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { simWorldScenarios as deploy } from '../ops/prl-transport-deploy-retry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48063-PROOF',
  title: 'Parallels deploy retries survive main and the train admits only the repaired green head',
  async run(ctx) {
    const result = await deploy.find(s => s.id === 'PRL-DEPLOY-LOST-REPLIES')!.run(ctx);
    if (!result.ok) return result;

    // Synthetic receipts stay inside this run's universe. The live receipt comes from the parent gate.
    const pr = 48063;
    const head = 'b'.repeat(40);
    const current = { head, state: 'OPEN' as const, draft: false, roundCap: false };
    let liveHead = head;
    const dir = join(ctx.universeRoot, 'PREGATE-GREEN');
    const queue = fileQueueStore(join(ctx.universeRoot, 'queue'));
    const admissions: unknown[] = [];
    const holds: string[] = [];
    const intake = createGreenIntake({
      dir, queue, ledgerFile: join(ctx.universeRoot, 'train.jsonl'),
      ledger: ({ event, why, receipt }) => {
        if (event === 'train.green-intake') admissions.push(receipt);
        if (why === 'focused-disagreement') holds.push(why);
        ctx.recorder.event('train.intake', { event, why, receipt });
      },
      facts: async () => new Map([[pr, current]]), readCurrent: () => ({ ...current, head: liveHead }),
    }, { cap: 2, windowMs: 60_000, tickMs: 1000 });
    writePregateReceipt(join(dir, '48063-aaaaaaaaaaaa-old'), {
      pr, head: 'a'.repeat(40), status: 'GATES_PASS_REVIEW_REQUIRED',
    });
    const focused = ['src/land-graph/win-scenario-prl-deploy-retry.test.ts'];
    const red = join(ctx.universeRoot, 'PREGATE-RED', '48063-bbbbbbbbbbbb-red');
    writePregateReceipt(red, { pr, head, host: 'worker-a', status: 'RED', focused, steps: [{ name: 'focused', exit: 1 }] });
    // Order the failure, peer result and rerun even on coarse filesystems.
    const stamp = Math.floor(Date.now() / 1000);
    utimesSync(join(red, 'receipt.json'), stamp - 8, stamp - 8);
    await intake.sweep();
    assert.equal(queue.snapshot().trim(), '');
    current.draft = true;
    const peer = join(dir, '48063-bbbbbbbbbbbb-peer');
    writePregateReceipt(peer, { pr, head, host: 'worker-b', status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(peer, 'receipt.json'), stamp - 4, stamp - 4);
    await intake.sweep();
    assert.equal(queue.snapshot().trim(), '');
    // A different host's green cannot clear a focused failure on the same head.
    current.draft = false;
    await intake.sweep();
    assert.deepEqual(holds, ['focused-disagreement']);
    assert.equal(queue.snapshot().trim(), '');
    // Even the original host must rerun the failed deploy test to clear the hold.
    const unrelated = join(dir, '48063-bbbbbbbbbbbb-unrelated');
    writePregateReceipt(unrelated, {
      pr, head, host: 'worker-a', status: 'GATES_PASS_REVIEW_REQUIRED',
      focused: ['src/land-graph/win-receipt-runner-prl.test.ts'], steps: [{ name: 'focused', exit: 0 }],
    });
    utimesSync(join(unrelated, 'receipt.json'), stamp - 2, stamp - 2);
    await intake.sweep();
    assert.deepEqual(admissions, []);
    assert.equal(queue.snapshot().trim(), '');
    writePregateReceipt(join(dir, '48063-bbbbbbbbbbbb-new'), {
      pr, head, host: 'worker-a', status: 'GATES_PASS_REVIEW_REQUIRED', focused, steps: [{ name: 'focused', exit: 0 }],
    });
    // A green for the scanned head cannot board if the live PR has moved before admission.
    liveHead = 'c'.repeat(40);
    await intake.sweep();
    assert.deepEqual(admissions, []);
    assert.equal(queue.snapshot().trim(), '');
    liveHead = head;
    await intake.sweep();
    // A second train tick must not re-admit the receipt or duplicate the queue entry.
    await intake.sweep();
    assert.deepEqual(admissions, ['48063-bbbbbbbbbbbb-new']);
    assert.match(queue.snapshot().trim(), /^48063\|.*head=bbbbbbbbbbbb receipt=48063-bbbbbbbbbbbb-new$/);
    return { ok: true };
  },
}];
