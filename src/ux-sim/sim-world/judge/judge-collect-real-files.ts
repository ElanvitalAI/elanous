import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { readFocused } from '../../../land-graph/receipt-evidence.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { findSameHeadPregateReceipt, freshPregateReceiptIndex, indexPregateReceiptDirs, pregateLaneDir } from '../../../kit/receipt/index.js';

// Count the real index builder, not a substitute listing or a fabricated stamp.
export function measureRealFiles(root: string): string[] {
  const lane = pregateLaneDir('PREGATE-GREEN', root);
  mkdirSync(lane, { recursive: true });
  for (let i = 0; i < 20_000; i++) writeFileSync(join(lane, `noise-${i}`), 'x');
  const problems: string[] = [];
  const head = 'a'.repeat(40);
  let lists = 0;
  const index = () => freshPregateReceiptIndex(() => root, {
    list: (state, kind, dir) => { lists++; return indexPregateReceiptDirs(state, kind, dir); },
  });
  const collect = (count: number, cacheDir: string, cached: boolean) => {
    const prs = Array.from({ length: count }, (_, i) => i + 1);
    const idx = index();
    let reads = 0;
    let pass: { fresh: number; cached: number } | undefined;
    const sc = signingCache(root, pr => ({ pr, landed: true }), () => {}, { file: join(cacheDir, 'sign.json'), epoch: () => 'scene', inactiveRefreshTicks: 10 });
    const deps: CollectorDeps = {
      merged: new Map(prs.map(pr => [pr, head])), landedHead: () => head, cacheDir,
      prMeta: () => ({ head, files: ['src/x.ts'], title: 'fixture', body: null, headRef: null }),
      receipt: (pr, h) => {
        reads++;
        const r = findSameHeadPregateReceipt(root, pr, h, { dirs: idx });
        if (!r) return null;
        const f = readFocused(r);
        const focused = f === 'unreadable' ? (typeof r.focusedExit === 'number' ? { exit: r.focusedExit } : null) : 'swept' in f ? { exit: f.exit } : { pass: f.pass, fail: f.fail };
        return { head: r.head, dir: r.dir, focusedFiles: r.focused.length, focusedList: r.focused, focused, focusedExit: r.focusedExit ?? null,
          ...(r.grade ? { grade: r.grade } : {}), ...(r.focusedBaseline ? { focusedBaseline: r.focusedBaseline } : {}), ...(r.baselineUnread ? { baselineUnread: r.baselineUnread } : {}), ...(r.reusedFrom ? { reusedFrom: r.reusedFrom } : {}) };
      },
      security: () => [], signingCache: sc,
      budget: { budgetMs: 1_000_000_000, hardBudgetMs: 1_000_000_000, carryMaxMs: 10_000_000, onPass: row => { pass = row; } },
    };
    const before = lists;
    const facts = collectPrFacts(prs, deps);
    return { lists: lists - before, reads, size: facts.size, pass, cached };
  };
  const c1a = collect(100, join(root, 'c1'), false);
  // Add one fresh PR so this collection must consult the lane while the other 100 are unchanged.
  const c1b = collect(101, join(root, 'c1'), true);
  const small = collect(100, join(root, 'small'), false);
  const large = collect(1500, join(root, 'large'), false);
  if (small.size !== 100 || large.size !== 1500 || small.lists !== 1 || large.lists !== small.lists)
    problems.push(`U1 expected 100 and 1500 PRs over 20000 files to list once each; observed ${small.lists} and ${large.lists} listings for ${small.size} and ${large.size} PRs.`);
  if (c1a.lists !== 1 || c1a.size !== 100 || c1b.lists !== 1 || c1b.pass?.fresh !== 1 || c1b.pass?.cached !== 100 || c1b.size !== 101)
    problems.push(`C1 expected one listing per collection and 1 fresh / 100 cached on the second; observed ${c1a.lists} and ${c1b.lists} listings and ${c1b.pass?.fresh ?? 'missing'} fresh / ${c1b.pass?.cached ?? 'missing'} cached.`);

  // Keep the same product index across changes: this tests the default filesystem mtime stamp.
  const edge = index();
  const old = join(lane, '2001-aaaaaaaaaaaa-old');
  const replacement = join(lane, '2001-aaaaaaaaaaaa-new');
  const added = join(lane, '2002-aaaaaaaaaaaa-add');
  writeFileSync(old, 'same');
  const removedOriginal = join(lane, '2004-aaaaaaaaaaaa-del');
  writeFileSync(removedOriginal, 'gone');
  const first = edge(2001);
  writeFileSync(added, 'add');
  const afterAdd = edge(2002);
  const incoming = join(root, 'incoming');
  writeFileSync(incoming, 'diff'); // four bytes, like the original, but different contents
  rmSync(old);
  renameSync(incoming, replacement);
  const afterReplace = edge(2001);
  rmSync(added, { recursive: true });
  const afterRemove = edge(2002);
  rmSync(removedOriginal);
  const afterOriginalRemove = edge(2004);
  if (first.length !== 1 || first[0] !== old)
    problems.push(`E1 expected initial file ${old}; observed ${JSON.stringify(first)}.`);
  if (afterAdd.length !== 1 || afterAdd[0] !== added)
    problems.push(`E1 expected added file ${added}; observed ${JSON.stringify(afterAdd)}.`);
  if (afterReplace.length !== 1 || afterReplace[0] !== replacement)
    problems.push(`E1 expected same-size replacement ${replacement}; observed ${JSON.stringify(afterReplace)}.`);
  if (afterRemove.length !== 0)
    problems.push(`E1 expected no removed file for PR 2002; observed ${JSON.stringify(afterRemove)}.`);
  // These cases drive the collector over a real, persistent index and real receipts.
  // Each tick asks for all three PRs, so a stale index cannot hide behind a different input.
  const edgeRoot = join(root, 'edge-collector');
  const edgeLane = pregateLaneDir('PREGATE-GREEN', edgeRoot);
  mkdirSync(edgeLane, { recursive: true });
  const persistent = freshPregateReceiptIndex(() => edgeRoot);
  const pathFor = (pr: number, tag: string) => join(edgeLane, `${pr}-${head.slice(0, 12)}-${tag}`);
  const put = (pr: number, tag: string) => {
    const dir = pathFor(pr, tag);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head, focused: [], steps: [] }));
    return dir;
  };
  const beforeReplacement = put(3001, 'old');
  const beforeRemoval = put(3002, 'old');
  const prs = [3001, 3002, 3003];
  const tick = () => collectPrFacts(prs, {
    merged: new Map(prs.map(pr => [pr, head])), landedHead: () => head,
    prMeta: () => ({ head, files: ['src/x.ts'], body: null }), security: () => [],
    receipt: (pr, h) => {
      const r = findSameHeadPregateReceipt(edgeRoot, pr, h, { dirs: persistent });
      return r ? { head: r.head, dir: r.dir, focusedFiles: r.focused.length, focusedList: r.focused, focused: null, focusedExit: r.focusedExit ?? null } : null;
    },
  });
  const initial = tick();
  const addedDir = put(3003, 'add');
  const addedTick = tick();
  // Equal-length names and identical receipt bytes; rename is the replacement event.
  const replacementDir = pathFor(3001, 'new');
  renameSync(beforeReplacement, replacementDir);
  const replacementTick = tick();
  rmSync(beforeRemoval, { recursive: true });
  const removedTick = tick();
  const cases = [
    { part: 'C1.1', event: 'large folder in one collection', expect: '1', observed: String(c1a.lists) },
    { part: 'C1.2', event: '100 unchanged PRs on the next collection', expect: '1 fresh and 100 cached', observed: `${c1b.pass?.fresh ?? 'missing'} fresh and ${c1b.pass?.cached ?? 'missing'} cached` },
    { part: 'E1.1', event: 'added file between ticks', expect: `index ${JSON.stringify([added])} and collector ${addedDir}`, observed: `index ${JSON.stringify(afterAdd)} and collector ${addedTick.get(3003)?.receipt?.dir ?? 'missing'}` },
    { part: 'E1.2', event: 'same-size replacement between ticks', expect: `index ${JSON.stringify([replacement])} and collector ${replacementDir}`, observed: `index ${JSON.stringify(afterReplace)} and collector ${replacementTick.get(3001)?.receipt?.dir ?? 'missing'}` },
    { part: 'E1.3', event: 'removed receipt between ticks', expect: 'index [] and collector none', observed: `index ${JSON.stringify(afterOriginalRemove)} and collector ${removedTick.get(3002)?.receipt?.dir ?? 'none'}` },
    { part: 'U1.1', event: '100 versus 1500 PRs with 20000 files', expect: `100 PRs: ${small.lists}, 1500 PRs: ${small.lists}`, observed: `${small.size} PRs: ${small.lists}, ${large.size} PRs: ${large.lists}` },
  ];
  if (initial.get(3001)?.receipt?.dir !== beforeReplacement || initial.get(3002)?.receipt?.dir !== beforeRemoval)
    problems.push(`initial real receipt collection missing: expected ${beforeReplacement} and ${beforeRemoval}, observed ${initial.get(3001)?.receipt?.dir} and ${initial.get(3002)?.receipt?.dir}`);
  for (const row of cases) if (row.observed !== row.expect)
    problems.push(`${row.part} ${row.event}: expected ${row.expect}, observed ${row.observed}`);
  return problems;
}
