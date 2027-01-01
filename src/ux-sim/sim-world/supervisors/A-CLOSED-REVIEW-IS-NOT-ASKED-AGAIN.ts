// The real review door on a rented server with the real seed of a placed call, and the real loop body over a real state file.
// Fakes: GitHub, the reviewer's answer, the review child. Synthetic PR numbers · LLM 0 · no network.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { seedOutboxTar } from '../../../agent-substrate/review-placement.js';
import { emptyReviewLoopState, readReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { requestReview } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { readBudgetStop } from '../../../land-graph/review-budget.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';
import { inRoot, world } from './review-budget-stops-one-pr.js';

const LANDED = 'c'.repeat(40);

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'A-CLOSED-REVIEW-IS-NOT-ASKED-AGAIN',
  title: 'A question about a landed head is answered on a rented server too, and a change whose review is closed is asked once',
  async run({ universeRoot, seed }) {
    const pr = 55400 + seed;
    // C1: the server's own ledger is empty. What HQ asked lies in the outbox of the call.
    const placed = async (name: string, asked: boolean): Promise<[unknown, unknown, number]> => {
      const hq = join(universeRoot, `${name}-hq`), server = join(universeRoot, `${name}-server`), outbox = join(universeRoot, `${name}-outbox`);
      mkdirSync(outbox, { recursive: true });
      await inRoot(hq, async () => { ok(requestReview(liveReviewIo(hq)!, { pr: asked ? pr : pr + 1, head: LANDED, actor: 'JUDGE-BUTLER', via: 'judge', scope: 'core' }).ok); });
      // What HQ reads about the pull request goes along with its rows.
      const view = { url: 'https://github.example/owner/repo/pull/1', title: 'Fix', state: 'MERGED', body: 'src/kit/example/store.ts:1', headRefOid: LANDED, headRefName: 'feature', baseRefName: 'main', baseRefOid: '9'.repeat(40),
        headRepositoryOwner: { login: 'owner' }, headRepository: { name: 'repo' }, isCrossRepository: false, files: [{ path: 'src/kit/example/store.ts' }] };
      const seedTar = seedOutboxTar(hq, [asked ? pr : pr + 1], new Map([[pr, JSON.stringify({ at: Date.now(), view })]]));
      ok(seedTar);
      execFileSync('tar', ['-C', outbox, '-xf', '-'], { input: seedTar });
      return inRoot(server, async () => {
        const w = world(server, pr), before = [process.env.ELANOUS_REVIEW_PLACED, process.env.ELANOUS_REVIEW_OUTBOX] as const;
        process.env.ELANOUS_REVIEW_PLACED = '1'; process.env.ELANOUS_REVIEW_OUTBOX = outbox;
        try { const r = await w.review(); return [r?.refusal, r?.reviewed, w.calls()]; }
        finally {
          for (const [k, v] of [['ELANOUS_REVIEW_PLACED', before[0]], ['ELANOUS_REVIEW_OUTBOX', before[1]]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
      });
    };
    deepStrictEqual(await placed('asked', true), [undefined, true, 1], 'the open question of HQ is read and answered once');
    deepStrictEqual(await placed('unasked', false), ['r1-core-closed', false, 0], 'without a question about this head the cap stands');

    // C2: the loop hears «closed» for a change on an open pull request and for a landed head.
    const root = join(universeRoot, 'loop');
    await inRoot(root, async () => {
      const io = liveReviewIo(root)!, card = loadCard('review-loop', `${cardsRoot()}/`), env = { stateRoot: root, card }, home = agentHome(root, card.id), landed = pr + 1;
      ok(requestReview(io, { pr: landed, head: LANDED, actor: 'JUDGE-BUTLER', via: 'judge', scope: 'core' }).ok);
      const started: string[] = [], alive = new Set<number>();
      const live = liveReviewLoopDeps(env, { slotRoot: join(root, 'slots'), reviewCap: () => 18, now: () => Date.parse('2026-01-04T01:00:00Z'), resolveRepo: () => ({ root: join(root, 'none'), slug: null }),
        runGh: () => ({ ok: true, stdout: JSON.stringify({ headRefName: 'x', commits: [] }) }), spawnReview: args => { started.push(String(args[2])); alive.add(started.length); return { pid: started.length, unref: () => {} }; } });
      const cells: number[] = [];
      const deps = { ...live, landRows: () => [], landQueueP0: () => new Set<number>(), trainRequests: (nowMs: number) => [{ pr, head: LANDED, since: '2026-01-04T00:00:00Z', trainAskedAt: new Date(nowMs).toISOString() }], p0GreenWaits: () => [], proactiveGreenWaits: () => [], result: () => null, alive: (pid: number) => alive.has(pid),
        logTail: () => JSON.stringify([{ pr: String(pr), reviewed: false, verdict: null, refusal: 'r1-core-closed', failureReason: 'r1-core-closed', previousRoundCount: 6, headCommit: LANDED }]),
        hostRoom: undefined, fleetRoom: undefined, production: undefined, directRounds: undefined, authorFamilies: () => [], repairLanded: undefined, post: () => null, repairCapped: (n: number) => { cells.push(n); return 'added'; },
        decide: (n: number) => ({ pr: n, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'fixture' }) } as never;
      ok(writeReviewLoopState(home, emptyReviewLoopState()));
      const tick = async (at: string) => {
        const { report } = await supervisorTick(card, createReviewLoopBody(env, deps), { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(at), `${cardsRoot()}/`);
        deepStrictEqual(report.error, undefined);
      };
      await tick('2026-01-04T01:00:00Z');
      deepStrictEqual([...started].sort(), [String(pr), String(landed)], 'both are asked once');
      alive.clear();
      for (const at of ['2026-01-04T01:05:00Z', '2026-01-04T03:00:00Z', '2026-01-04T05:00:00Z']) { await tick(at); alive.clear(); }
      deepStrictEqual(started.filter(n => n === String(pr)).length, 1, 'the closed change is not asked again');
      ok(started.filter(n => n === String(landed)).length > 1, 'the question about a landed head stays open until it is answered');
      deepStrictEqual([readBudgetStop(root, pr, LANDED)?.why, readBudgetStop(root, pr, LANDED)?.rounds, readBudgetStop(root, landed, LANDED)], ['r1-core-closed', 6, null], 'the landing hears it as if the door had run here');
      deepStrictEqual([cells, Object.values(readReviewLoopState(home).capHeld ?? {}).map(c => c.pr)], [[], [pr]], 'no repair cell: the author has nothing to do');
    });
    return { ok: true };
  },
}];
