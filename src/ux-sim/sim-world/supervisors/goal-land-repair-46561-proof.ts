// GOAL-LAND-REPAIR-46561-PROOF — the p0 review-loop intake accepts a duplicate GREEN receipt for the same PR@head
// (since = that receipt's mtime) yet never starts a second review of the same head. This is the supervisor-scene
// companion of PR #46561 ([HAND-14] Prove duplicate GREEN receipt intake · src/kit/review-loop/p0-review-autofire.sim.test.ts).
// Engine-agnostic on purpose (engines: ['legacy']) — it drives the REAL live receipt/queue readers (no network/LLM),
// the same way review-loop-start-starved drives the real review-loop body inside the supervisor tick.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { landTrainQueuePath } from '../../../land-graph/train/queue.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import type { SimWorldScenario } from '../types.js';

function duplicateReceipt(id: string, keepResult: boolean): SimWorldScenario {
  return {
    id,
    title: `Duplicate GREEN after completion (result ${keepResult ? 'available' : 'removed'})`,
    engines: ['legacy'],
    async run(ctx) {
      const root = ctx.universeRoot;
      const greenDir = join(root, 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN');
      const card = loadCard('review-loop');
      const live = liveReviewLoopDeps({ stateRoot: root, card });
      const pr = 46561;
      const now = new Date('2026-12-17T13:39:23Z');
      const headOf = (gen: string) => `${pr.toString(16).padStart(8, '0')}${gen.repeat(16)}`;
      const first = headOf('ab');
      let completed = false;
      let resultAvailable = false;
      const releases: unknown[] = [];
      const started: number[] = [];
      // Record what the loop's own intake read inside the tick — the live reader, not a probe called beside the tick.
      const intake: Array<ReturnType<NonNullable<ReviewLoopDeps['p0GreenWaits']>>> = [];
      const deps: ReviewLoopDeps = {
        landRows: () => null,
        landQueueP0: live.landQueueP0,
        p0GreenWaits: () => {
          // Restore the process-wide override before yielding to any other inline scene.
          const prior = process.env.ELANOUS_PREGATE_GREEN_DIR;
          try {
            process.env.ELANOUS_PREGATE_GREEN_DIR = greenDir;
            const waits = live.p0GreenWaits!();
            intake.push(waits);
            return waits;
          } finally {
            if (prior === undefined) delete process.env.ELANOUS_PREGATE_GREEN_DIR;
            else process.env.ELANOUS_PREGATE_GREEN_DIR = prior;
          }
        },
        decide: n => ({ pr: n, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
        freeSlots: () => 4,
        result: (n, head) => resultAvailable && n === pr && head === first
          ? { verdict: 'PASS', reviewer: '', security: [], mustFix: [], shouldFix: [] } : null,
        alive: pid => !completed || pid !== 7001,
        logTail: () => '',
        start: n => { started.push(n); return { ok: true, token: `t${n}`, pid: 7000 + started.length }; },
        release: (token, outcome) => { releases.push([token, outcome.state]); },
        heartbeat: () => {},
        stop: () => true,
        writeTriage: () => false,
        post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot: root, card }, deps);
      const tick = () => withPolicies(card.policies, async () => {
        const c = { now, card } as BodyCtx;
        const obs = await body.observe(c) as Observation;
        for (const action of body.plan(obs, c)) await body.actions[action.action]!.run(action.target ?? '', { ...c, obs, by: 'test' });
        return obs;
      });
      const admit = (head: string, status = 'GATES_PASS_REVIEW_REQUIRED', receipt = `${pr}-${head.slice(0, 12)}-minim5.local`) => {
        writePregateReceipt(join(greenDir, receipt), { pr, head, status });
        const queue = landTrainQueuePath(root);
        mkdirSync(dirname(queue), { recursive: true });
        writeFileSync(queue, `${pr}|p0 green-intake head=${head.slice(0, 12)} receipt=${receipt}\n`);
      };

      // 1. A FAIL receipt is no GREEN wait — nothing starts.
      admit(first, 'FAIL');
      await tick();
      deepStrictEqual(started, [], 'FAIL receipt must not start a review');

      // 2. The GREEN receipt becomes the loop's live wait with since = the receipt's mtime; the tick starts exactly one review.
      admit(first);
      const receiptPath = join(greenDir, `${pr}-${first.slice(0, 12)}-minim5.local`, 'receipt.json');
      const firstSince = statSync(receiptPath).mtime.toISOString();
      intake.length = 0;
      await tick();
      deepStrictEqual(intake.at(-1), [{ pr, head: first, since: firstSince }]);
      deepStrictEqual(started, [pr], 'GREEN receipt starts one review');

      // After release the second case relies solely on the persisted settlement.
      completed = true;
      resultAvailable = true;
      await tick();
      deepStrictEqual(releases, [[`t${pr}`, 'done']], 'first run must finish before replay');
      resultAvailable = keepResult;

      // 3. Set mtime after the last write and compare the two times at intake precision.
      const duplicate = `${pr}-${first.slice(0, 12)}-duplicate.local`;
      admit(first, 'GATES_PASS_REVIEW_REQUIRED', duplicate);
      const duplicatePath = join(greenDir, duplicate, 'receipt.json');
      const duplicateTime = new Date(Date.parse(firstSince) + 10_000);
      utimesSync(duplicatePath, duplicateTime, duplicateTime);
      const duplicateSince = statSync(duplicatePath).mtime.toISOString();
      ok(duplicateSince !== firstSince, 'duplicate must have a distinct mtime');
      intake.length = 0;
      const duplicateObs = await tick();
      deepStrictEqual((duplicateObs as { unreadable?: unknown }).unreadable, undefined);
      ok(intake.length > 0, 'intake must read the receipts inside the tick');
      deepStrictEqual(intake.at(-1), [{ pr, head: first, since: duplicateSince }],
        'intake must accept the duplicate receipt (since = its mtime)');
      deepStrictEqual(started, [pr], 'no second review of the same head');

      // 4. A genuinely new head starts one more — the intake is still live, not saturated by the duplicate.
      const second = headOf('cd');
      admit(second);
      await tick();
      deepStrictEqual(started, [pr, pr], 'a new head starts one more review');
      await tick();
      deepStrictEqual(started, [pr, pr], 'same head never repeats');
      return { ok: true };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  duplicateReceipt('GOAL-LAND-REPAIR-46561-PROOF', true),
  duplicateReceipt('GOAL-REPAIR-48546-PROOF', false),
];
