// LAND-DECIDE-BUDGET-STARVATION (12-12 19:5x KST P0 · OP 대행 · 주인 TRAIN-MANAGER): land ledger 10Z — 57 of 100 decisions «decide
// budget 180 s spent · re-decide next tick» · 16 of 38 harvested fleet PRs last read that verdict · 2 landed · last tick decide 288 s
// of 313 s. The 10:40Z tick re-measured 32 PRs: 15 stacked «waits-on-base» on a main move (their verdict follows the base PR) · 6
// pregate-red on a review-only «hold-changed» · and the budget-parked tail (mostly no-receipt / RED) went first, so a GREEN car behind
// it parked again.
// Scene: 100 synthetic PRs · each re-measure costs 10 s of tick clock (slow re-measure injected) · budget 180 s.
// Done-when: ① every car that can land (GREEN same head · docs only) is measured inside the budget ahead of the parked tail, the tail
// still drains oldest first · ② a main move re-measures no «waits-on-base» PR · a review-only move re-measures no no-receipt /
// pregate-red PR · an own hold still re-decides at once · ③ the policy keys are read from train-manager agent.yaml.
// No shadow mode: the rule is live in the land graph the moment the PR lands.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyPrDirtyReason, decideBudgetRank, reviewHeldPart, type DecideCacheEntry, type IncrementalDecideDeps } from './incremental-decide.js';
import { tickLand, type LandDeps, type PrInfo } from './land-graph.js';
import { liveLandDeskDeps } from '../cli/land-graph-cli.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const root = (): string => { const d = mkdtempSync(join(tmpdir(), 'land-starve-')); dirs.push(d); return d; };
const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;
const pr = (n: number, files = [`src/mod-${n}/index.ts`]): PrInfo => ({ number: n, head: sha('a', n), base: 'main', draft: false, state: 'OPEN',
  title: `feat: #${n}`, author: 'HAND-AGY-3', files, headRef: `hand/pr-${n}` });
const green = (n: number, h: string): string => `verified-receipts|g:${n}-${h.slice(0, 12)}-x`;

describe('LAND-DECIDE-BUDGET-STARVATION', () => {
  test('100 PRs · 10 s re-measures · 180 s budget: cars that can land are decided first, the parked tail drains oldest first', async () => {
    const stateRoot = root();
    let clockMs = 0; let nowMs = Date.parse('2026-12-12T10:00:00.000Z');
    const measured: number[] = [];
    const docs = pr(80_099, ['docs/manual/MANUAL-x.md']);
    const prs = [...Array.from({ length: 99 }, (_, i) => pr(80_000 + i)), docs];
    const fp = new Map<number, string>();
    const incremental: IncrementalDecideDeps = {
      mainSha: () => sha('m', 1), mainChangedFiles: () => new Set(),
      receiptFingerprint: (n, h) => fp.get(n) ?? `verified-receipts|none:${n}:${h.slice(0, 12)}`,
    };
    const deps = (): LandDeps => ({
      now: () => new Date(nowMs), stateRoot, mode: 'shadow', slots: 2,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (n) => { measured.push(n); clockMs += 10_000; return null; },
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      incremental, clock: () => clockMs, decideBudgetSec: 180,
    });
    // tick 1 (cold): 18 measured · 82 parked «decide budget 180 s spent»
    await tickLand(deps());
    const first = [...measured];
    expect(first.length).toBe(18); // 10 s each: the 19th check sees 180 s spent
    // between ticks: 10 of the measured PRs get a same-head GREEN receipt (the fleet harvest) — they sit BEHIND 81 parked heads
    const greens = first.filter(n => n !== docs.number).slice(0, 10);
    for (const n of greens) fp.set(n, green(n, sha('a', n)));
    measured.length = 0; clockMs = 0; nowMs += 30 * 60_000;
    const t2 = await tickLand(deps());
    // ① the cars that can land go first — none of them parked
    // the docs-only PR, if it was parked in tick 1, is a car that can land too (a measured one is a free cache hit now)
    const canLand = [...greens, ...(first.includes(docs.number) ? [] : [docs.number])].sort((a, b) => a - b);
    expect(measured.slice(0, canLand.length).sort((a, b) => a - b)).toEqual(canLand);
    expect(t2.decisions.filter(d => canLand.includes(d.pr) && /^decide budget /.test(d.why ?? ''))).toEqual([]);
    // the parked tail follows, in land order (all parked by the same tick), and is never starved: tick 3 picks up where tick 2 stopped
    const tail2 = measured.slice(canLand.length);
    expect(tail2.length).toBeGreaterThan(0);
    expect(tail2.every(n => !first.includes(n))).toBe(true);
    measured.length = 0; clockMs = 0; nowMs += 30 * 60_000;
    await tickLand(deps());
    expect(measured.every(n => !tail2.includes(n) && !first.includes(n))).toBe(true);
    expect(measured.length).toBe(18);
  }, 60_000);

  test('re-measure only what changed: a main move skips waits-on-base · a review-only move skips no-receipt · waits-on-base · an own hold still re-decides', async () => {
    const stateRoot = root();
    let main = sha('m', 1);
    let clockMs = 0;
    const measured: number[] = [];
    const base = pr(81_000);
    // 20 stacked PRs on one base (the hot-file-split chain shape) ⊕ 79 no-receipt PRs on main
    const stacked = Array.from({ length: 20 }, (_, i) => ({ ...pr(81_100 + i), base: base.headRef! }));
    const plain = Array.from({ length: 79 }, (_, i) => pr(81_200 + i));
    const prs = [base, ...stacked, ...plain];
    let rh = 'rh:[null,true,[],[]]';
    const incremental: IncrementalDecideDeps = {
      mainSha: () => main, mainChangedFiles: () => new Set(prs.flatMap(p => p.files)), // main touched every file
      receiptFingerprint: (n, h) => `verified-receipts|none:${n}:${h.slice(0, 12)}`,
    };
    const deps = (): LandDeps => ({
      now: () => new Date('2026-12-12T10:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (n) => { measured.push(n); clockMs += 10_000; return null; },
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      reviewHoldFp: () => rh,
      incremental, clock: () => clockMs,
      decideMainIndependent: ['no-receipt', 'pregate-red', 'review-must-fix', 'waits-on-base'],
      decideReviewIndependent: ['no-receipt', 'pregate-red', 'waits-on-base'],
    });
    const cold = await tickLand(deps());
    expect(cold.decisions.filter(d => stacked.some(s => s.number === d.pr)).every(d => d.cls === 'waits-on-base')).toBe(true);
    // main moves (touching every file) and a review row lands on every PR's review-hold fingerprint
    main = sha('m', 2); rh = 'rh:[null,true,[["ffff","pass","2026-12-12T10:30:00.000Z",0,null]],[]]';
    measured.length = 0; clockMs = 0;
    const warm = await tickLand({ ...deps(), decideBudgetSec: 180 });
    expect(warm.incremental?.reasons).toEqual({});
    expect(measured).toEqual([]);
    expect(warm.budget?.deferredDecides ?? 0).toBe(0);
    // an own hold on one PR still re-decides it at once
    mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(stateRoot, 'land-graph', 'holds.json'), JSON.stringify({ [String(plain[3]!.number)]: { reason: 'OP hold', by: 'OP' } }));
    measured.length = 0;
    const held = await tickLand({ ...deps(), decideBudgetSec: 180 });
    expect(held.incremental?.reasons).toEqual({ 'hold-changed': 1 });
    expect(measured).toEqual([plain[3]!.number]);
    // the explicit held mark inside the review-hold fingerprint is decided before the receipt — it still re-decides every PR at once
    rh = 'rh:["held by OP",true,[["ffff","pass","2026-12-12T10:30:00.000Z",0,null]],[]]';
    measured.length = 0;
    const marked = await tickLand({ ...deps(), decideBudgetSec: 3600 });
    expect(marked.incremental?.reasons['hold-changed']).toBe(prs.length);
    // every inline re-measure is listed (no cap) and counted
    expect(marked.remeasured?.rows.length).toBe(prs.length);
    expect(marked.remeasured?.sameVerdict).toBe(marked.remeasured?.rows.filter(r => r.same).length);
  }, 60_000);

  test('a hold-only move is a re-measure in the budget order — decided ahead of the true cache hits (#45701 review r2)', async () => {
    const stateRoot = root();
    const prs = Array.from({ length: 30 }, (_, i) => pr(84_000 + i));
    const incremental: IncrementalDecideDeps = {
      mainSha: () => sha('m', 1), mainChangedFiles: () => new Set(),
      receiptFingerprint: (n, h) => `verified-receipts|none:${n}:${h.slice(0, 12)}`,
    };
    const deps = (budget?: number): LandDeps => ({
      now: () => new Date('2026-12-12T10:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      incremental, ...(budget ? { decideBudgetSec: budget } : {}),
    });
    await tickLand(deps());
    const last = prs[29]!.number;
    mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(stateRoot, 'land-graph', 'holds.json'), JSON.stringify({ [String(last)]: { reason: 'OP hold', by: 'OP' } }));
    const warm = await tickLand(deps(180));
    expect(warm.incremental?.reasons).toEqual({ 'hold-changed': 1 });
    const order = warm.decisions.map(d => d.pr).filter(n => prs.some(p => p.number === n));
    expect(order[0]).toBe(last);
  }, 60_000);

  test('a stacked PR is never ranked as a cache hit — its base move is found in the pass ahead of the true hits (#45701 review r3)', async () => {
    const stateRoot = root();
    const base = pr(85_000);
    const plain = Array.from({ length: 20 }, (_, i) => pr(85_100 + i));
    const child = { ...pr(85_200), base: base.headRef! };
    let baseNow: PrInfo = base;
    const list = (): PrInfo[] => [baseNow, ...plain, child];
    const incremental: IncrementalDecideDeps = {
      mainSha: () => sha('m', 1), mainChangedFiles: () => new Set(),
      receiptFingerprint: (n, h) => `verified-receipts|none:${n}:${h.slice(0, 12)}`,
    };
    const deps = (budget?: number): LandDeps => ({
      now: () => new Date('2026-12-12T10:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
      listPrs: async () => list(), prNow: async n => list().find(p => p.number === n) ?? null,
      receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      incremental, ...(budget ? { decideBudgetSec: budget } : {}),
    });
    await tickLand(deps());
    baseNow = { ...base, head: sha('b', 85_000) }; // the base PR moves: the child's base fingerprint changes
    const warm = await tickLand(deps(180));
    expect(warm.incremental?.reasons['hold-changed']).toBe(1);
    const order = warm.decisions.map(d => d.pr);
    expect(order.indexOf(child.number)).toBeLessThan(order.indexOf(plain[0]!.number));
  }, 60_000);

  test('classify: review-only move skips only review-independent verdicts written with holdFpNoReview', () => {
    const p = pr(82_000);
    const prev = (cls: DecideCacheEntry['cls'], noReview?: string): DecideCacheEntry => ({
      pr: p.number, head: p.head, base: 'main', draft: false, state: 'OPEN', metaHash: 'm', receiptFp: 'r', holdFp: '|hold:0|rh:A',
      ...(noReview !== undefined ? { holdFpNoReview: noReview } : {}), mainSha: 's', action: 'refuse', ...(cls ? { cls } : {}), why: 'x',
      decidedLand: false, receipt: null, baselineDiff: null, refusalCtx: '', decidedAt: '2026-12-12T10:00:00.000Z',
    });
    const at = (e: DecideCacheEntry, noReview: string, ri = new Set(['no-receipt', 'pregate-red'])) => classifyPrDirtyReason({
      pr: p, prev: e, metaHash: 'm', receiptFp: 'r', holdFp: '|hold:0|rh:B', holdFpNoReview: noReview, mainSha: 's', mainChangedFiles: new Set(), reviewIndependent: ri,
    });
    expect(at(prev('pregate-red', '|hold:0'), '|hold:0')).toBeNull();
    expect(at(prev('pregate-red', '|hold:0'), '|hold:1')).toBe('hold-changed');           // own / JUD hold moved too
    expect(at(prev('pregate-red'), '|hold:0')).toBe('hold-changed');                       // entry from before the rule
    expect(at(prev('baseline-failing-focused', '|hold:0'), '|hold:0')).toBe('hold-changed'); // a class a review can change
    expect(at(prev('pregate-red', '|hold:0'), '|hold:0', new Set())).toBe('hold-changed');   // policy key removed = old rule
  });

  test('rank: could-land 0 · parked 1 · other re-measure 2 · cache hit 3', () => {
    const p = pr(83_000);
    const e = (action: DecideCacheEntry['action'], receiptFp: string, head = p.head): DecideCacheEntry => ({
      pr: p.number, head, base: 'main', draft: false, state: 'OPEN', metaHash: 'm', receiptFp, holdFp: '', mainSha: 's', action, why: 'x',
      decidedLand: action === 'land', receipt: null, baselineDiff: null, refusalCtx: '', decidedAt: '',
    });
    const g = green(p.number, p.head);
    expect(decideBudgetRank({ pr: p, prev: e('land', 'r'), receiptFp: 'r', parked: false, docsOnly: false })).toBe(0);
    expect(decideBudgetRank({ pr: p, prev: e('wait', 'none'), receiptFp: g, parked: true, docsOnly: false })).toBe(0);
    expect(decideBudgetRank({ pr: p, prev: e('refuse', g), receiptFp: g, parked: false, docsOnly: false })).toBe(3); // refused on this very receipt
    expect(decideBudgetRank({ pr: p, prev: undefined, receiptFp: 'none', parked: false, docsOnly: true })).toBe(0);
    expect(decideBudgetRank({ pr: { ...p, draft: true }, prev: undefined, receiptFp: 'none', parked: false, docsOnly: true })).toBe(2);
    expect(decideBudgetRank({ pr: p, prev: e('wait', 'none'), receiptFp: 'none', parked: true, docsOnly: false })).toBe(1);
    expect(decideBudgetRank({ pr: p, prev: e('wait', 'old'), receiptFp: 'none', parked: false, docsOnly: false })).toBe(2);
    expect(decideBudgetRank({ pr: p, prev: e('wait', 'none'), receiptFp: 'none', parked: false, docsOnly: false })).toBe(3);
    // same head ⊕ receipt but meta or main-dependence moved = a real re-measure, ahead of the cache hits
    expect(decideBudgetRank({ pr: p, prev: e('wait', 'none'), receiptFp: 'none', parked: false, docsOnly: false, unchanged: false })).toBe(2);
    // the held mark of a review-hold fingerprint
    expect(reviewHeldPart('rh:["held",true,[["a","pass"]],[]]')).toBe('rhheld:"held"');
    expect(reviewHeldPart('rh:[null,true,[["a","pass"]],[]]')).toBe('rhheld:null');
    expect(reviewHeldPart('rh:error')).toBe('rh:error');
    expect(reviewHeldPart('')).toBe('');
  });

  test('policy: train-manager agent.yaml carries waits-on-base main-independent and the review-independent classes', () => {
    const prevLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.RESOURCE_FACTS_LEDGER = join(root(), 'none.jsonl');
    try {
      const d = liveLandDeskDeps(root(), join(import.meta.dir, '..', '..'));
      expect(d.decideMainIndependent).toContain('waits-on-base');
      expect(d.decideReviewIndependent).toEqual(['no-receipt', 'pregate-red', 'waits-on-base']);
      expect(d.decideBudgetSec).toBe(180);
    } finally {
      if (prevLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prevLedger;
    }
  });
});
