import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { intakeFarmReceipt, type FarmReceipt } from '../../../kit/office-farm-receipt/index.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import type { PrMeta } from '../../../judge-butler/collector.js';
import type { SimWorldScenario } from '../types.js';

export function farmFixture() {
  const root = mkdtempSync(join(tmpdir(), 'office-judge-'));
  const head = 'a'.repeat(40);
  const store = winStore(root, () => 'b'.repeat(40));
  const receipt: FarmReceipt = { schema: 'office-farm-receipt/1', id: 'c'.repeat(64), hostHandle: 'd'.repeat(64),
    arch: 'x86_64', result: 'pass', pass: 2, fail: 0,
    covers: [{ cell: 'FIXTURE-FIRST', pr: 101, head }, { cell: 'FIXTURE-SECOND', pr: 102, head }] };
  const metas = new Map<number, PrMeta>(receipt.covers.map(c => [c.pr, {
    head, state: 'MERGED', files: ['src/platform/windows-fixture.ts'], title: '', body: `칸: ${c.cell}`,
  }]));
  const send = (r = receipt) => intakeFarmReceipt(root, JSON.stringify(r), { store, resolve: pr => metas.get(pr) });
  const journal = () => JSON.parse(readFileSync(join(root, winPolicy().receipt_dir, 'farm-intake', receipt.id + '.json'), 'utf8'));
  return { root, head, receipt, metas, store, send, journal, close: () => rmSync(root, { recursive: true, force: true }) };
}

const prefix = 'GOAL-OFFICE-QA-REAL-RECEIPT-TO-JUDGE';
const cases = {
  PROOF(f: ReturnType<typeof farmFixture>) {
    const result = f.send();
    assert.equal(result.added, 2);
    assert.deepEqual(result.rows.map(r => [r.cell, r.pr, r.status]), [
      ['FIXTURE-FIRST', 101, 'attached'], ['FIXTURE-SECOND', 102, 'attached'],
    ]);
    for (const { pr, cell } of f.receipt.covers) {
      assert.equal(f.store.decide({ number: pr, head: f.head, files: f.metas.get(pr)!.files! }), 'receipt-pass');
      assert.equal(f.store.show(pr).length, 1);
      assert.deepEqual(f.store.show(pr)[0]!.cells, [cell]);
      assert.equal(f.store.show(pr)[0]!.farmReceipt, f.receipt.id);
    }
    return result.rows;
  },
  'UNKNOWN-PR'(f: ReturnType<typeof farmFixture>) {
    const meta = f.metas.get(102)!;
    f.metas.delete(102);
    const result = f.send();
    assert.equal(result.added, 1);
    assert.deepEqual(result.rows.map(r => r.reason), ['exact-head', 'pr-unknown']);
    assert.equal(f.store.show(102).length, 0);
    assert.deepEqual(f.journal().rows, result.rows);
    f.metas.set(102, meta);
    assert.equal(f.send().added, 1);
    assert.equal(f.store.show(101).length, 1);
    assert.equal(f.store.show(102).length, 1);
    return result.rows;
  },
  DUPLICATE(f: ReturnType<typeof farmFixture>) {
    f.send();
    // A new intake instance reads the same disk state; no process-local deduplication.
    const result = f.send();
    assert.equal(result.added, 0);
    assert.equal(f.store.show(101).length, 1);
    assert.equal(f.store.show(102).length, 1);
    assert.throws(() => f.send({ ...f.receipt, result: 'fail', pass: 0, fail: 1 }), /identity conflict/);
    return result.rows;
  },
  'STALE-HEAD'(f: ReturnType<typeof farmFixture>) {
    f.metas.set(101, { ...f.metas.get(101)!, head: 'e'.repeat(40) });
    const result = f.send();
    assert.equal(result.rows[0]!.reason, 'head-mismatch');
    assert.equal(f.store.show(101).length, 0);
    assert.equal(f.store.show(102).length, 1);
    return result.rows;
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(cases).map(([name, check]) => ({
  id: `${prefix}-${name}`,
  title: `Farm receipt judge intake: ${name.toLowerCase()}`,
  async run(ctx) {
    const f = farmFixture();
    try {
      const rows = check(f);
      ctx.recorder.event('desktop.farm-receipt.intake', { rows });
      return { ok: true };
    } finally { f.close(); }
  },
}));
