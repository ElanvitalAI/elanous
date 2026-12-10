// GREEN-ORPHAN-LOOKBACK scene — 12-10 20:18 KST the serve upgraded to a build with #45089 (orphan sweep without a window): its first
// sweep read every GREEN receipt on disk (9,372 of 5,682 PRs) ⊕ facts for each PR, the worker spun 35+ min and landed nothing; a 24 h
// lookback would still read ~482 PRs × ~4 s on every upgrade. Real-scale fixture: thousands of old receipts (merged PRs, older than
// the lookback) ⊕ out-of-window orphans of OPEN PRs inside it ⊕ fresh in-window receipts.
// RED before (no lookback · no per-sweep cap): one sweep reads every PR on disk. GREEN after (shipped YAML): one sweep reads the
// in-window PRs ⊕ at most green_orphan_per_sweep orphans, finishes inside one intake tick, and every orphan boards over the next sweeps.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePregateReceipt } from '../../kit/receipt/index.js';
import { HOUR_MS } from '../../kit/kpi/index.js';
import { createGreenIntake } from './green-intake.js';
import { fileQueueStore } from './queue.js';
import { loadLandTrainPolicyFile } from './live.js';
import { parseLandTrainPolicy } from './plan.js';

// 출처: 12-10 20:5x KST PREGATE-GREEN — 9,372 receipt dirs on disk; the fixture keeps a few thousand to stay a fast test
const OLD = 3000;
const ORPHANS = 20;
const FRESH = 3;
const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
const windowMs = policy.train.receiptMaxAgeMin * 60_000;
const lookbackMs = policy.intake.greenOrphanLookbackH! * HOUR_MS;
const perSweep = policy.intake.greenOrphanPerSweep!;
const tickMs = policy.intake.idleSec * 1000;

function world(bounded: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'green-orphan-lookback-'));
  const now = Date.UTC(2026, 11, 10, 11, 18);
  const dir = join(root, 'GREEN');
  const head = (pr: number) => String(pr).padEnd(40, 'a');
  const put = (pr: number, at: number) => {
    const path = join(dir, `${pr}-${head(pr).slice(0, 12)}-msb1`);
    writePregateReceipt(path, { pr, head: head(pr), status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(path, 'receipt.json'), at / 1000, at / 1000);
  };
  const open = new Set<number>();
  for (let i = 0; i < OLD; i++) put(30_000 + i, now - lookbackMs - HOUR_MS - i * 1000);
  for (let i = 0; i < ORPHANS; i++) { const pr = 45_000 + i; open.add(pr); put(pr, now - windowMs - (i + 1) * 60_000); }
  for (let i = 0; i < FRESH; i++) { const pr = 45_500 + i; open.add(pr); put(pr, now - (i + 1) * 60_000); }
  const queue = fileQueueStore(join(root, 'lane.queue'));
  const reads: number[][] = [];
  const facts = async (prs: readonly number[]) => {
    reads.push([...prs]);
    return new Map(prs.map(pr => [pr, { head: head(pr), state: open.has(pr) ? 'OPEN' : 'MERGED', draft: false, roundCap: false }]));
  };
  const intake = createGreenIntake({ dir, queue, facts, readCurrent: pr => ({ head: head(pr), state: 'OPEN', draft: false }), now: () => now,
    ledger: () => {}, ledgerFile: join(root, 'train.jsonl') },
  { cap: policy.intake.greenReadmitCap!, tickMs, windowMs, ...(bounded ? { orphanLookbackMs: lookbackMs, orphanPerSweep: perSweep } : {}) });
  const boarded = () => queue.snapshot().split('\n').filter(Boolean).length;
  return { root, intake, reads, boarded };
}

test('RED before — no lookback, no cap: one sweep reads every PR on disk', async () => {
  const w = world(false);
  try {
    await w.intake.sweep();
    expect(w.reads[0]!.length).toBe(OLD + ORPHANS + FRESH);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
}, HOUR_MS);

test('GREEN after — the shipped YAML reads in-window ⊕ ≤ per_sweep orphans per sweep, inside one tick, and boards every orphan', async () => {
  const w = world(true);
  try {
    const t0 = performance.now();
    await w.intake.sweep();
    const firstSweepMs = performance.now() - t0;
    expect(w.reads[0]!.length).toBe(FRESH + perSweep);
    expect(firstSweepMs).toBeLessThanOrEqual(tickMs);
    for (let i = 0; i * perSweep < ORPHANS; i++) await w.intake.sweep();
    expect(w.boarded()).toBe(FRESH + ORPHANS);
    expect(w.reads.every(r => r.length <= FRESH + perSweep)).toBe(true);
    expect(w.reads.flat().some(pr => pr < 45_000)).toBe(false);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
}, HOUR_MS);
