// S: main already accepts farm receipts. C: the board needs one reproducible judge scene.
// Q: do exact links survive parking and replay? A: inspect canonical rows in the sim universe.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { intakeFarmReceipt, type FarmReceipt } from '../../../kit/office-farm-receipt/index.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import type { PrMeta } from '../../../judge-butler/collector.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFFICE-QA-REAL-RECEIPT-TO-JUDGE',
  title: 'Farm receipt attaches exact cell and PR rows with replay recovery',
  async run(ctx) {
    for (const mode of ['known', 'unknown'] as const) {
      const root = join(ctx.universeRoot, mode);
      const receipt: FarmReceipt = {
        schema: 'office-farm-receipt/1', id: 'c'.repeat(64), hostHandle: 'd'.repeat(64),
        arch: 'x86_64', result: 'pass', pass: 2, fail: 0,
        covers: [
          { cell: 'FIXTURE-FIRST', pr: 101, head: 'a'.repeat(40) },
          { cell: 'FIXTURE-SECOND', pr: 102, head: 'e'.repeat(40) },
        ],
      };
      // Fake metadata and patch identity devices; intake and durable judge store are real.
      const metas = new Map<number, PrMeta>([
        [101, { head: 'a'.repeat(40), state: 'MERGED', files: ['src/platform/windows-fixture.ts'], title: '', body: '칸: FIXTURE-FIRST' }],
        [102, { head: 'e'.repeat(40), state: 'MERGED', files: ['src/platform/windows-fixture.ts'], title: '', body: '칸: FIXTURE-SECOND' }],
      ]);
      let known = mode === 'known';
      const store = () => winStore(root, () => 'b'.repeat(40));
      const send = () => intakeFarmReceipt(root, JSON.stringify(receipt), {
        store: store(), resolve: pr => pr === 102 && !known ? undefined : metas.get(pr),
      });
      const first = send();
      if (mode === 'unknown') {
        assert.equal(first.added, 1);
        assert.deepEqual(first.rows.map(r => [r.cell, r.pr, r.status, r.reason]), [
          ['FIXTURE-FIRST', 101, 'attached', 'exact-head'],
          ['FIXTURE-SECOND', 102, 'parked', 'pr-unknown'],
        ]);
        assert.deepEqual(store().show(102), []);
        const journal = JSON.parse(readFileSync(join(root, winPolicy().receipt_dir, 'farm-intake', 'c'.repeat(64) + '.json'), 'utf8'));
        assert.equal(journal.rows[1].status, 'parked');
        assert.equal(journal.rows[1].reason, 'pr-unknown');
        known = true;
        assert.equal(send().added, 1);
      } else {
        assert.equal(first.added, 2);
      }
      // A fresh store on each replay proves persistence, not process-local deduplication.
      assert.equal(send().added, 0);
      const rows = [...store().show(101), ...store().show(102)];
      assert.deepEqual(rows.map(r => [r.pr, r.head, r.cells, r.result, r.farmReceipt]), [
        [101, 'a'.repeat(40), ['FIXTURE-FIRST'], 'pass', 'c'.repeat(64)],
        [102, 'e'.repeat(40), ['FIXTURE-SECOND'], 'pass', 'c'.repeat(64)],
      ]);
      assert.equal(store().decide({ number: 101, head: 'a'.repeat(40), files: ['src/platform/windows-fixture.ts'] }), 'receipt-pass');
      assert.equal(store().decide({ number: 102, head: 'e'.repeat(40), files: ['src/platform/windows-fixture.ts'] }), 'receipt-pass');
      ctx.recorder.event('judge.farm-receipt', { mode, rows, replayAdded: 0 });
    }
    return { ok: true };
  },
}];
