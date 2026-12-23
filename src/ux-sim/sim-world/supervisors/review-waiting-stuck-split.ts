// REVIEW-WAITING-STUCK-SPLIT (12-16 measured · `eln loop agent review-loop status`): review_waiting 1 (goal ≤ 0) breached from 05:38Z
// for 3h+ · the only subject #42643 @34f3ff17396f «hold · 같은 head 결과 없는 실행 3/3 · 새 diff 필요» — #42643 landed 02:18Z, its
// post-land security-4 ask (judge request) spent the same-head run cap and a landed head never gets a new diff → the KPI could not move
// and the loop had 0 actions. This scene drives the real review-loop body (observe) on synthetic ledgers. No shadow mode.
//   ① a wait held at the same-head run cap → review_waiting 0 · review_stuck 1 · still a held subject with its incident
//   ② a land-graph review-required decision followed by a `landed` row → not a wait at all (merged PR)
//   ③ edge: a reviewable wait held only for a slot still counts as review_waiting 1 (stuck 0)
//   ④ edge: a cap-held wait whose retries are also exhausted is subtracted once (dead row 1 · stuck 1 · waiting 0)
//   ⑤ edge: a PR landed BEFORE a later review-required decision still waits (only a landing after the last decision drops it)
import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyReviewLoopState, readReviewLoopState, runKey, writeReviewLoopState, type ReviewWait } from '../../../kit/review-loop/index.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario } from '../types.js';

type StuckSplitMode = 'stuck' | 'stuck-dead' | 'landed' | 'slot';

async function runStuckSplitTick(stateRoot: string, mode: StuckSplitMode, seed = 0) {
  const card = loadCard('review-loop', cardsRoot() + '/');
  const now = new Date('2026-12-16T08:26:13.629Z');
  const pr = 42643 + seed; const head = pr.toString(16).padStart(40, 'a');
  const key = runKey(pr, head);
  const landDir = join(stateRoot, 'land-graph'); mkdirSync(landDir, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  if (mode === 'landed') {
    rows.push({ at: '2026-12-16T02:00:00.000Z', pr, head, event: 'decision', cls: 'review-required' });
    rows.push({ at: '2026-12-16T02:18:13.000Z', pr, head, event: 'landed' });
    // ⑤ another PR: landed first, then decided review-required again → still a wait (held for a slot)
    const pr2 = pr + 1; const head2 = pr2.toString(16).padStart(40, 'a');
    rows.push({ at: '2026-12-16T01:00:00.000Z', pr: pr2, head: head2, event: 'landed' });
    rows.push({ at: '2026-12-16T03:00:00.000Z', pr: pr2, head: head2, event: 'decision', cls: 'review-required' });
  } else if (mode === 'slot') {
    rows.push({ at: '2026-12-16T08:00:00.000Z', pr, head, event: 'decision', cls: 'review-required' });
  }
  writeFileSync(join(landDir, 'ledger.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  const state = emptyReviewLoopState();
  if (mode === 'stuck' || mode === 'stuck-dead') state.headRuns = { [key]: { n: 3, at: '2026-12-16T05:34:11.042Z' } };
  if (mode === 'stuck-dead') { state.retries[key] = 2; state.retryFailedAt = { [key]: now.toISOString() }; }
  const home = agentHome(stateRoot, card.id);
  ok(writeReviewLoopState(home, state));
  // the post-land security-4 ask of a landed PR (judge butler · review ledger) — the #42643 shape
  const judge: ReviewWait[] = mode === 'stuck' || mode === 'stuck-dead' ? [{ pr, head, since: '2026-12-16T05:02:34.670Z', scope: 'security-4', postLand: true }] : [];
  const live = liveReviewLoopDeps({ stateRoot, card });
  const body = createReviewLoopBody({ stateRoot, card }, {
    ...live, hostRoom: () => null, currentHeads: () => null, production: () => ({ review_results_per_hour: 1, pregate_greens_per_hour: 1, review_production_zero: 0 }), freeSlots: () => 0, result: () => null, authorFamilies: () => [],
    decide: p => ({ pr: p, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'fixture reviewer available' }),
    judgeRequests: () => judge, trainRequests: () => [], p0GreenWaits: () => [], landQueueP0: () => new Set(),
    identityKey: () => null, sameIdentity: (_p, a, b) => a === b,
  });
  const obs = await withPolicies(card.policies, async () => body.observe({ now, card } as BodyCtx));
  const kpi = readReviewLoopState(home).kpi as Record<string, unknown> | undefined;
  return { obs, kpi, key };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'REVIEW-WAITING-STUCK-SPLIT',
    title: 'A landed PR\'s post-land ask held at the same-head run cap is counted as stuck, not as review_waiting',
    async run({ universeRoot, seed }) {
      const { obs, kpi, key } = await runStuckSplitTick(universeRoot, 'stuck', seed);
      deepStrictEqual(obs.kpi, 0);
      deepStrictEqual([kpi?.review_waiting, kpi?.review_stuck], [0, 1]);
      ok(obs.subjects.some(s => s.id === key && s.kind === 'hold'), 'the held wait stays a visible subject');
      ok((obs.incidents ?? []).some(i => i.key === `review-loop:no-result:${key}`), 'the stuck wait still raises its incident');
      ok(obs.facts.some(f => f.includes('새 diff·사람 대기 1')));
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-WAITING-STUCK-SPLIT-LANDED',
    title: 'A review-required decision followed by a landed row is not a review wait · a landing before a later decision still waits',
    async run({ universeRoot, seed }) {
      const { obs, kpi } = await runStuckSplitTick(universeRoot, 'landed', seed);
      const pr2 = 42643 + seed + 1;
      deepStrictEqual(obs.kpi, 1);
      deepStrictEqual([kpi?.review_waiting, kpi?.review_stuck], [1, 0]);
      deepStrictEqual(obs.subjects.map(s => s.id), [`${pr2}@${pr2.toString(16).padStart(40, 'a').slice(0, 12)}`]);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-WAITING-STUCK-SPLIT-DEAD-EDGE',
    title: 'A cap-held wait whose retries are exhausted is subtracted once and still counted as stuck',
    async run({ universeRoot, seed }) {
      const { obs, kpi } = await runStuckSplitTick(universeRoot, 'stuck-dead', seed);
      deepStrictEqual(obs.kpi, 0);
      deepStrictEqual([kpi?.review_waiting, kpi?.review_dead_rows, kpi?.review_stuck], [0, 1, 1]);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-WAITING-STUCK-SPLIT-SLOT-EDGE',
    title: 'A reviewable wait held only for a free slot still counts as review_waiting',
    async run({ universeRoot, seed }) {
      const { obs, kpi } = await runStuckSplitTick(universeRoot, 'slot', seed);
      deepStrictEqual(obs.kpi, 1);
      deepStrictEqual([kpi?.review_waiting, kpi?.review_stuck], [1, 0]);
      return { ok: true };
    },
  },
];
