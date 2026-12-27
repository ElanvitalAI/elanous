// HEAL-FIX-REVIEW-LOOP-SUBCOORD-IDLE-2612230948 — Stop REVIEW-LOOP subcoord-idle from holding the line
// Drives the real TC observation (observeCoordinatorOrgan -> subWatchStep) -> REVIEW-LOOP hook (subRxTick + reviewerSwapLever)
// -> unrelated REVIEW-LOOP & TRAIN-MANAGER work -> automatic hold expiry after rest_min (60m).
// Changes: tests only — verifies existing LEVER-STOPS-AFTER-THREE behavior in rx-sub-hook.ts without product edits.
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { observeCoordinatorOrgan, prescriptionsPath, type OrganMailPort } from '../../../kit/elan-organ/coordinator-observe.js';
import { reviewerSwapLever, type ReviewSwapState } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import type { SubTick } from '../../../kit/elan-organ/subcoord-watch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T09:38:00.000Z');
const at = (min: number) => new Date(T0 + min * 60_000);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-REVIEW-LOOP-SUBCOORD-IDLE-2612230948',
    title: 'Stop REVIEW-LOOP subcoord-idle from holding the line',
    async run(ctx) {
      const root = ctx.universeRoot;
      const file = prescriptionsPath(root, 'tc');
      const mail: OrganMailPort = { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: c => c };

      let reviewTick: SubTick = { ageMin: 2, kpiOk: false, kpiLine: 'review_waiting 1 건 (목표 ≤ 0)', acted: 0 };
      const observe = async (min: number) => observeCoordinatorOrgan({
        stateRoot: root,
        agentId: 'tc-super-agent',
        now: at(min),
        actPort: false,
        mail,
        stageFacts: () => ({ facts: { greens_per_hour: 10, judge_queue_median_wait: 100 }, ageMin: 1 }),
        stageTargets: () => ({ lands_per_hour: 30, greens_per_hour: 10 }),
        subTicks: () => ({ 'REVIEW-LOOP': reviewTick }),
      });

      // 1. Replay the reported review_waiting=1 breach across two TC ticks (at(0) and at(10)).
      await observe(0);
      await observe(10);
      const firstIdle = readRx(file).find(r => r.id.includes(':subcoord:idle:REVIEW-LOOP@'));
      if (!firstIdle || firstIdle.actor !== 'REVIEW-LOOP' || !firstIdle.symptom.includes('review_waiting 1')) {
        return simWorldFailure('TC did not prescribe REVIEW-LOOP subcoord-idle after 2 idle ticks', JSON.stringify(firstIdle));
      }

      // 2. reviewer-swap fails 3 times in a row with no alternative action named for subcoord-idle.
      let swapState: ReviewSwapState = { overload: {}, picks: [] };
      let overloads: Map<string, number> = new Map();
      let swapCalls = 0;
      const swapLever = reviewerSwapLever({
        read: () => structuredClone(swapState),
        write: s => { swapState = s; return true; },
        policy: () => ({ streakMax: 3, coolMin: 30 }),
        reviewers: ['terra', 'claude-acp'],
        overloads: () => new Map(overloads),
      });
      const reviewLevers = {
        'reviewer-swap': (rx: Parameters<typeof swapLever>[0], now: Date) => {
          swapCalls += 1;
          return swapLever(rx, now);
        },
      };
      const repairs: Array<{ cause: string; evidence: string }> = [];
      const repair = (cause: string, evidence: string) => {
        repairs.push({ cause, evidence });
        return 'HEAL-FIX-REVIEW-LOOP-SUBCOORD-IDLE-2612230948';
      };

      const fail1 = subRxTick({ stateRoot: root, actor: 'REVIEW-LOOP', now: at(11), levers: reviewLevers, organIds: ['tc'], repair });
      const fail2 = subRxTick({ stateRoot: root, actor: 'REVIEW-LOOP', now: at(12), levers: reviewLevers, organIds: ['tc'], repair });
      const fail3 = subRxTick({ stateRoot: root, actor: 'REVIEW-LOOP', now: at(13), levers: reviewLevers, organIds: ['tc'], repair });
      if (fail1.held.length !== 1 || fail2.held.length !== 1 || fail3.held.length !== 1 || swapCalls !== 3) {
        return simWorldFailure('Expected 3 consecutive reviewer-swap failures', JSON.stringify({ fail1, fail2, fail3, swapCalls }));
      }

      // 3. On the 4th tick, subcoord-idle is held on a repair goal (failure signal preserved) without pulling a 4th time.
      const cardedTick = subRxTick({ stateRoot: root, actor: 'REVIEW-LOOP', now: at(14), levers: reviewLevers, organIds: ['tc'], repair });
      const firstAfterCard = readRx(file).find(r => r.id === firstIdle.id);
      if (
        swapCalls !== 3
        || !cardedTick.carded?.includes(firstIdle.id)
        || firstAfterCard?.status !== 'carded'
        || !firstAfterCard?.why?.includes('carded to repair goal')
        || repairs.length !== 1
        || !repairs[0]?.evidence.includes('no other lever is named')
      ) {
        return simWorldFailure('Failure signal or carded hold missing after 3 failures', JSON.stringify({ swapCalls, cardedTick, firstAfterCard, repairs }));
      }

      // 4. Unrelated work on REVIEW-LOOP (dead_reviewers) and TRAIN-MANAGER (land-queue-jam) continues while subcoord-idle is held.
      const deadReviewerRow = rxRow(
        {
          id: `tc:stage-jam:review:dead_reviewers@${at(15).toISOString()}`,
          elan: 'TC',
          kpi: 'dead_reviewers',
          symptom: 'terra failing reviews',
          actor: 'REVIEW-LOOP',
          door: 'review-loop reviewer-swap',
          due: at(75).toISOString(),
          verify: 'dead_reviewers <= 0',
          succession: ['TC'],
        },
        at(15),
        loadElanLedgerPolicy(),
      );
      const landRow = rxRow(
        {
          id: `tc:stage-jam:land:land-queue-jam@${at(15).toISOString()}`,
          elan: 'TC',
          kpi: 'lands_per_hour',
          symptom: 'land queue waiting',
          actor: 'TRAIN-MANAGER',
          door: 'train-manager refusal repair',
          due: at(75).toISOString(),
          verify: 'lands_per_hour >= 30',
          succession: ['TC'],
        },
        at(15),
        loadElanLedgerPolicy(),
      );
      appendRx(file, [deadReviewerRow, landRow]);

      overloads = new Map([['terra', 3]]);
      const reviewOther = subRxTick({ stateRoot: root, actor: 'REVIEW-LOOP', now: at(15), levers: reviewLevers, organIds: ['tc'], repair });
      const trainOther = subRxTick({
        stateRoot: root,
        actor: 'TRAIN-MANAGER',
        now: at(15),
        levers: { 'land-repair-lane': () => ({ ok: true, why: 'repaired unrelated land car' }) },
        organIds: ['tc'],
        repair,
      });
      if (reviewOther.pulled.length !== 1 || reviewOther.pulled[0]?.rx !== deadReviewerRow.id || trainOther.pulled.length !== 1 || trainOther.pulled[0]?.rx !== landRow.id) {
        return simWorldFailure('Unrelated work was blocked by REVIEW-LOOP subcoord-idle hold', JSON.stringify({ reviewOther, trainOther }));
      }

      // 5. After rest_min (60m from the 3rd failure at at(13)), the hold expires automatically without manual intervention.
      reviewTick = { ageMin: 2, kpiOk: true, kpiLine: 'review_waiting 0 건 (목표 ≤ 0)', acted: 1 };
      await observe(20);
      reviewTick = { ageMin: 2, kpiOk: false, kpiLine: 'review_waiting 1 건 (목표 ≤ 0)', acted: 0 };
      await observe(75);
      await observe(85);
      const secondIdle = readRx(file).filter(r => r.id.includes(':subcoord:idle:REVIEW-LOOP@')).at(-1);
      if (!secondIdle || secondIdle.id === firstIdle.id) {
        return simWorldFailure('Second REVIEW-LOOP subcoord-idle breach was not observed after expiry', JSON.stringify(secondIdle));
      }

      // At at(86) (73m > rest_min 60m), reviewer-swap is tried again automatically without anyone freeing the hold.
      swapState = { overload: {}, picks: [] };
      overloads = new Map([['terra', 3]]);
      const afterExpiry = subRxTick({ stateRoot: root, actor: 'REVIEW-LOOP', now: at(86), levers: reviewLevers, organIds: ['tc'], repair });
      const secondAfterExpiry = readRx(file).find(r => r.id === secondIdle.id);
      if (afterExpiry.pulled.length !== 1 || afterExpiry.pulled[0]?.rx !== secondIdle.id || secondAfterExpiry?.status !== 'done') {
        return simWorldFailure('Isolated hold did not expire automatically after rest_min', JSON.stringify({ afterExpiry, secondAfterExpiry }));
      }

      ctx.recorder.event('review-loop-subcoord-idle', {
        firstIdle: firstIdle.id,
        cardedStatus: firstAfterCard.status,
        repairCause: repairs[0]?.cause,
        unrelatedPulled: [reviewOther.pulled[0]?.rx, trainOther.pulled[0]?.rx],
        expiredAndPulled: afterExpiry.pulled[0]?.rx,
      });
      return { ok: true };
    },
  },
];
