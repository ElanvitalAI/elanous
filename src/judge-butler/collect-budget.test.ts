// JUDGE-COLLECT-BUDGET: the butler's collect pass ends inside its budget — stalest PRs first, the rest carry their last facts.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from './collector.js';

const H = (n: number): string => String(n).padStart(40, 'a');
const PRS = [101, 102, 103, 104];

function deps(dir: string, clock: { t: number }, reads: number[], opts: { budgetMs?: number; hardBudgetMs?: number; carryMaxMs?: number; head?: (pr: number) => string } = {}): CollectorDeps {
  const head = opts.head ?? H;
  return {
    merged: new Map(PRS.map(p => [p, 'm'.repeat(40)])), landedHead: pr => head(pr), cacheDir: dir,
    prMeta: pr => ({ head: head(pr), files: ['src/x.ts'], title: `T${pr}`, body: null, headRef: null }),
    // each fresh read costs 50 s on the test clock (a slow git call at HQ load)
    receipt: (pr, h) => { reads.push(pr); clock.t += 50_000; return { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-x`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }; },
    security: () => [],
    budget: { budgetMs: opts.budgetMs ?? 100_000, hardBudgetMs: opts.hardBudgetMs ?? 1_000_000, carryMaxMs: opts.carryMaxMs ?? 3 * 3_600_000, clock: () => clock.t },
  };
}

describe('JUDGE-COLLECT-BUDGET', () => {
  test('first pass reads every never-read PR even past the budget; later passes carry past the budget and rotate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jb-collect-'));
    const clock = { t: 1_000_000 };
    const r1: number[] = [];
    const f1 = collectPrFacts(PRS, deps(dir, clock, r1));
    expect(r1).toEqual(PRS); // never-read PRs are always read (no facts to carry)
    expect([...f1.values()].every(f => f.receipt !== null)).toBe(true);
    const stored = JSON.parse(readFileSync(join(dir, 'pr-facts.json'), 'utf8')) as Record<string, { at: number }>;
    expect(Object.keys(stored).sort()).toEqual(PRS.map(String));

    clock.t += 60_000;
    const r2: number[] = [];
    const f2 = collectPrFacts(PRS, deps(dir, clock, r2));
    expect(r2).toEqual([101, 102]); // stalest first; budget 100 s = 2 reads, the rest carried
    expect(f2.get(104)?.carried).toBe(true);
    expect(f2.get(101)?.carried).toBeUndefined();
    expect(f2.get(104)?.receipt?.head).toBe(H(104)); // carried facts are whole
    clock.t += 60_000;
    const r3: number[] = [];
    collectPrFacts(PRS, deps(dir, clock, r3));
    expect(r3).toEqual([103, 104]); // the tail is read next pass
  }, 60_000);

  test('a carried fact needs the same landed head and a young enough row', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jb-collect-'));
    const clock = { t: 1_000_000 };
    collectPrFacts(PRS, deps(dir, clock, []));
    clock.t += 60_000;
    const r: number[] = [];
    // PR 104 landed on a new head → it is read fresh even past the budget
    const f = collectPrFacts(PRS, deps(dir, clock, r, { head: pr => (pr === 104 ? H(9104) : H(pr)) }));
    expect(r).toContain(104);
    expect(f.get(104)?.landedHead).toBe(H(9104));
    clock.t += 4 * 3_600_000;
    const r2: number[] = [];
    collectPrFacts(PRS, deps(dir, clock, r2));
    expect(r2.sort()).toEqual(PRS); // every row past the carry age → read again
  }, 60_000);

  test('past the hard budget nothing is read — a never-read PR waits and is read first next pass', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jb-collect-'));
    const clock = { t: 1_000_000 };
    const r1: number[] = [];
    const f1 = collectPrFacts(PRS, deps(dir, clock, r1, { hardBudgetMs: 100_000 }));
    expect(r1).toEqual([101, 102]);
    expect(f1.has(102)).toBe(false); // the deadline interrupted this PR before its facts were complete
    expect(f1.has(103)).toBe(false);
    const r2: number[] = [];
    const f2 = collectPrFacts(PRS, deps(dir, clock, r2, { hardBudgetMs: 100_000 }));
    expect(r2).toEqual([102, 103]); // incomplete and never-read PRs precede completed facts
    expect(f2.has(102)).toBe(true);
    expect(f2.has(103)).toBe(false);
    expect(f2.has(104)).toBe(false);
    const r3: number[] = [];
    const f3 = collectPrFacts(PRS, deps(dir, clock, r3, { hardBudgetMs: 100_000 }));
    expect(r3).toEqual([103, 104]);
    expect(f3.has(103)).toBe(true);
    expect(f3.has(104)).toBe(false);
  }, 60_000);

  test('no budget = every PR read (the fresh read before a sign)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jb-collect-'));
    const clock = { t: 1_000_000 };
    collectPrFacts(PRS, deps(dir, clock, []));
    const r: number[] = [];
    const { budget: _b, ...unbudgeted } = deps(dir, clock, r);
    collectPrFacts(PRS, unbudgeted);
    expect(r).toEqual(PRS);
  }, 60_000);
});
