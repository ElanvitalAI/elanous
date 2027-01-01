// JUDGE-COLLECT-CHANGED-ONLY (0.4.25 · «Judge tick: check only pull requests that changed» · measured 12-23: 182–328 s for
// 0 fresh reads — that hold was the fresh-read side-process story recorded in facts-reader.ts; this scene pins the COLLECT
// contract itself): one budgeted collect pass per tick must list the receipt lane ONCE, re-read no unchanged PR fresh, and
// additions · same-size replacements · removals between ticks must be observed by the next tick's first (only) listing.
// The scene drives the REAL collect pass (judge-butler collector tiering) over the REAL receipt-lane index (kit/receipt
// freshPregateReceiptIndex — one listing while its stamp is unchanged, a re-list as soon as the stamp moves) through the same
// CollectorDeps seam the butler wires. Each pass gets a fresh index, the way the butler builds its facts sources per tick; the
// stamp SOURCE (lane-dir mtime) is the reboard scene's contract (train/reboard-receipt-miss) — this fixture moves a
// deterministic stamp. The cache cadence knob (inactiveRefreshTicks — it judges nothing, per sign-cache's own contract)
// mirrors the deployed pr_facts_cache policy; no signing rule changes. Mutations inside the scene pin the two ways a store
// breaks the contract: a stamp that never moves answers a REMOVED receipt from its first (stale) listing forever, and a stamp
// that never validates makes every lookup re-list, so the listing cost scales with the PR count.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { freshPregateReceiptIndex, pregateLaneDir, type PregateLane } from '../../../kit/receipt/index.js';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import type { SimWorldScenario } from '../types.js';
import { measureRealFiles } from './judge-collect-real-files.js';

const H = (n: number): string => String(n).padStart(40, 'a');
const NOW = 1_000_000;
const KEEP = [7010, 7011, 7012]; // merged PRs unchanged across both ticks
const ADDED = 7001, REPLACED = 7002, REMOVED = 7003;
type LaneRow = { head: string; tag: string };
type Lane = Map<number, LaneRow>;
const dirOf = (r: string, pr: number, v: LaneRow) => join(r, `${pr}-${v.head.slice(0, 12)}-${v.tag}`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-COLLECT-CHANGED-ONLY',
  title: 'A budgeted tick lists the receipt lane once and reads no unchanged PR fresh; add/replace/remove between ticks is observed by the next tick; a pass over 106 PRs lists the lane as often as a pass over 7',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'collect-changed');
    const cacheDir = join(root, 'cache');
    const cacheFile = join(cacheDir, 'sign-cache.json');
    const laneRoot = pregateLaneDir('PREGATE-GREEN', root);
    mkdirSync(laneRoot, { recursive: true });
    mkdirSync(cacheDir, { recursive: true });
    let clock = NOW;
    const heads = new Map<number, string>(); // land-ledger truth — merged heads never change; the receipt lane is the mutable evidence
    for (const pr of [...KEEP, ADDED, REPLACED, REMOVED]) heads.set(pr, H(pr));
    let lane: Lane = new Map(KEEP.map(pr => [pr, { head: H(pr), tag: 'sim' }]));
    let laneGen = 0; // the lane's change stamp (the real stamp is the lane dir mtime — the reboard scene's contract)
    const lists = [0, 0, 0]; // per-tick listing counters (the counted cost)
    const makeIndex = (slot: number, stamp: () => number | null, snapshot?: Lane) =>
      freshPregateReceiptIndex(() => root, {
        root: () => laneRoot,
        stamp,
        list: (_state: string, _l: PregateLane, r = laneRoot) => {
          lists[slot]!++;
          const out = new Map<number, string[]>();
          for (const [pr, v] of [...(snapshot ?? lane)].sort((a, b) => a[0] - b[0])) out.set(pr, [dirOf(r, pr, v)]);
          return out;
        },
      });
    // The butler's receipt read follows the dir the index hands it — staleness is purely index-driven.
    const receiptThrough = (index: ReturnType<typeof freshPregateReceiptIndex>) => (pr: number, head: string) => {
      clock += 50_000;
      const dir = index(pr)[0];
      return dir ? { head, dir, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 } : null;
    };
    const deps = (merged: readonly number[], receipt: CollectorDeps['receipt']): CollectorDeps => ({
      merged: new Map(merged.map(pr => [pr, 'm'.repeat(40)])),
      landedHead: pr => heads.get(pr) ?? null,
      cacheDir,
      prMeta: pr => ({ head: heads.get(pr) ?? null, files: ['src/x.ts'], title: `T${pr}`, body: null, headRef: null }),
      receipt,
      security: () => [],
      budget: { budgetMs: 1_000_000_000, hardBudgetMs: 1_000_000_000, carryMaxMs: 3 * 3_600_000, clock: () => clock },
    });
    const cacheOpts = { file: cacheFile, epoch: () => 'sim-epoch', inactiveRefreshTicks: 10 }; // rows persist across the tick processes
    const land = (pr: number) => ({ pr, landed: true }); // the scene's land ledger: one stable row per PR
    type PassRow = { prs: number; fresh: number; carried: number; deferred: number; cached: number };
    const passRows: PassRow[] = [];
    const onPass = (r: PassRow) => { passRows.push({ ...r }); };

    // Tick 1 — the first pass over the unchanged lane: 3 PRs, one listing, all three read fresh into the persisted cache.
    const sc1 = signingCache(root, land, () => {}, cacheOpts);
    sc1.beginPass();
    const idx1 = makeIndex(0, () => laneGen);
    const d1 = deps(KEEP, receiptThrough(idx1));
    collectPrFacts(KEEP, { ...d1, signingCache: sc1, budget: { ...d1.budget!, onPass } });
    if (!passRows[0]) throw new Error('onPass was not called for pass 1');
    const p1 = { ...passRows[0], lists: lists[0]! };

    // Between the ticks the lane changes: a receipt dir is added, one is replaced in place at the same size (tag length
    // equal, content different), one is removed. Merged heads (the land ledger) do not move — only the evidence does.
    lane = new Map([...KEEP, ADDED, REPLACED].map(pr => [pr, { head: H(pr), tag: pr === REPLACED ? 'tan' : 'sim' }]));
    laneGen = 1;
    const view2 = [...heads.keys()].sort((a, b) => a - b); // 7 merged PRs — REMOVED among them, its receipt dir gone

    // Tick 2 — the next tick process: a fresh cache reader over the persisted rows + a fresh lane index. The 3 unchanged PRs
    // are served (tier reuse · generations unchanged), the add/replace/remove read fresh through the tick's ONE listing.
    const sc2 = signingCache(root, land, () => {}, cacheOpts);
    sc2.beginPass();
    const idx2 = makeIndex(1, () => laneGen);
    const d2 = deps(view2, receiptThrough(idx2));
    const f2 = collectPrFacts(view2, { ...d2, signingCache: sc2, budget: { ...d2.budget!, onPass } });
    if (!passRows[1]) throw new Error('onPass was not called for pass 2');
    const p2 = { ...passRows[1], lists: lists[1]! };

    // U1 — a tick asked about 106 PRs (100 with receipts on file, added between the ticks) lists the lane exactly as often: once.
    const many = Array.from({ length: 100 }, (_, i) => 7100 + i);
    for (const pr of many) { heads.set(pr, H(pr)); lane.set(pr, { head: H(pr), tag: 'sim' }); }
    const view3 = [...view2, ...many];
    const sc3 = signingCache(root, land, () => {}, cacheOpts);
    sc3.beginPass();
    const idx3 = makeIndex(2, () => laneGen);
    const d3 = deps(view3, receiptThrough(idx3));
    collectPrFacts(view3, { ...d3, signingCache: sc3, budget: { ...d3.budget!, onPass } });
    const p3 = { prs: view3.length, lists: lists[2]! };

    // C1 (same-process reuse): a subsequent pass over the 105 unchanged PRs with receipts in the same cache must not recheck receipts.
    const reuseView = view3.filter(pr => pr !== REMOVED);
    let reuseReceiptReads = 0;
    const listsBefore3b = lists[2]!;
    const idx3b = makeIndex(2, () => laneGen);
    const d3b = deps(reuseView, (pr, head) => { reuseReceiptReads++; return receiptThrough(idx3b)(pr, head); });
    collectPrFacts(reuseView, { ...d3b, signingCache: sc3, budget: { ...d3b.budget!, onPass } });
    if (!passRows[3]) throw new Error('onPass was not called for pass 3b');
    const p3b = { ...passRows[3], lists: lists[2]! - listsBefore3b, receiptReads: reuseReceiptReads };

    // E1 mutations — the same pass over stores that break the contract:
    // ① a stamp that never moves answers a REMOVED receipt from its first (stale) listing forever;
    let blindViolation = '';
    {
      const snapshot: Lane = new Map([...lane, [REMOVED, { head: H(REMOVED), tag: 'sim' }]]); // what the stale listing saw
      let blindLists = 0;
      const blind = freshPregateReceiptIndex(() => root, {
        root: () => laneRoot,
        stamp: () => 1, // frozen — never re-lists after its first read
        list: (_state: string, _l: PregateLane, r = laneRoot) => {
          blindLists++;
          const out = new Map<number, string[]>();
          for (const [pr, v] of [...snapshot].sort((a, b) => a[0] - b[0])) out.set(pr, [dirOf(r, pr, v)]);
          return out;
        },
      });
      const bd = deps(view2, receiptThrough(blind));
      const fb = collectPrFacts(view2, { ...bd, signingCache: signingCache(root, land, () => {}, { inactiveRefreshTicks: 3 }) });
      if (fb.get(REMOVED)?.receipt && blindLists >= 1) blindViolation = `the removed receipt for ${REMOVED} was answered by ${blindLists} stale listing(s)`;
    }
    // ② a stamp that never validates makes every lookup re-list — the listing cost scales with the PR count.
    let scaleViolation = '';
    {
      let scaledLists = 0;
      const scaled = freshPregateReceiptIndex(() => root, {
        root: () => laneRoot,
        stamp: () => null, // never validates — the memo can never hold
        list: (_state: string, _l: PregateLane, r = laneRoot) => {
          scaledLists++;
          const out = new Map<number, string[]>();
          for (const [pr, v] of [...lane].sort((a, b) => a[0] - b[0])) out.set(pr, [dirOf(r, pr, v)]);
          return out;
        },
      });
      for (const pr of view3) scaled(pr);
      if (scaledLists !== 1) scaleViolation = `listing scaled with lookups: ${scaledLists} listings for ${view3.length} PRs`;
    }

    ctx.recorder.event('collect-changed:pass', { pass: 1, prs: p1.prs, fresh: p1.fresh, cached: p1.cached, lists: p1.lists });
    ctx.recorder.event('collect-changed:pass', { pass: 2, prs: p2.prs, fresh: p2.fresh, cached: p2.cached, lists: p2.lists });
    ctx.recorder.event('collect-changed:pass', { pass: 3, prs: p3.prs, lists: p3.lists });
    ctx.recorder.event('collect-changed:mutations', { blind: blindViolation || 'flagged', scale: scaleViolation || 'flagged' });

    const problems = [
      ...measureRealFiles(join(root, 'real-files')),
      p1.fresh !== 3 || p1.cached !== 0 ? `pass 1 read ${p1.fresh} fresh / ${p1.cached} cached (want 3 fresh over an empty cache)` : '',
      p1.lists !== 1 ? `pass 1 listed the lane ${p1.lists} times (want 1)` : '',
      p2.fresh !== 3 || p2.cached !== 3 ? `pass 2 read ${p2.fresh} fresh / ${p2.cached} cached (want the add·replace·remove read fresh, the 3 unchanged served)` : '',
      p2.lists !== 1 ? `pass 2 listed the lane ${p2.lists} times (want 1)` : '',
      !f2.get(ADDED)?.receipt ? `the added receipt for ${ADDED} was missed` : '',
      !f2.get(REPLACED)?.receipt || f2.get(REPLACED)!.receipt!.dir.endsWith('-sim') || f2.get(REPLACED)!.carried ? `the same-size replacement of ${REPLACED} was missed or served stale` : '',
      f2.get(REMOVED)?.receipt ? `the removed receipt for ${REMOVED} is still answered` : '',
      p3.lists !== 1 ? `a pass over ${p3.prs} PRs listed the lane ${p3.lists} times (want 1 — the same as the 7-PR tick)` : '',
      p3b.cached !== reuseView.length || p3b.fresh !== 0 || p3b.receiptReads !== 0 ? `unchanged reuse pass rechecked ${p3b.receiptReads} receipt(s) (${p3b.fresh} fresh / ${p3b.cached} cached, want 0 receipt reads / 0 fresh / ${reuseView.length} cached)` : '',
      !blindViolation ? 'the blind-stamp mutation was not detected (the frozen index never demonstrated the stale answer)' : '',
      !scaleViolation ? 'the per-lookup-lister mutation was not detected (the listing cost never scaled)' : '',
    ].filter(Boolean);
    if (problems.length) {
      const numbered = problems.filter(p => /^[CEU]\d+\.\d+\b/u.test(p));
      const other = problems.filter(p => !/^[CEU]\d+\.\d+\b/u.test(p));
      const failure = [...numbered, ...other].join('\u2028');
      return { ok: false, diff: failure, reason: failure };
    }
    return { ok: true };
  },
}];
