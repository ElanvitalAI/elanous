import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CollectorDeps } from '../../judge-butler/collector.js';
import type { PrFacts } from '../../judge-butler/done-when.js';
import { fileDeskStore } from '../gate-desk/index.js';
import { fleetFacts } from './fleet.js';
import { loadPrFactsCachePolicy, signingCache } from './sign-cache.js';
import { locallyMissing, memoReceipt } from './read-order.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'judge-sweep-'));
  const file = join(root, 'cache.json');
  const interval = loadPrFactsCachePolicy().inactiveRefreshTicks;
  const prs = Array.from({ length: 40 }, (_, i) => i + 1); // reason: enough PRs to see the spread
  const head = 'a'.repeat(40);
  const receipt = { head, dir: 'PREGATE-GREEN/example', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 };
  const reads: number[] = [], reviews: number[] = [];
  let clear = true;
  const deps: CollectorDeps = { merged: new Map(prs.map(pr => [pr, head])), landedHead: () => head,
    prMeta: () => null, receipt: pr => { reads.push(pr); return receipt; }, security: () => [],
    contractReview: pr => { reviews.push(pr); return { reviewCoreClear: clear, securityClear: true }; } };
  const open = () => signingCache(root, () => null, () => {}, { file, epoch: () => 'rules', inactiveRefreshTicks: interval, ruling: () => '' });
  const seed = open();
  seed.beginPass();
  for (const pr of prs) seed.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head, files: ['src/x.ts'],
    securityFindings: [], receipt, binding: null, reviewCoreClear: true, securityClear: true } as PrFacts, true);
  seed.flush(true);
  const header = JSON.parse(readFileSync(file, 'utf8')) as { pass: number; checks?: unknown };
  header.pass += interval * 10; // reason: all seeded rows are long overdue
  writeFileSync(file, JSON.stringify(header));
  const store = fileDeskStore(join(root, 'desk'));
  const sweep = (deadline?: number, now = () => 0) => {
    const cache = open(), pending: number[] = [], stats: Array<{ checked: number; deadlineLeft: number }> = [];
    const read = fleetFacts({ cache, sources: deps, store, kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null,
      version: 'test', pending: pr => pending.push(pr), deadline, now, observeSweep: row => stats.push(row) });
    return { cache, rows: read(prs, true, 'cache-only'), pending, stats };
  };
  return { root, file, interval, prs, deps, reads, reviews, open, sweep, changeReview: () => { clear = false; } };
}

describe('signing cache sweep', () => {
  test('a checked old row survives a process restart without another source read', () => {
    const w = fixture(), first = w.sweep();
    expect(first.rows.size).toBe(w.prs.length);
    expect(w.reads).toEqual(w.prs);
    expect(w.reviews).toEqual(w.prs);
    const tokens = w.prs.map(pr => first.cache.token(pr));
    w.reads.length = 0; w.reviews.length = 0;
    const second = w.sweep();
    expect(second.rows.size).toBe(w.prs.length);
    expect(w.reads.length).toBeLessThanOrEqual(Math.ceil(w.prs.length / w.interval));
    expect(w.reviews.length).toBe(w.reads.length);
    expect(w.prs.map(pr => second.cache.token(pr))).toEqual(tokens);
  });

  test('checked rows spread their next checks within twice the policy interval', () => {
    const w = fixture(); w.sweep();
    const seen = new Map<number, number>();
    for (let pass = 1; pass <= 2 * w.interval; pass++) {
      w.reads.length = 0; w.sweep();
      for (const pr of w.reads) if (!seen.has(pr)) seen.set(pr, pass);
    }
    expect(seen.size).toBe(w.prs.length);
    expect(new Set(seen.values()).size === 1).toBe(w.interval === 1);
    expect([...seen.values()].every(pass => pass <= w.interval + w.interval)).toBe(true);
  });

  test('the final signing lookup refuses a changed review outside the ledger', () => {
    const w = fixture(); const { cache } = w.sweep();
    expect(cache.lookup(w.prs[0]!, w.deps, false)).toBeDefined();
    w.changeReview();
    expect(cache.lookup(w.prs[0]!, w.deps, true)).toBeUndefined();
  });

  test('deadline keeps reuse rows and resumes the left rows first', () => {
    const w = fixture(); w.sweep();
    const header = JSON.parse(readFileSync(w.file, 'utf8')) as { checks: Record<string, unknown> };
    for (const pr of w.prs.slice(0, w.prs.length / 2)) delete header.checks[String(pr)];
    writeFileSync(w.file, JSON.stringify(header));
    const cut = w.sweep(0);
    expect(cut.rows.size).not.toBe(0);
    expect(cut.pending).not.toEqual([]);
    expect(cut.stats[0]?.deadlineLeft).toBe(cut.pending.length);
    w.reads.length = 0;
    const next = w.sweep();
    expect(w.reads[0]).toBe(cut.pending[0]);
    expect(next.rows.size).toBe(w.prs.length);
  });

  test('an unreadable receipt mark still asks the receipt source', () => {
    const w = fixture(), pr = w.prs[0]!, cache = w.open();
    cache.begin(pr)({ pr, merged: true, landedHead: 'a'.repeat(40), ledgerHead: 'a'.repeat(40), files: ['src/x.ts'],
      securityFindings: [], receipt: null, binding: null } as PrFacts, true);
    const deps = { ...w.deps, receiptMark: () => { throw new Error('unreadable'); } };
    expect(cache.tier(pr, deps)).toBe('active');
    expect(w.reads).toEqual([pr]);
  });

  test('a header written before checked passes existed still loads', () => {
    const w = fixture();
    const header = JSON.parse(readFileSync(w.file, 'utf8')) as { checks?: unknown };
    delete header.checks; writeFileSync(w.file, JSON.stringify(header));
    expect(w.sweep().rows.size).toBe(w.prs.length);
  });
});

test('a missing receipt mark survives restart and changes are read immediately', () => {
  const w = fixture(), pr = w.prs[0]!, head = 'a'.repeat(40), cache = w.open();
  cache.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head, files: ['src/x.ts'],
    securityFindings: [], receipt: null, binding: null } as PrFacts, true);
  let mark = 'unchanged';
  const asks: number[] = [];
  const deps = { ...w.deps, receiptMark: () => mark, receipt: (n: number) => { asks.push(n); return null; } };
  cache.tier(pr, deps); cache.flush(true);
  asks.length = 0;
  const restarted = w.open();
  restarted.tier(pr, deps);
  expect(asks).toEqual([]);
  mark = 'changed';
  restarted.tier(pr, deps);
  expect(asks).toEqual([pr]);
});

test('collect and ordering ask one receipt while final lookup asks again', () => {
  const w = fixture(), pr = w.prs[0]!, head = 'a'.repeat(40), cache = w.open(), asks: number[] = [];
  cache.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head, files: ['src/x.ts'],
    securityFindings: [], receipt: null, binding: null } as PrFacts, true);
  const deps = { ...w.deps, receipt: (n: number) => { asks.push(n); return null; } };
  const sources = { ...deps, receipt: memoReceipt(deps) };
  fleetFacts({ cache, sources, store: fileDeskStore(join(w.root, 'turn')), kinds: { kinds: new Map() } as never,
    build: null, policyHash: null, main: null, version: 'test', pending: () => {} })([pr], true, 'cache-only');
  locallyMissing(w.root, sources, () => null)({ id: 'C', status: 'yellow' }, [pr]);
  expect(asks).toEqual([pr]);
  cache.lookup(pr, deps, true);
  expect(asks).toEqual([pr, pr]);
});
