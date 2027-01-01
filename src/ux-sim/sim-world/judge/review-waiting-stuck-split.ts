// REVIEW-WAITING-STUCK-SPLIT-MIXED — Capped waits count as stuck, slot waits stay pending, and landed requests drop out.
// Main already splits the counts (review-loop observe). This scene is the judge-world evidence: one real observe tick
// against a fake land ledger and fake judge requests in ctx.universeRoot. Expected numbers are independent literals.
//   C1 same_head_run_max hold (zero reviews until a new diff or a human) leaves review_waiting and counts as review_stuck;
//      the held subject and its incident stay.
//   C2 a review-required decision followed by a landed row is not a review wait (merged PR).
//   E1 a wait held only because there is no free slot stays review_waiting 1 (stuck 0).
import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyReviewLoopState, readReviewLoopState, runKey, writeReviewLoopState, type ReviewWait } from '../../../kit/review-loop/index.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = '2026-12-16T08:26:13.629Z';
const STUCK_PR = 42643;
const SLOT_PR = 42644;
const LANDED_PR = 42645;
const headOf = (pr: number) => pr.toString(16).padStart(40, 'a');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-WAITING-STUCK-SPLIT-MIXED',
    title: 'Capped waits count as stuck, slot waits stay pending, and landed requests drop out',
    async run(ctx) {
      const card = loadCard('review-loop', cardsRoot() + '/');
      const now = new Date(NOW);
      const stuckHead = headOf(STUCK_PR);
      const slotHead = headOf(SLOT_PR);
      const landedHead = headOf(LANDED_PR);
      const stuckKey = runKey(STUCK_PR, stuckHead);
      const landDir = join(ctx.universeRoot, 'land-graph');
      mkdirSync(landDir, { recursive: true });
      const rows = [
        { at: '2026-12-16T02:00:00.000Z', pr: LANDED_PR, head: landedHead, event: 'decision', cls: 'review-required' },
        { at: '2026-12-16T02:18:13.000Z', pr: LANDED_PR, head: landedHead, event: 'landed' },
        { at: '2026-12-16T08:00:00.000Z', pr: SLOT_PR, head: slotHead, event: 'decision', cls: 'review-required' },
      ];
      writeFileSync(join(landDir, 'ledger.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      const state = emptyReviewLoopState();
      // Within retry_expire_min (60m) of NOW so the same-head hold is active (#63388).
      state.headRuns = { [stuckKey]: { n: 3, at: '2026-12-16T08:00:00.000Z' } };
      const home = agentHome(ctx.universeRoot, card.id);
      ok(writeReviewLoopState(home, state));
      const judge: ReviewWait[] = [{ pr: STUCK_PR, head: stuckHead, since: '2026-12-16T05:02:34.670Z', scope: 'security-4', postLand: true }];
      const live = liveReviewLoopDeps({ stateRoot: ctx.universeRoot, card }, {
        resolveRepo: () => ({ root: null, slug: null }),
      });
      const body = createReviewLoopBody({ stateRoot: ctx.universeRoot, card }, {
        ...live, hostRoom: () => null, currentHeads: () => null,
        fleetRoom: undefined, repairLanded: undefined,
        freeSlots: () => 0,
        result: () => null,
        authorFamilies: () => [],
        decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'fixture reviewer available' }),
        judgeRequests: () => judge,
        trainRequests: () => [],
        p0GreenWaits: () => [],
        landQueueP0: () => new Set(),
        identityKey: () => null,
        sameIdentity: (_pr, a, b) => a === b,
      });
      const obs = await withPolicies(card.policies, async () => body.observe({ now, card } as BodyCtx));
      const kpi = readReviewLoopState(home).kpi;
      ctx.recorder.event('review-loop:stuck-split', {
        review_waiting: kpi?.review_waiting, review_stuck: kpi?.review_stuck, kpi: obs.kpi,
        subjects: obs.subjects.map(s => s.id), incidents: (obs.incidents ?? []).map(i => i.key),
      });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 0, hints: 0, calls: 1, costUsd: 0, timeMs: 0 });
      try {
        deepStrictEqual(obs.kpi, 1);
        deepStrictEqual([kpi?.review_waiting, kpi?.review_stuck], [1, 1]);
        ok(obs.subjects.some(s => s.id === stuckKey && s.kind === 'hold'), 'held subject stays');
        ok((obs.incidents ?? []).some(i => i.key === `review-loop:no-result:${stuckKey}`), 'incident stays');
        ok(obs.facts.some(f => f.includes('새 diff·사람 대기 1')), 'stuck fact stays');
        ok(!obs.subjects.some(s => s.id.startsWith(`${LANDED_PR}@`)), 'merged PR is not a wait');
        ok(obs.subjects.some(s => s.id === `${SLOT_PR}@${slotHead.slice(0, 12)}`), 'slot hold stays a wait');
      } catch (error) {
        const diff = error instanceof Error ? error.message : String(error);
        return simWorldFailure(diff, diff);
      }
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 1, costUsd: 0, timeMs: 0 });
      return { ok: true };
    },
  },
];
