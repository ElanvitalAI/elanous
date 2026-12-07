// LAND-GRAPH-NOSPIN-WAKE-ON-REVIEW — synthetic ledger (a temp state root) + synthetic review-results dir. The real wakeNospin()
// entry (the one `eln land graph wake-nospin` and the review-waiver tick call) runs the real redecideSinglePr and writes real
// decision rows; only the outer edges are fakes: the PR lookup, the receipt, and the review gate (admits a head that has a
// warn/pass review file in the synthetic dir — the live gate is covered by review-hold tests).
// Scenes: ① same head + a new WARN review after the nospin mark → re-judged (lands) · ② head changed → re-judged on the new head ·
//         ③ same head, no newer review → suppressed (no spin) · ④ the next pass after a wake writes nothing · A→B→A revert wakes.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendLedger, readLedger, type LedgerRow, type PrInfo, type Receipt } from '../land-graph.js';
import { nospinWakes, readReviewResultMarks, wakeNospin, type NospinWakeDeps } from './review-wake.js';

const H = (c: string) => c.repeat(40);
const MARK_AT = '2026-12-07T05:57:59.062Z';
const NOW = new Date('2026-12-07T09:30:00.000Z');
const pr = (n: number, head: string, state: PrInfo['state'] = 'OPEN'): PrInfo =>
  ({ number: n, head, base: 'main', draft: false, state, title: `#${n}`, author: 'OP', files: [`src/mod-${n}.ts`] });
const receipt = (n: number, head: string): Receipt =>
  ({ dir: `/receipts/PREGATE-GREEN/${n}-${head.slice(0, 12)}-sim`, head, host: 'sim', focused: [`src/mod-${n}.test.ts`], rawDir: '', focusedExit: 0, grade: 'L2' });

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (label: string) => { const d = mkdtempSync(join(tmpdir(), `nospin-wake-${label}-`)); dirs.push(d); return d; };

/** A PR parked in nospin wait on `head`: the review-required decision + the nospin mark, exactly as the tick writes them. */
function park(stateRoot: string, n: number, head: string, at = MARK_AT): void {
  appendLedger(stateRoot, { at, mode: 'live', pr: n, head, event: 'decision', action: 'wait', cls: 'review-required', why: 'no clearing review on this PR-own diff' } as LedgerRow);
  appendLedger(stateRoot, { at, mode: 'live', pr: n, head, event: 'nospin.review-requested', patch_id: head, why: 'no clearing review' } as LedgerRow);
}
function review(dir: string, n: number, head: string, verdict: string, at: string): void {
  const p = join(dir, `pr-${n}-${head.slice(0, 12)}.json`);
  writeFileSync(p, JSON.stringify({ reviewed: true, verdict, headCommit: head }));
  const t = new Date(at); utimesSync(p, t, t);
}
function deps(stateRoot: string, reviewDir: string, heads: Record<number, PrInfo>): NospinWakeDeps {
  return {
    stateRoot, mode: 'live',
    prNow: async n => heads[n] ?? null,
    receipt: (n, h) => receipt(n, h),
    olderReceiptHead: () => null,
    focused: () => ({ pass: 5, fail: 0 }),
    security: () => [],
    reviewHold: (p) => {
      const clear = (readReviewResultMarks(reviewDir).get(p.number) ?? []).some(m => p.head.startsWith(m.headPrefix) && (m.verdict === 'warn' || m.verdict === 'pass'));
      return clear ? { admit: true, why: 'clearing review on this head' } : { admit: false, cls: 'review-required', why: 'no clearing review on this PR-own diff' };
    },
  } as NospinWakeDeps;
}
const decisions = (stateRoot: string, n: number) => readLedger(stateRoot).filter(r => r.pr === n && r.event === 'decision');

describe('nospin wake on review / head (LAND-GRAPH-NOSPIN-WAKE-ON-REVIEW)', () => {
  test('① same head + new WARN review after the mark → re-judged through redecideSinglePr (lands)', async () => {
    const root = tmp('review'); const rdir = tmp('rr');
    park(root, 43702, H('a'));
    review(rdir, 43702, H('a'), 'warn', '2026-12-07T09:00:00Z');
    const out = await wakeNospin(deps(root, rdir, { 43702: pr(43702, H('a')) }), rdir, { now: () => NOW });
    expect(out.map(w => [w.pr, w.reason, w.action])).toEqual([[43702, 'review', 'land']]);
    const last = decisions(root, 43702).at(-1)!;
    expect([last.head, last.action, last.why]).toEqual([H('a'), 'land', expect.stringContaining('event: nospin-wake-review')]);
  });

  test('② head changed since the mark → re-judged on the new head (still waits: no review there) · then quiet', async () => {
    const root = tmp('head'); const rdir = tmp('rr');
    park(root, 43601, H('a'));
    review(rdir, 43601, H('a'), 'warn', '2026-12-07T05:00:00Z'); // old head, before the mark
    const d = deps(root, rdir, { 43601: pr(43601, H('b')) });
    const out = await wakeNospin(d, rdir, { now: () => NOW });
    expect(out.map(w => [w.pr, w.head, w.reason, w.cls])).toEqual([[43601, H('b'), 'head-changed', 'review-required']]);
    expect(decisions(root, 43601).at(-1)).toMatchObject({ head: H('b'), cls: 'review-required', why: expect.stringContaining('event: nospin-wake-head-changed') });
    expect(await wakeNospin(d, rdir, { now: () => NOW })).toEqual([]); // same head, no newer review → no spin
    expect(decisions(root, 43601)).toHaveLength(2);
  });

  test('③ same head, no newer review → suppressed · an older review and a review of another head do not wake', async () => {
    const root = tmp('quiet'); const rdir = tmp('rr');
    park(root, 43637, H('a'));
    review(rdir, 43637, H('a'), 'warn', '2026-12-07T05:00:00Z');
    review(rdir, 43637, H('c'), 'pass', '2026-12-07T09:00:00Z');
    expect(await wakeNospin(deps(root, rdir, { 43637: pr(43637, H('a')) }), rdir, { now: () => NOW })).toEqual([]);
    expect(decisions(root, 43637)).toHaveLength(1);
  });

  test('④ the pass after a wake writes nothing · closed / landed / re-classed PRs are left alone', async () => {
    const root = tmp('again'); const rdir = tmp('rr');
    for (const [n, c] of [[43702, 'a'], [43700, 'd'], [43701, 'e'], [43703, 'f']] as const) { park(root, n, H(c)); review(rdir, n, H(c), 'warn', '2026-12-07T09:00:00Z'); }
    appendLedger(root, { at: '2026-12-07T08:00:00Z', mode: 'live', pr: 43701, head: H('e'), event: 'landed', why: '' } as LedgerRow);
    appendLedger(root, { at: '2026-12-07T08:00:00Z', mode: 'live', pr: 43703, head: H('f'), event: 'decision', action: 'wait', cls: 'no-receipt', why: '' } as LedgerRow);
    const d = deps(root, rdir, { 43702: pr(43702, H('a')), 43700: pr(43700, H('d'), 'CLOSED'), 43701: pr(43701, H('e')), 43703: pr(43703, H('f')) });
    expect((await wakeNospin(d, rdir, { now: () => NOW })).map(w => w.pr)).toEqual([43702]);
    const rows = readLedger(root).length;
    expect(await wakeNospin(d, rdir, { now: () => new Date('2026-12-07T09:31:00Z') })).toEqual([]);
    expect(readLedger(root).length).toBe(rows);
  });

  test('A→B→A: an old decision on A does not suppress the revert · placeholders are not reviews', () => {
    const rows = [
      { at: MARK_AT, mode: 'live', pr: 1, head: H('a'), event: 'decision', action: 'wait', cls: 'review-required', why: '' },
      { at: MARK_AT, mode: 'live', pr: 1, head: H('a'), event: 'nospin.review-requested', patch_id: H('a'), why: '' },
      { at: '2026-12-07T07:00:00Z', mode: 'live', pr: 1, head: H('b'), event: 'decision', action: 'wait', cls: 'review-required', why: '' },
    ] as LedgerRow[];
    expect(nospinWakes({ rows, reviews: new Map(), currentHead: () => H('a') }).map(w => w.reason)).toEqual(['head-changed']);
    expect(nospinWakes({ rows, reviews: new Map(), currentHead: () => H('b') })).toEqual([]);
    const dir = tmp('ph');
    writeFileSync(join(dir, `pr-2-${H('b').slice(0, 12)}.json`), JSON.stringify({ reviewed: false }));
    writeFileSync(join(dir, 'triage-2-bbbbbbbbbbbb.json'), '{}');
    expect(readReviewResultMarks(dir).size).toBe(0);
  });
});
