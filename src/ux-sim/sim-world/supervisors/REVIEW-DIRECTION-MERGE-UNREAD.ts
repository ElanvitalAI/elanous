// REVIEW-DIRECTION-MERGE-UNREAD (0.4.25 P0). GitHub answers mergeable UNKNOWN while main keeps moving. The review saved that once and the
// direction tick never looked again: on 12-22, 39 of 58 «direction required» heads in 24 hours carried it, so no repair was requested.
// The scene runs the real review loop body (observe, plan, review-direction action) over a real git repo and the real desk store.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { loadReviewRoundsPolicy, readRoundsLedger } from '../../../kit/review-rounds/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-DIRECTION-MERGE-UNREAD',
  title: 'A failed PR whose review saved no merge fact is measured locally and gets its repair, two a tick',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state'), repo = join(ctx.universeRoot, 'repo'), slug = 'fixture/review';
    for (const d of [stateRoot, repo]) mkdirSync(d, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    const commit = (file: string, text: string) => { writeFileSync(join(repo, file), text); git('add', '-A'); git('commit', '-qm', `${file} ${text}`); return git('rev-parse', 'HEAD'); };
    git('init', '-q');
    const base = commit('work.ts', 'one');
    const heads = new Map<number, string>();
    // As many heads as one tick may measure, none of them held by local git: they must not keep the rest waiting for ever.
    for (let i = 0; i < loadReviewRoundsPolicy().mergeReadsPerTick; i++) heads.set(11 + i, i.toString(16).padStart(40, 'e'));
    for (const pr of [51, 52, 53]) { git('checkout', '-q', base); heads.set(pr, commit(`own-${pr}.ts`, 'new')); }
    git('checkout', '-q', base); heads.set(54, commit('work.ts', 'mine'));
    heads.set(55, 'd'.repeat(40)); // local git does not hold this head
    git('checkout', '-q', base); heads.set(56, commit('own-56.ts', 'new')); // its base branch is not here
    git('checkout', '-q', base);
    git('update-ref', 'refs/remotes/origin/main', commit('work.ts', 'main moved'));
    git('checkout', '-q', base);
    git('update-ref', 'refs/remotes/origin/release', commit('own-51.ts', 'other'));
    heads.set(57, heads.get(51)!); // the same commit, opened against another base where it conflicts

    const now = new Date('2026-12-22T10:00:00Z'), card = loadCard('review-loop'), env = { stateRoot, card };
    const live = liveReviewLoopDeps(env, { resolveRepo: () => ({ root: repo, slug }) });
    const body = createReviewLoopBody(env, {
      directRounds: live.directRounds, nowMs: () => +now, landRows: () => [], freeSlots: () => 1,
      decide: () => assert.fail('Unexpected reviewer selection'), start: () => assert.fail('Unexpected review'),
      result: () => null, alive: () => false, logTail: () => '', release() {}, heartbeat() {},
      stop: () => false, writeTriage: () => false, post: () => 1,
    });
    const tick = () => withPolicies(card.policies, async () => {
      const input = { now, card } as BodyCtx;
      const obs = await body.observe(input) as Observation;
      assert.equal(body.plan(obs, input).find(p => p.action === 'review-direction')?.target, 'open');
      assert.equal((await body.actions['review-direction']!.run('open', { ...input, obs, by: 'test' })).ok, true);
    });
    const dir = join(stateRoot, 'review-results'), path = snapshotPath(stateRoot, { slug });
    mkdirSync(dir, { recursive: true });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ v: 1, slug, fetchedAt: +now, prs: [...heads].map(([number, headRefOid]) => ({ number, headRefOid,
      baseRefName: number === 56 ? 'not-fetched' : number === 57 ? 'release' : 'main', files: [{ path: 'src/work.ts' }] })) }));
    for (const [pr, head] of heads) writeFileSync(join(dir, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({
      pr, headCommit: head, at: new Date(+now - 1000).toISOString(), reviewed: true, verdict: 'fail', mustFix: ['Missing input validation'],
      reviewRounds: { v: 1, round: 1, r1Core: { total: 1, open: 1 }, merge: { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN', state: 'OPEN' } } }));

    const policy = loadReviewRoundsPolicy(), desk = liveDeskStore(stateRoot);
    const repairs: string[][] = [];
    for (let i = 0; i < 4; i++) { await tick(); repairs.push(desk.list().map(j => j.params.pr!).sort()); }
    const rows = readRoundsLedger(stateRoot, policy);
    ctx.recorder.event('review.direction-merge', { repairs, rows: rows.map(r => [r.pr, r.kind]) });
    assert.deepEqual(rows.filter(r => r.kind === 'review-direction').map(r => [r.pr, r.choice, r.facts?.conflicting]),
      [[51, 'fleet-repair', false], [52, 'fleet-repair', false], [53, 'fleet-repair', false], [54, 'smart-merge', true], [57, 'smart-merge', true]]);
    assert.deepEqual(repairs, [[], ['51', '52'], ['51', '52', '53'], ['51', '52', '53']]);
    assert.deepEqual(rows.filter(r => r.kind === 'review-direction-required').map(r => r.pr).filter(pr => pr === 55 || pr === 56), [55, 56]);
    return { ok: true };
  },
}];
