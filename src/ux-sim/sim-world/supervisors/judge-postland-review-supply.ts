import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { livePostLandReviews } from '../../../kit/review-loop/postland-supply.js';
import { judgeRequestWaits } from '../../../kit/review-loop/index.js';
import { projectReviewLedger } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-22T04:20:00.000Z');
const headOf = (pr: number) => pr.toString(16).padStart(40, 'a');

/** 출처: 12-22 13:20 KST — 298 landed PRs of waiting cells never reviewed, 271 without a review ledger row (merged outside the land train).
 *  48001–48030 never reviewed · 48040 FAIL · 48041 review clear · 48042 fixed findings on an unregistered scene · 48043 an older head reviewed. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-POSTLAND-REVIEW-SUPPLY-PROOF', title: 'The judge requests the review a landed PR never had, once, inside the cap',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'postland'); mkdirSync(join(root, 'review-results'), { recursive: true });
    const never = Array.from({ length: 30 }, (_, i) => 48001 + i), all = [...never, 48040, 48041, 48042, 48043];
    const facts = new Map<number, PrFacts>(all.map(pr => [pr, { pr, landedHead: headOf(pr), receipt: null, securityFindings: [], files: ['src/a.ts'],
      reviewCoreClear: pr === 48041,
      ...(never.includes(pr) ? { reviewCarryWhy: 'no finished review of this PR' } : {}),
      ...(pr === 48042 ? { reviewSceneAbsent: ['made-up-name'] } : {}),
      ...(pr === 48043 ? { reviewCarryWhy: 'no review at the landed head · not carried: change differs' } : {}) } as unknown as PrFacts]));
    const cells: CellIn[] = all.map((pr, i) => ({ id: `C-${pr}`, title: `C-${pr}`, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`,
      doneCriterion: 'reviewed', updatedAt: new Date(T0 - (i % 2 ? i : 100 - i) * 3_600_000).toISOString(), updatedBy: 'SIM-H-01' }));
    const policies = lintAgentDir(join(REPO, 'graphs/loop-agents/judge-butler'), { triggersDir: join(REPO, 'graphs/triggers') }).compiled?.policies ?? {};
    const live = livePostLandReviews(root);
    let collected = 0, ticks = 0;
    const tick = async (policy = { openMax: 15, perTick: 10 }, late?: string) => {
      const memory = join(root, late ?? `memory-${++ticks}`); mkdirSync(memory, { recursive: true });
      const ports = {
        memory: fileMemory(memory), merged: new Set(all), clockMs: () => T0, sign: () => { throw new Error('nothing here is signable'); },
        readCell: (id: string) => cells.find(c => c.id === id) ?? null, freshFacts: () => facts, enqueueFacts: () => { collected++; },
        postLandReviews: { ...live, policy }, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      } as unknown as ButlerPorts;
      const view: ButlerView = { now: new Date(T0), version: '0.4.24', cells, prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: T0 + policies.tick_sign_min_sec! * 1000,
        ...(late ? { reportDeadlineMs: T0 } : {}) };
      return (await withPolicies(policies, () => runTick(view, ports))).postLandReviews;
    };
    // What the review loop reads: the requests it will serve.
    const waits = () => {
      const read = liveReviewIo(root)!.store.read();
      return read.ok ? judgeRequestWaits(projectReviewLedger(read.rows)) : [];
    };
    const first = await tick(), served = waits(), second = await tick(), full = await tick();
    // One review finishes: only its result file moves (12-22: 50 of 54 ledger rows never did) and the room comes back.
    const done = served[0]!;
    writeFileSync(join(root, 'review-results', `pr-${done.pr}-${done.head.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: 'PASS', headCommit: done.head }));
    const after = await tick(), prs = waits().map(w => w.pr);
    // 12-31: signing used every round to its end, so the asks were put off for ever (150 landed PRs nobody had asked about). Put off once, they go in the next round.
    const room = { openMax: 20, perTick: 10 }, late = [await tick(room, 'late'), await tick(room, 'late')];
    ctx.recorder.event('judge.postland-reviews', { first, second, full, after, late: late.map(x => x?.asked.length ?? null), served: served.map(w => w.pr) });
    const bad = (why: string) => ({ ok: false as const, diff: `${why}: ${JSON.stringify({ first, second, full, after, prs })}` });
    if (first?.wanted !== 31 || first.asked.length !== 10 || served.length !== 10) return bad('first tick');
    if (served.some(w => w.scope !== 'core' || !w.postLand || w.head !== headOf(w.pr))) return bad('request is not a post-land core review of the landed head');
    if (!served.some(w => w.pr === 48043) || !served.some(w => w.pr === 48001)) return bad('the newest PR and the longest wait take turns');
    if (second?.asked.length !== 5 || full?.asked.length !== 0 || full.open !== 15) return bad('open cap');
    if (after?.open !== 14 || after.asked.length !== 1) return bad('a finished review frees room');
    if (late[0] || late[1]?.asked.length !== 5) return bad(`rounds without time left: ${JSON.stringify(late)}`);
    if (prs.some(pr => [48040, 48041, 48042].includes(pr)) || new Set(prs).size !== prs.length) return bad('a FAIL, a clear review or an unproven fix was asked again');
    if (collected !== 5) return bad('facts collection skipped');
    const shipped = readFileSync(join(REPO, 'src/judge-butler/live.ts'), 'utf8').includes('postLandReviews: livePostLandReviews(stateRoot)');
    return shipped && live.policy.openMax >= live.policy.perTick ? { ok: true } : bad('live wiring');
  },
}];
