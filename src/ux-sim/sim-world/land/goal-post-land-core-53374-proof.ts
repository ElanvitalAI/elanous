// Guardian decisions are written to the real snapshot, then consumed by the real review ledger entrance.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ReviewSlotLedger } from '../../../agent-substrate/review-runner-guard.js';
import { stageSlotsTick, type StageSlotsSnapshotReview } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy, stageSlotsSnapshotPath, liveReviewSlots } from '../../../kit/stage-slots/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T = Date.UTC(2026, 11, 1, 9, 30);
const M = 60_000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-53374-PROOF',
  title: 'Fresh guardian review caps admit the ninth reviewer',
  async run(ctx) {
    const policy = liveStageSlotsPolicy();
    for (const mode of ['dynamic', 'fast'] as const) {
      const now = T + 10 * M;
      const rows = [0, 5, 10].map(min => ({ at: new Date(T + min * M).toISOString(), stage: 'review', waiting: 20, inflight: 8, cap: 8, done: 1, refused: {} }));
      const prev = { at: new Date(T).toISOString(), stages: { review: { cap: mode === 'dynamic' ? 12 : 8, changedAt: new Date(T - 60 * M).toISOString(), lastGoodCap: 8 } } };
      const tick = stageSlotsTick({ now, policy, signalRows: rows, prev, hosts: [], ghShareLeft: null,
        review: { unblocked: mode === 'dynamic' ? ['a', 'b', 'c'] : ['a', 'b'] },
        ...(mode === 'dynamic' ? { ceilings: { review: 12 } } : { fast: { until: T + 120 * M, by: 'OP', headroom: 1, reviewPerReviewerSlots: 6, lossRateAbort: 0.6 } }) });
      const stateRoot = join(ctx.universeRoot, mode);
      const path = stageSlotsSnapshotPath(stateRoot);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(tick.snapshot));
      const cap = (tick.snapshot.stages.review as StageSlotsSnapshotReview | undefined)?.cap;
      if (cap !== 12) return simWorldFailure(`${mode}: guardian cap ${cap}, expected 12`, `${mode}: guardian cap`);
      const ledger = new ReviewSlotLedger({ root: join(stateRoot, 'ledger'), stateRoot, now: () => now, host: 'fake-host', pid: 1, pidAlive: () => true });
      for (let i = 1; i <= 12; i++) {
        const result = ledger.acquire({ pr: String(i), head: 'a'.repeat(40), seat: 'REVIEW', engine: 'fake' });
        if (result.status !== 'acquired') return simWorldFailure(`${mode}: reviewer ${i} ${result.status}, expected acquired`, `${mode}: entry`);
      }
      const full = ledger.acquire({ pr: '13', head: 'a'.repeat(40), seat: 'REVIEW', engine: 'fake' });
      if (full.status !== 'cap-full' || full.cap !== 12) return simWorldFailure(`${mode}: thirteenth not capped at 12`, `${mode}: cap`);
      const held = liveReviewSlots({ stateRoot, now: now + 16 * M });
      const expired = liveReviewSlots({ stateRoot, now: now + 61 * M });
      if (held?.cap !== 8 || expired?.cap !== 2) return simWorldFailure(`${mode}: stale ${held?.cap}, expired ${expired?.cap}`, `${mode}: stale`);
      ctx.recorder.event('review-entry', { mode, guardianCap: cap, admitted: 12, held: held.cap, expired: expired.cap });
    }
    return { ok: true };
  },
}];
