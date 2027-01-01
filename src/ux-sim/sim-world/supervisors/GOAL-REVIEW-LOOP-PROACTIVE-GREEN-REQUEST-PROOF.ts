import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadReviewMixPolicy, reviewersOf } from '../../../kit/review-mix/index.js';
import { loadStageCapacity, reviewReadings } from '../../../kit/stage-capacity/live.js';
import { writeRoster } from '../../../kit/work-pull/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-LOOP-PROACTIVE-GREEN-REQUEST-PROOF',
  title: 'REVIEW-LOOP serves unrequested GREEN heads in roster order within reviewer pace',
  async run({ random }) {
    const stateRoot = mkdtempSync(join(tmpdir(), 'review-green-'));
    try {
      const now = new Date('2026-12-18T12:00:00Z');
      const card = loadCard('review-loop');
      const greenDir = join(stateRoot, 'green');
      const live = liveReviewLoopDeps({ stateRoot, card }, { greenDir, resolveRepo: () => ({ root: stateRoot, slug: null }) });
      const file = snapshotPath(stateRoot, { slug: null });
      mkdirSync(dirname(file), { recursive: true });
      // 108 eligible heads, one draft and one superseded receipt.
      const prs = Array.from({ length: 110 }, (_, i) => {
        const number = i + 1;
        const head = number.toString(16).padStart(4, '0').padEnd(40, '0');
        writePregateReceipt(join(greenDir, `${number}-${head.slice(0, 12)}-sim`), { pr: number, head, status: 'GATES_PASS_REVIEW_REQUIRED' });
        return { number, headRefOid: number === 3 ? 'f'.repeat(40) : head, isDraft: number === 2, state: 'OPEN', body: `칸: GREEN-CELL-${number}`, files: [] };
      });
      if (random() < 0.5) prs.reverse();
      writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt: now.getTime(), prs: [...prs, ...prs] }));
      writeRoster(stateRoot, { version: '0.4.20', cells: ['GREEN-CELL-2', 'GREEN-CELL-3', 'GREEN-CELL-110'], by: 'OP', nowMs: now.getTime() });
      const backlog = live.proactiveGreenWaits!(now.getTime()).length;
      if (backlog !== 108) return { ok: false, reason: `Expected 108 distinct eligible heads`, diff: JSON.stringify({ backlog }) };
      const started: number[] = [];
      const reviewer = reviewersOf(loadReviewMixPolicy())[0]!;
      let blocked = true;
      let free = 1;
      const deps: ReviewLoopDeps = {
        landRows: () => null, proactiveGreenWaits: live.proactiveGreenWaits,
        decide: pr => ({ pr, primary: reviewer, reviewer: null, order: [reviewer], fallback: [], blocked: blocked ? { [reviewer]: 'pace' } : {},
          claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
        freeSlots: () => free, result: () => null, alive: () => true, logTail: () => '',
        start: pr => { started.push(pr); blocked = true; return { ok: true, token: String(pr), pid: pr }; },
        release() {}, heartbeat() {}, stop: () => true, writeTriage: () => false, post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot, card }, deps);
      let planned = 0;
      const tick = () => withPolicies(card.policies, async () => {
        const ctx = { now, card } as BodyCtx;
        const obs = await body.observe(ctx) as Observation;
        const actions = body.plan(obs, ctx);
        planned = actions.filter(a => a.action === 'review').length;
        for (const a of actions) await body.actions[a.action]!.run(a.target ?? '', { ...ctx, obs, by: 'test' });
        return reviewReadings(stateRoot, now.getTime(), loadStageCapacity()).requestsPerHour;
      });
      const held = await tick();
      blocked = false;
      free = 0;
      const full = await tick();
      // Both starts fit at plan time. The first consumes the last pace allowance.
      free = 2;
      const first = await tick();
      const batch = planned;
      blocked = false;
      free = 1;
      const next = await tick();
      // Replay only the two in-flight heads with pace restored.
      const running = prs.filter(pr => pr.number === 110 || pr.number === 1);
      writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt: now.getTime(), prs: [...running, ...running] }));
      blocked = false;
      const repeat = await tick();
      if (batch !== 2 || held || full || first !== 1 || next !== 2 || repeat !== 2 || started.join() !== '110,1')
        return { ok: false, reason: 'expected roster then ordinary GREEN, one request per pace allowance', diff: JSON.stringify({ batch, held, full, first, next, repeat, started }) };
      // A separate universe pins the observation-to-dispatch race without changing the backlog above.
      const raceRoot = join((arguments[0] as { universeRoot: string }).universeRoot, 'green-recheck');
      mkdirSync(raceRoot, { recursive: true });
      try {
        const raceGreen = join(raceRoot, 'green');
        const raceHead = 'a'.repeat(40);
        const racePr = { number: 501, headRefOid: raceHead, isDraft: false, state: 'OPEN', body: '칸: GREEN-CELL-501', files: [] };
        writePregateReceipt(join(raceGreen, `501-${raceHead.slice(0, 12)}-sim`),
          { pr: 501, head: raceHead, status: 'GATES_PASS_REVIEW_REQUIRED' });
        writeRoster(raceRoot, { version: '0.4.20', cells: ['GREEN-CELL-501'], by: 'OP', nowMs: now.getTime() });
        const raceFile = snapshotPath(raceRoot, { slug: null });
        mkdirSync(dirname(raceFile), { recursive: true });
        const snapshot = (isDraft: boolean) => writeFileSync(raceFile, JSON.stringify({
          v: 1, slug: null, fetchedAt: now.getTime(), prs: [{ ...racePr, isDraft }],
        }));
        const raceLive = liveReviewLoopDeps({ stateRoot: raceRoot, card },
          { greenDir: raceGreen, resolveRepo: () => ({ root: raceRoot, slug: null }) });
        const raceStarted: number[] = [];
        const raceDeps: ReviewLoopDeps = {
          ...deps,
          nowMs: () => now.getTime(),
          proactiveGreenWaits: raceLive.proactiveGreenWaits,
          proactiveStillEligible: raceLive.proactiveStillEligible,
          freeSlots: () => 1,
          decide: pr => ({ pr, primary: reviewer, reviewer: null, order: [reviewer], fallback: [], blocked: {},
            claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
          start: pr => { raceStarted.push(pr); return { ok: true, token: String(pr), pid: pr }; },
        };
        const raceBody = createReviewLoopBody({ stateRoot: raceRoot, card }, raceDeps);
        const raceTick = (changeToDraft: boolean) => withPolicies(card.policies, async () => {
          snapshot(false);
          const ctx = { now, card } as BodyCtx;
          const obs = await raceBody.observe(ctx) as Observation;
          const actions = raceBody.plan(obs, ctx);
          const reviews = actions.filter(a => a.action === 'review');
          if (changeToDraft) snapshot(true);
          for (const a of actions) await raceBody.actions[a.action]!.run(a.target ?? '', { ...ctx, obs, by: 'test' });
          const readings = reviewReadings(raceRoot, now.getTime(), loadStageCapacity());
          return { planned: reviews.length, requests: readings.requested?.size ?? 0, started: [...raceStarted] };
        });
        const changed = await raceTick(true);
        if (changed.planned !== 1 || changed.requests !== 0 || changed.started.length !== 0)
          return { ok: false, reason: 'changed GREEN snapshot must not request or start review',
            diff: `Expected planned=1 requests=0 started=[]; observed ${JSON.stringify(changed)}` };
        const fresh = await raceTick(false);
        if (fresh.planned !== 1 || fresh.requests !== 1 || fresh.started.join() !== '501')
          return { ok: false, reason: 'GOAL-REVIEW-LOOP-PROACTIVE-GREEN-REQUEST-PROOF still checks that a fresh eligible GREEN requests and starts review',
            diff: `Expected planned=1 requests=1 started=[501]; observed ${JSON.stringify(fresh)}` };
      } finally { rmSync(raceRoot, { recursive: true, force: true }); }
      return { ok: true };
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  },
}];
