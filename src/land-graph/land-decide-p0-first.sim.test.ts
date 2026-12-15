// LAND-DECIDE-P0-FIRST (12-10 21:3x KST P0): #45113 (the p0 fix that unblocks the land train) decided «land» at 12:23Z, then
// «decide budget 180 s spent · re-decide next tick» at 12:37Z — decide runs inline (LAND-DECIDE-INLINE-EMERGENCY) and the p0-first
// order ran only in fanout mode, so the p0 PR waited behind every older budget park.
// Scene: inline decide (no facts desk) · each re-measure costs 10 s · budget 180 s · 40 PRs (the cold tick parks 22) · then a new
// p0 PR arrives. Done-when: the warm tick decides the p0 PR first (never «decide budget … spent»), the parked tail still drains.
import { afterEach, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncrementalDecideDeps } from './incremental-decide.js';
import { tickLand, type LandDeps, type PrInfo } from './land-graph.js';
import { createReviewIndex, loadReviewHoldPolicy, LAND_REVIEW_HOLD_POLICY_FILE } from './review-hold.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;
const pr = (n: number, title = `feat: #${n}`): PrInfo => ({ number: n, head: sha('a', n), base: 'main', draft: false, state: 'OPEN', title,
  author: 'HAND-AGY-3', files: [`src/mod-${n}/index.ts`], headRef: `hand/pr-${n}` });

test('inline decide under a spent budget: a p0 PR is decided before the older budget parks', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-p0-first-')); dirs.push(stateRoot);
  let prs = Array.from({ length: 40 }, (_, i) => pr(60_000 + i));
  let clockMs = 0;
  const measured: number[] = [];
  const incremental: IncrementalDecideDeps = {
    mainSha: () => sha('m', 1), mainChangedFiles: () => new Set(),
    receiptFingerprint: (n, h) => `none:${n}:${h.slice(0, 12)}`,
  };
  const deps = (): LandDeps => ({
    now: () => new Date('2026-12-10T12:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: (n) => { measured.push(n); clockMs += 10_000; return null; },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    incremental, clock: () => clockMs, decideBudgetSec: 180, orderPriority: /(?:^|\b)p0\b/iu,
  });
  const cold = await tickLand(deps());
  expect(cold.budget?.deferredDecides ?? 0).toBeGreaterThan(10);
  const fix = pr(60_100, '[OP] p0 fix(green-intake): bounded lookback');
  prs = [...prs, fix];
  measured.length = 0; clockMs = 0;
  const warm = await tickLand(deps());
  expect(measured[0]).toBe(fix.number);
  const verdict = warm.decisions.find(d => d.pr === fix.number);
  expect(verdict?.why ?? '').not.toMatch(/^decide budget /);
  // the parked tail is still decided ahead of the non-p0 cache hits (LAND-DECIDE-HOLD-CHANGED-COST order kept after the p0)
  expect(measured.length).toBeGreaterThan(5);
}, 60_000);

test('LAND-DECIDE-P0-FIRST follow-up: receiptFingerprint runs once per PR per tick and lazy mainChangedFiles skips already-dirty PRs', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-decide-memo-')); dirs.push(stateRoot);
  let main = sha('m', 1);
  let mainDiffCalls = 0;
  const fpCalls = new Map<number, number>();
  let prs: PrInfo[] = [pr(70_001), pr(70_002), pr(70_003)];
  const incremental: IncrementalDecideDeps = {
    mainSha: () => main,
    mainChangedFiles: (from, to) => {
      mainDiffCalls++;
      return from === to ? new Set() : new Set(['src/mod-70003/index.ts']);
    },
    receiptFingerprint: (n, h) => {
      fpCalls.set(n, (fpCalls.get(n) ?? 0) + 1);
      return `none:${n}:${h.slice(0, 12)}`;
    },
  };
  const deps = (): LandDeps => ({
    now: () => new Date('2026-12-10T12:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: () => null,
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    incremental, decideBudgetSec: 180, decideMainIndependent: ['no-receipt'],
  });
  await tickLand(deps());
  fpCalls.clear(); mainDiffCalls = 0;

  // Move main, change 70_001's head, and keep 70_002/70_003 unchanged on main-independent no-receipt.
  main = sha('m', 2);
  prs = [{ ...prs[0]!, head: sha('b', 70_001) }, prs[1]!, prs[2]!];
  await tickLand(deps());
  for (const n of [70_001, 70_002, 70_003]) expect(fpCalls.get(n)).toBe(1);
  expect(mainDiffCalls).toBe(0);
}, 60_000);

test('LAND-DECIDE-P0-FIRST follow-up: loadReviewHoldPolicy and createReviewIndex cache unchanged YAML and legacy JSON files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-cache-')); dirs.push(dir);
  const policyCopy = join(dir, 'hold.yaml');
  const rawYaml = fs.readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8')
    .replace(/delegation_policy:\s*[^\n]+/, '');
  writeFileSync(policyCopy, rawYaml);
  const readSpy = spyOn(fs, 'readFileSync');
  try {
    const first = loadReviewHoldPolicy(policyCopy);
    const readsAfterFirst = readSpy.mock.calls.filter(c => c[0] === policyCopy).length;
    const second = loadReviewHoldPolicy(policyCopy);
    const third = loadReviewHoldPolicy(policyCopy);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(readSpy.mock.calls.filter(c => c[0] === policyCopy).length).toBe(readsAfterFirst);

    const legacyDir = join(dir, 'review-results');
    mkdirSync(legacyDir, { recursive: true });
    const legacyFile = join(legacyDir, 'pr-80001-aaaaaaaaaaaa.json');
    const headA = 'a'.repeat(40);
    writeFileSync(legacyFile, JSON.stringify({
      reviewed: true, verdict: 'pass', headCommit: headA, respondedModel: 'codex', securityFindings: [],
    }));
    utimesSync(legacyFile, new Date('2026-12-10T10:00:00Z'), new Date('2026-12-10T10:00:00Z'));
    const index = createReviewIndex(dir, () => true);
    const r1 = index(80_001);
    const r2 = index(80_001);
    expect(r1).toHaveLength(1);
    expect(r2).toEqual(r1);
    expect(readSpy.mock.calls.filter(c => String(c[0]).endsWith('pr-80001-aaaaaaaaaaaa.json')).length).toBeLessThanOrEqual(1);
  } finally {
    readSpy.mockRestore();
  }
});

for (const fanout of [false, true]) {
  test(`live ${fanout ? 'fanout' : 'inline'}: a second p0 is parked if the first p0 exhausts the same tick budget`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'land-p0-spent-')); dirs.push(stateRoot);
    const prs = [pr(90_001, 'p0 first'), pr(90_002, 'p0 second')];
    let clockMs = 0;
    const measured: number[] = [];
    const spend = (n: number) => { measured.push(n); clockMs += 10_000; };
    const desk: NonNullable<LandDeps['factsDesk']> = {
      collect: () => [], open: () => [],
      submit: ({ pr: item }) => {
        spend(item.number);
        return { key: String(item.number), reused: false, terminal: false, status: 'queued' };
      },
    };
    const result = await tickLand({
      now: () => new Date('2026-12-10T12:00:00Z'), stateRoot, mode: 'live', slots: 2,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: n => { spend(n); return null; }, olderReceiptHead: () => null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      clock: () => clockMs, decideBudgetSec: 10, orderPriority: /(?:^|\b)p0\b/iu,
      ...(fanout ? { factsDesk: desk } : {}),
    });
    expect(measured).toEqual([prs[0]!.number]);
    expect(result.decisions.find(d => d.pr === prs[1]!.number)?.why).toMatch(/^decide budget 10 s spent/);
    expect(result.budget?.deferredDecides).toBe(1);
  }, 60_000);

  test(`live ${fanout ? 'fanout' : 'inline'}: p0 beats 640 budget parks and 312 other PRs`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'land-p0-live-')); dirs.push(stateRoot);
    const old = Array.from({ length: 641 }, (_, i) => pr(100_000 + i));
    const fresh = Array.from({ length: 312 }, (_, i) => pr(200_000 + i));
    const priority = pr(300_000, '[OP] p0 fix: unblock land');
    let prs = old;
    let clockMs = 0;
    const measured: number[] = [];
    const incremental: IncrementalDecideDeps = {
      mainSha: () => sha('m', 1), mainChangedFiles: () => new Set(),
      receiptFingerprint: (n, h) => `none:${n}:${h.slice(0, 12)}`,
    };
    const desk: NonNullable<LandDeps['factsDesk']> = {
      collect: () => [], open: () => [],
      submit: ({ pr: item }) => {
        measured.push(item.number); clockMs += 10_000;
        return { key: String(item.number), reused: false, terminal: false, status: 'queued' };
      },
    };
    const deps = (): LandDeps => ({
      now: () => new Date('2026-12-10T12:00:00Z'), stateRoot, mode: 'live', slots: 2,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: n => { measured.push(n); clockMs += 10_000; return null; },
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      incremental, clock: () => clockMs, decideBudgetSec: 10, orderPriority: /(?:^|\b)p0\b/iu,
      ...(fanout ? { factsDesk: desk } : {}),
    });
    const cold = await tickLand(deps());
    expect(cold.decisions.filter(d => (d.why ?? '').startsWith('decide budget '))).toHaveLength(640);
    prs = [...old, ...fresh, priority]; measured.length = 0; clockMs = 0;
    const warm = await tickLand(deps());
    console.log(`P0 scene ${fanout ? 'fanout' : 'inline'}: first PR=${warm.decisions[0]?.pr} why=${warm.decisions[0]?.why} budgetPark=${(warm.decisions[0]?.why ?? '').startsWith('decide budget ')}`);
    expect(warm.decisions[0]?.pr).toBe(priority.number);
    expect(measured[0]).toBe(priority.number);
    expect(warm.decisions[0]?.why ?? '').not.toMatch(/^decide budget /);
    expect(warm.budget?.deferredDecides).toBeGreaterThan(0);
  }, 60_000);
}

test('P0 docs reach the normal gates after ordinary work spends the decision budget', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-docs-priority-')); dirs.push(stateRoot);
  const docs = [2, 3, 4, 5].map(n => ({ ...pr(n, 'p0: docs'), files: [`docs/${n}.md`] }));
  const prs = [pr(1, 'p0: regular code'), ...docs, pr(6, 'ordinary code')];
  let ms = 0;
  const measured: number[] = [];
  const deps: LandDeps = {
    now: () => new Date('2026-12-10T12:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    order: candidates => [...candidates],
    receipt: (n, head) => {
      measured.push(n);
      ms += n === 1 ? 180_000 : 10_000;
      return n === 1 || n === 3 ? null : { dir: '/receipt', rawDir: '/raw', head, host: 'test', focused: [] };
    },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    reviewHold: p => p.number === 4 ? { admit: false, cls: 'held', why: 'explicit hold' }
      : p.number === 5 ? { admit: false, cls: 'review-fail', why: 'blocking review' } : null,
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    clock: () => ms, decideBudgetSec: 180, orderPriority: /(?:^|\b)p0\b/iu,
  };
  const result = await tickLand(deps);
  expect(measured).toEqual([1, 2, 3, 4, 5]);
  expect(result.decisions.find(d => d.pr === 2)).toMatchObject({ action: 'land', why: 'same-head receipt receipt · doc-only L0' });
  expect(result.decisions.find(d => d.pr === 3)).toMatchObject({ action: 'wait', cls: 'no-receipt' });
  expect(result.decisions.find(d => d.pr === 4)).toMatchObject({ action: 'hold', cls: 'held' });
  expect(result.decisions.find(d => d.pr === 5)).toMatchObject({ action: 'refuse', cls: 'review-must-fix' });
  expect(result.decisions.find(d => d.pr === 6)?.why).toBe('decide budget 180 s spent · re-decide next tick');
});

test('same-verdict repeats yield at 60 seconds while changed heads still get measured', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repeat-cap-')); dirs.push(stateRoot);
  let prs = [pr(11), pr(12), pr(13), pr(14), pr(15)];
  let main = sha('m', 1);
  let ms = 0;
  let measurementMs = 0;
  let gateChanged = false;
  const measured: number[] = [];
  const deps: LandDeps = {
    now: () => new Date('2026-12-10T12:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    order: candidates => [...candidates],
    receipt: (n, head) => {
      measured.push(n);
      ms += measurementMs;
      return (n === 14 && gateChanged) || (n === 15 && head.startsWith('b'))
        ? { dir: '/receipt', rawDir: '/raw', head, host: 'test', focused: [] } : null;
    },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    incremental: {
      mainSha: () => main,
      mainChangedFiles: () => new Set(prs.flatMap(p => p.files)),
      receiptFingerprint: n => n === 14 && gateChanged ? 'receipt moved' : 'none',
    },
    clock: () => ms, decideBudgetSec: 180,
  };
  await tickLand(deps);
  measured.length = 0;
  measurementMs = 35_000;
  gateChanged = true;
  main = sha('m', 2);
  prs = [...prs.slice(0, 4), { ...pr(15), head: sha('b', 15) }];
  const warm = await tickLand(deps);
  expect(measured).toEqual([11, 14, 15]);
  expect(warm.remeasured?.sameVerdict).toBe(1);
  expect(warm.budget?.deferredDecides).toBe(2);
  expect(warm.decisions.find(d => d.pr === 13)?.why).toBe('decide budget repeat measurement cap spent · re-decide next tick');
  expect(warm.decisions.find(d => d.pr === 14)).toMatchObject({ action: 'refuse', cls: 'no-focused-stage' });
  expect(warm.decisions.find(d => d.pr === 15)).toMatchObject({
    head: 'b000000000000000000000000000000000000015', action: 'refuse', cls: 'no-focused-stage',
  });

  measured.length = 0;
  await tickLand(deps);
  expect(measured).toEqual([12]);

  const dispatched: number[] = [];
  main = sha('m', 3);
  const fanout = await tickLand({
    ...deps,
    factsDesk: {
      collect: () => [], open: () => [],
      submit: ({ pr: item }) => {
        dispatched.push(item.number);
        ms += 35_000;
        return { key: String(item.number), reused: false, terminal: false, status: 'queued' };
      },
    },
  });
  expect(dispatched).toEqual([13]);
  expect(fanout.budget?.deferredDecides).toBe(4);
});

test('300 PRs across ten ticks keep moving under docs and repeat allowances', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-budget-replay-')); dirs.push(stateRoot);
  const prs = Array.from({ length: 300 }, (_, i) => i < 80
    ? { ...pr(1000 + i, 'p0: docs'), files: [`docs/${i}.md`] } : pr(1000 + i));
  let ms = 0;
  let tick = 0;
  let measured: number[] = [];
  const deps: LandDeps = {
    now: () => new Date(Date.UTC(2026, 11, 10, 12, tick * 2)), stateRoot, mode: 'shadow', slots: 2,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: n => { measured.push(n); ms += 1500; return null; },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    incremental: {
      mainSha: () => sha('m', Math.max(2, tick)),
      mainChangedFiles: () => new Set(prs.slice(80, 140).flatMap(p => p.files)),
      receiptFingerprint: () => 'none',
    },
    clock: () => ms, decideBudgetSec: 180, orderPriority: /(?:^|\b)p0\b/iu,
  };
  const seen = new Set<number>();
  const streaks = new Map<number, number>();
  for (; tick < 10; tick++) {
    ms = 0;
    measured = [];
    const result = await tickLand(deps);
    for (const n of measured) seen.add(n);
    expect(result.remeasured?.sameVerdict ?? 0).toBeLessThanOrEqual(40);
    for (const decision of result.decisions) {
      const parked = decision.why.startsWith('decide budget ');
      streaks.set(decision.pr, parked ? (streaks.get(decision.pr) ?? 0) + 1 : 0);
    }
    expect(Math.max(...streaks.values())).toBeLessThan(3);
  }
  expect(seen.size).toBe(300);
});
