import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { LIST_FIELDS } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { projectReviewLedger } from '../../../kit/stage-ledger/review.js';
import { finisherDesk, finisherCandidates } from '../../../land-graph/finisher-desk.js';
import { tickLand } from '../../../land-graph/land-graph.js';
import { runSmartMergeGraph } from '../../../land-graph/smart-merge/body.js';
import { executeHeadMove, headMoveKpi, queueHeadMoves } from '../../../land-graph/smart-merge/head-move.js';
import { loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { settleMerge } from '../../../land-graph/smart-merge/settle.js';
import { boundaries, cloneLand, envOf, makeWorld } from '../land/smart-merge-graph.js';
import type { SimWorldScenarioContext } from '../types.js';
import { TrainWorld } from './train-desk.js';

for (const scene of ['disjoint', 'overlap', 'clash']) test(`head move · ${scene} · offload replaces the old shared land-finisher room rule`, async () => {
  const world = new TrainWorld(() => ({ end: 'merge', mins: 1 }));
  try {
    const root = world.stateRoot;
    const w = makeWorld({ universeRoot: root } as SimWorldScenarioContext, scene);
    const branch = 'pr/moving';
    w.write('shared.ts', 'export const slot = 0;\n'); w.commit('base'); w.push('main');
    w.branch(branch, 'main');
    w.write('shared.ts', 'export const own = 1;\n');
    const head = w.commit('feature'); w.push(branch);
    w.branch('main', 'main');
    const path = scene === 'disjoint' ? 'other.md' : 'shared.ts';
    w.write(path, 'export const upstream = 2;\n');
    const main = w.commit('advance'); w.push('main'); cloneLand(w);
    // Merge state is an optional batched hint, never part of the required list (LAND-TICK-COMPLETES).
    expect(LIST_FIELDS).not.toMatch(/merge/);
    const raw = { number: 1, headRefName: branch, headRefOid: head, isDraft: false, state: 'OPEN', baseRefName: 'main',
      title: 'Sim', files: [{ path: 'shared.ts' }], ...(scene === 'disjoint' ? { mergeStateStatus: 'BEHIND' } : { mergeable: 'CONFLICTING' }) };
    const { prs } = readLandTickSnapshot(root, {}, { root: null, slug: null }, { readPrs: () => [raw] });
    const p = prs[0]!;
    world.addPr(1, p);
    world.addPr(2, { ...p, number: 2, draft: true });
    const desk = finisherDesk(world.store, loadJobKinds(), () => world.now, root, w.land);
    const d = { ...world.deps(), finisherDesk: desk, incremental: { mainSha: () => main, mainChangedFiles: () => new Set<string>(), receiptFingerprint: () => '' }, finisher: { alive: () => true,
      launchPregate: () => { throw Error('Unexpected full pregate'); }, refresh: () => { throw Error('Legacy refresh'); } } };
    await tickLand(d);
    expect(desk.headMoves!()).toEqual([1]);
    const job = world.store.list().find(j => j.params.observed)!;
    expect(finisherCandidates(job)[0]?.pr.head).toBe(head);
    await tickLand(d);
    expect(desk.headMoves!()).toEqual([1]);
    const policy = loadSmartMergeGraphPolicy();
    const { b } = boundaries(w, { 1: branch }, scene === 'clash' ? { brain: () => null } : {});
    const cards: string[] = [], checked: string[] = [];
    b.card = c => { cards.push(c.owner); };
    b.checks = async o => { expect(o.main).toBe(head); checked.push(...o.files); return { verdict: 'green', detail: 'sim' }; };
    const env = { ...envOf(w), expectedHead: head, deltaChecks: true, reworkOwner: 'sim-owner' };
    const io = liveReviewIo(root)!;
    await executeHeadMove(root, p, Number(job.params.observed), () => world.now, async () => {
      world.now += 60_000;
      return runSmartMergeGraph(1, env, b, policy, { root: join(root, 'graph') });
    }, after => settleMerge(root, w.land, p, after, true, { verdict: 'pass', securityFindings: [] }, io));
    const after = w.remoteHead(branch);
    const reviews = projectReviewLedger(io.store.read().rows).list;
    queueHeadMoves(root, [{ ...p, head: after, headMove: undefined, mergeableNow: true }], world.now, new Set(), () => false, () => { throw Error("Already clean"); });
    const kpi = headMoveKpi(root, world.now, 1)!;
    expect(kpi.attemptsPerHour).toBe(1);
    if (scene === 'clash') {
      expect(after).toBe(head);
      expect(cards).toEqual(['sim-owner']);
      expect(kpi.clashesPerHour).toBe(1);
      queueHeadMoves(root, prs, world.now + policy.headMoveCooldownMin * 60_000, new Set(), () => false, () => { throw Error('Clash loop'); });
      return;
    }
    expect(w.git(['show', '-s', '--format=%P', after], w.land)).toBe(head + ' ' + main);
    expect(checked).toEqual([path]);
    expect(kpi.successPerHour).toBe(1);
    expect(kpi.medianMinutes).toBe(1);
    expect(kpi.carryRate).toBe(scene === 'disjoint' ? 1 : 0);
    expect(reviews.map(e => [e.head, e.since])).toEqual(scene === 'disjoint' ? [] : [[after, head]]);
  } finally { rmSync(world.dir, { recursive: true, force: true }); }
}, 120_000);

import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { HEAD_A, HEAD_NORMAL, harness, isolateReviewState, OPTS } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { requestReview } from '../../../kit/stage-ledger/review.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

const state = isolateReviewState();
test('the review worker reads only the pinned merge delta', async () => {
  // Keep the review goal lookup (board pointer · checklist ledger) inside the test universe.
  setElanousConfigDir(state.root);
  try {
  const pr = 5502;
  const dir = join(state.root, 'review-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `baseline-${pr}-${HEAD_A.slice(0, 12)}.json`), JSON.stringify({
    pr: String(pr), headCommit: HEAD_A, reviewed: true, verdict: 'pass', mustFix: [], reviewInputChars: 3000, reviewDurationMs: 3000,
  }));
  const io = liveReviewIo(state.root)!;
  expect(requestReview(io, { actor: 'LAND-GRAPH', via: 'land-train', reason: 'Smart merge delta', pr, head: HEAD_NORMAL, since: HEAD_A }).ok).toBe(true);
  const h = harness();
  const gh = h.deps.gh;
  const delta = 'diff --git a/shared.ts b/shared.ts\n@@ -1 +1 @@\n-old\n+resolved\n';
  h.deps.gh = (args, timeout) => args[1]?.includes(`/compare/${HEAD_A}...${HEAD_NORMAL}`)
    ? { status: 0, stderr: '', stdout: args.includes('Accept: application/vnd.github.diff') ? delta
      : JSON.stringify({ status: 'ahead', merge_base_commit: { sha: HEAD_A } }) }
    : gh(args, timeout);
  await runSelfReviewCliCommand([String(pr)], { ...OPTS, json: true, noContextPack: true }, h.deps);
  expect(h.reviewInputs.map(r => r.prDiff)).toEqual([delta]);
  } finally { resetElanousConfigDir(); }
});

test('lost reservations require a main move after terminal cooldown', () => {
  const w = new TrainWorld(() => ({ end: 'merge', mins: 1 }));
  try {
    const p = w.addPr(1, { headMove: 'BEHIND' });
    const calls: number[] = [];
    let main = 'a'.repeat(40);
    const offer = () => queueHeadMoves(w.stateRoot, [p], w.now, new Set(), () => false, (_, at) => String(calls.push(at)), main);
    offer(); offer();
    expect(calls).toEqual([w.now]);
    w.now += loadSmartMergeGraphPolicy().headMoveCooldownMin * 60_000;
    offer();
    expect(calls).toEqual([calls[0]!]);
    main = 'b'.repeat(40);
    offer();
    expect(calls).toEqual([calls[0]!, w.now]);
  } finally { rmSync(w.dir, { recursive: true, force: true }); }
});
