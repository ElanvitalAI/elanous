import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { simWorldScenarios as citationScenarios } from '../ops/search-node-citations.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45662-PROOF',
  title: 'Citation behavior survives repair and train intake requires a ready green head',
  async run(ctx) {
    const citations = await citationScenarios[0]!.run(ctx);
    if (!citations.ok) return citations;

    const pr = 45662;
    const previous = '5d5c6d0179d4f389b4089de20dd27e0d534dbce8';
    const repaired = '0123456789abcdef0123456789abcdef01234567';
    const now = Date.parse('2026-12-13T00:00:00Z');
    const dir = join(ctx.universeRoot, 'GREEN');
    const queue = fileQueueStore(join(ctx.universeRoot, 'train.queue'));
    const current = { head: repaired, state: 'OPEN', draft: false, roundCap: false };
    const intake = createGreenIntake({
      dir, queue, ledger: row => ctx.recorder.event('train.intake', row),
      ledgerFile: join(ctx.universeRoot, 'train.jsonl'), now: () => now,
      readCurrent: () => current, facts: async () => new Map([[pr, current]]),
    }, { cap: 2, tickMs: 1_000, windowMs: 60_000 });
    const writeFixture = (name: string, head: string, status: 'RED' | 'LIGHT_PASS_NOT_FULL_GATE') => {
      const receiptDir = join(dir, name);
      writePregateReceipt(receiptDir, { pr, head, status });
      utimesSync(join(receiptDir, 'receipt.json'), now / 1000, now / 1000);
    };

    writeFixture('45662-5d5c6d0179d4-stale', previous, 'LIGHT_PASS_NOT_FULL_GATE');
    writeFixture('45662-0123456789ab-red', repaired, 'RED');
    await intake.sweep();
    const rejected = queue.snapshot();

    current.draft = true;
    writeFixture('45662-0123456789ab-green', repaired, 'LIGHT_PASS_NOT_FULL_GATE');
    await intake.sweep();
    const draft = queue.snapshot();

    current.draft = false;
    await intake.sweep();
    const ready = queue.snapshot();
    if (rejected !== '' || draft !== '' || ready !== '45662|p1 green-intake head=0123456789ab receipt=45662-0123456789ab-green\n') {
      return { ok: false, reason: 'Unexpected landing train admission', diff: JSON.stringify({ rejected, draft, ready }) };
    }
    return { ok: true };
  },
}];
