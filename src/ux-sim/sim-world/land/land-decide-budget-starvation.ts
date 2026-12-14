// LAND-DECIDE-BUDGET-STARVATION: replay the real land tick with a deterministic slow receipt desk.
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { classifyPrDirtyReason, decideBudgetRank, type DecideCacheEntry, type IncrementalDecideDeps } from '../../../land-graph/incremental-decide.js';
import type { SimWorldScenario } from '../types.js';

const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;
const pr = (n: number): PrInfo => ({ number: n, head: sha('a', n), base: 'main', draft: false, state: 'OPEN',
  title: `feat: #${n}`, author: 'HAND-AGY-3', files: [`src/mod-${n}/index.ts`], headRef: `hand/pr-${n}` });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-DECIDE-BUDGET-STARVATION', title: 'Landable cars precede the parked tail',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'starvation');
    let clock = 0; let main = sha('m', 1); let review = 'rh:[null,true,[],[]]';
    const measured: number[] = [];
    const prs = Array.from({ length: 100 }, (_, i) => pr(80000 + i));
    prs[99] = { ...prs[99]!, files: ['docs/manual/MANUAL-x.md'] };
    const fp = new Map<number, string>();
    const incremental: IncrementalDecideDeps = { mainSha: () => main, mainChangedFiles: () => new Set(prs.flatMap(p => p.files)),
      receiptFingerprint: (n, h) => fp.get(n) ?? `verified-receipts|none:${n}:${h.slice(0, 12)}` };
    const deps = (): LandDeps => ({ stateRoot, now: () => new Date('2026-12-12T10:00:00Z'), mode: 'shadow', slots: 2,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (n, h) => { measured.push(n); clock += 10000; return fp.get(n)?.includes(`g:${n}-${h.slice(0, 12)}`)
        ? { dir: `/r/${n}`, head: h, host: 'sim', focused: ['focused.test.ts'], rawDir: '/sim', focusedExit: 0 } : null; }, olderReceiptHead: () => null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      reviewHoldFp: () => review, incremental, clock: () => clock, decideBudgetSec: 180,
      decideMainIndependent: ['no-receipt', 'pregate-red', 'review-must-fix', 'waits-on-base'],
      decideReviewIndependent: ['no-receipt', 'pregate-red', 'waits-on-base'] });
    await tickLand(deps());
    assert.equal(measured.length, 18);
    const first = [...measured];
    const greens = first.filter(n => n !== 80099).slice(0, 10);
    for (const n of greens) fp.set(n, `verified-receipts|g:${n}-${sha('a', n).slice(0, 12)}-x`);
    measured.length = 0; clock = 0;
    const second = await tickLand(deps());
    const candidates = [...greens, ...(first.includes(80099) ? [] : [80099])].sort((a, b) => a - b);
    assert.deepEqual([...measured.slice(0, candidates.length)].sort((a, b) => a - b), candidates);
    const greenDecisions = greens.map(n => second.decisions.find(d => d.pr === n));
    assert.equal(greenDecisions.filter(d => d?.action === 'land').length, 2);
    for (const decision of greenDecisions) {
      assert.ok(decision?.action === 'land' || (decision?.action === 'wait' && decision.why === 'slots 2 full'),
        `green #${decision?.pr} must land or wait only for the two occupied slots`);
    }
    const firstPark = second.decisions.findIndex(d => !candidates.includes(d.pr));
    assert.ok(firstPark >= candidates.length);
    assert.ok(second.decisions.slice(0, firstPark).every(d => candidates.includes(d.pr)));
    assert.equal(second.decisions.filter(d => candidates.includes(d.pr) && /^decide budget /.test(d.why ?? '')).length, 0);
    const tail = measured.slice(candidates.length);
    assert.ok(tail.length > 0 && tail.every(n => !first.includes(n)));
    measured.length = 0; clock = 0;
    await tickLand(deps());
    assert.equal(measured.length, 18);
    assert.ok(measured.every(n => !tail.includes(n) && !first.includes(n)));

    // Independent cache fixtures exercise prior-land priority and each policy independence class.
    const p = pr(90000);
    const entry = (cls: string): DecideCacheEntry => ({ pr: p.number, head: p.head, base: 'main', draft: false, state: 'OPEN',
      metaHash: 'm', receiptFp: 'r', holdFp: 'old', holdFpNoReview: 'own', mainSha: 's', action: 'refuse', cls,
      why: 'x', decidedLand: false, receipt: null, baselineDiff: null, refusalCtx: '', decidedAt: '' }) as DecideCacheEntry;
    assert.equal(decideBudgetRank({ pr: p, prev: { ...entry('no-receipt'), action: 'land' }, receiptFp: 'r', parked: true, docsOnly: false }), 0);
    for (const cls of ['no-receipt', 'pregate-red', 'waits-on-base']) {
      assert.equal(classifyPrDirtyReason({ pr: p, prev: entry(cls), metaHash: 'm', receiptFp: 'r', holdFp: 'new', holdFpNoReview: 'own',
        mainSha: 's', mainChangedFiles: new Set(), reviewIndependent: new Set(['no-receipt', 'pregate-red', 'waits-on-base']) }), null);
    }
    assert.equal(classifyPrDirtyReason({ pr: p, prev: entry('waits-on-base'), metaHash: 'm', receiptFp: 'r', holdFp: 'old',
      mainSha: 'new', mainChangedFiles: new Set(p.files), mainIndependent: new Set(['waits-on-base']) }), null);

    // A separate warm queue avoids budget parks masking changes to a car's own inputs.
    const ownRoot = join(ctx.universeRoot, 'own');
    const own = pr(91000); const ownPrs = [own];
    const ownDeps = (): LandDeps => ({ ...deps(), stateRoot: ownRoot, listPrs: async () => ownPrs, prNow: async () => ownPrs[0]! });
    clock = 0; await tickLand(ownDeps());
    main = sha('m', 2); review = 'rh:[null,true,[["x","pass"]],[]]';
    const unchanged = await tickLand(ownDeps());
    assert.deepEqual(unchanged.incremental?.reasons, {});
    mkdirSync(join(ownRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(ownRoot, 'land-graph', 'holds.json'), JSON.stringify({ '91000': { reason: 'OP hold', by: 'OP' } }));
    const held = await tickLand(ownDeps());
    assert.deepEqual(held.incremental?.reasons, { 'hold-changed': 1 });
    ownPrs[0] = { ...own, head: sha('b', 91000) };
    const head = await tickLand(ownDeps());
    assert.deepEqual(head.incremental?.reasons, { 'head-changed': 1 });
    fp.set(91000, 'changed receipt');
    const receipt = await tickLand(ownDeps());
    assert.deepEqual(receipt.incremental?.reasons, { 'receipt-changed': 1 });
    ctx.recorder.event('land.decide.starvation', { first: first.length, landable: candidates.length, parkedLandable: 0, tail: tail.length });
    return { ok: true };
  },
}];
