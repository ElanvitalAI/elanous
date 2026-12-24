import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { appendFileSync, readFileSync, utimesSync } from 'node:fs';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

// Partial cell evidence: head changes and durable row deduplication. Gate requests remain open.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-INTAKE-STALE-HEAD-SEEN',
  title: 'A stale receipt is seen when no identity port is configured',
  async run(ctx) {
    const root = ctx.universeRoot;
    const dir = join(root, 'green');
    const old = 'a'.repeat(40), head = 'b'.repeat(40);
    const at = Date.UTC(2026, 11, 10);
    const receipt = join(dir, `45002-${old.slice(0, 12)}-fixture`);
    writePregateReceipt(receipt, { pr: 45002, head: old, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(receipt, 'receipt.json'), at / 1000, at / 1000);
    const rows: Record<string, unknown>[] = [];
    let reads = 0;
    const pr = { head, state: 'OPEN', draft: false, roundCap: false };
    const intake = createGreenIntake({ dir, queue: fileQueueStore(join(root, 'queue')), ledgerFile: join(root, 'train.jsonl'),
      ledger: row => rows.push(row), now: () => at, readCurrent: () => pr,
      facts: async () => { reads++; return new Map([[45002, pr]]); } }, { cap: 2, tickMs: 1000, windowMs: 3600000 });
    await intake.sweep();
    await intake.sweep();
    const skips = rows.filter(row => row.event === 'train.green-intake-skip' && row.why === 'stale-head').length;
    assert.equal(skips, 1, 'same stale receipt logs once');
    assert.equal(reads, 2, 'head is probed again');
    pr.head = 'c'.repeat(40);
    await intake.sweep();
    await intake.sweep();
    const movedSkips = rows.filter(row => row.event === 'train.green-intake-skip' && row.why === 'stale-head').length;
    assert.equal(movedSkips, 2, 'changed head is rejudged once');
    const durableRoot = join(root, 'durable'), durableDir = join(durableRoot, 'green'), ledgerFile = join(durableRoot, 'train.jsonl');
    for (const host of ['one', 'two']) {
      const path = join(durableDir, `45002-${old.slice(0, 12)}-${host}`);
      writePregateReceipt(path, { pr: 45002, head: old, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(path, 'receipt.json'), at / 1000, at / 1000);
    }
    const boot = () => createGreenIntake({ dir: durableDir, queue: fileQueueStore(join(durableRoot, 'queue')), ledgerFile,
      ledger: row => appendFileSync(ledgerFile, JSON.stringify(row) + '\n'), now: () => at,
      facts: async () => new Map([[45002, pr]]), readCurrent: () => pr }, { cap: 2, tickMs: 1000, windowMs: 3600000 });
    await boot().sweep();
    await boot().sweep();
    const durableRows = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(durableRows.filter(row => row.event === 'train.green-intake-skip' && row.why === 'stale-head').length, 1, 'multiple receipts and restart log once');
    ctx.recorder.event('stale-seen-partial', { skips, movedSkips, reads });
    return { ok: true };
  },
}];
