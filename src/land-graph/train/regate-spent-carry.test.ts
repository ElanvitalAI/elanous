// TRAIN-REGATE-SPENT-CARRY (12-21 13:10 KST): 5 heads × 20 «Main impact since pregate · re-gate … already done (desk retries spent)»
// in 30 min — the train asked the desk for a re-gate the desk had already run, forever. The ONE decision is kit/receipt-carry
// carryAcrossMain (SMART-RECEIPT-COMMON): carry · rerun once (overlapping only) · aside to the repair lane.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, submit } from '../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../kit/gate-desk/live.js';
import { carryAcrossMain } from '../../kit/receipt-carry/index.js';
import { REHOME_IDENTITY_BY, rehomeState } from '../land-desk.js';

const over = { stands: false, measured: 'overlapping' } as const;
const never = () => { throw new Error('the desk is not read for a non-overlapping main'); };

test('touching · disjoint · unmeasured main carry without reading the desk', () => {
  for (const v of ['touching', 'disjoint', 'unmeasured'] as const) expect(carryAcrossMain({ stands: true, measured: v }, never).verdict).toBe('carry');
});

test('overlapping main: never re-gated → rerun once · in flight → rerun (rehome reports in-flight) · done → carry · failed → aside', () => {
  expect(carryAcrossMain(over, () => 'none')).toEqual({ verdict: 'rerun', why: 'Main impact since pregate' });
  expect(carryAcrossMain(over, () => 'open').verdict).toBe('rerun');
  expect(carryAcrossMain(over, () => 'done').verdict).toBe('carry');
  expect(carryAcrossMain(over, () => 'failed').verdict).toBe('aside');
});

test('rehomeState reads the one re-gate of the head: none · open · done · failed · gc-dropped job with identity mark = done', () => {
  const root = mkdtempSync(join(tmpdir(), 'regate-spent-'));
  try {
    const kinds = loadJobKinds();
    const store = fileDeskStore(root);
    const now = Date.parse('2026-12-21T04:00:00Z');
    const head = 'b'.repeat(40);
    expect(rehomeState(store, kinds, 48991, head)).toBe('none');
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '48991', head } }, now);
    expect(rehomeState(store, kinds, 48991, head)).toBe('open');
    store.write({ ...store.read(job.key)!, status: 'done' });
    expect(rehomeState(store, kinds, 48991, head)).toBe('done');
    store.write({ ...store.read(job.key)!, status: 'failed' });
    expect(rehomeState(store, kinds, 48991, head)).toBe('failed');
    const other = 'c'.repeat(40);
    store.setCollected(REHOME_IDENTITY_BY, { [`48968:${other}`]: now });
    expect(rehomeState(store, kinds, 48968, other)).toBe('done');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
