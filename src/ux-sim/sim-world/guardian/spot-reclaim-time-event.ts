// SPOT-WATCH-RECLAIM-TIME-3 — Synthetic reclaim event does not suppress the 16:48 offer in the test universe.
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';
import { driveSpotReclaimLifecycle } from './spot-reclaim-time.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-RECLAIM-TIME-EVENT',
    title: 'A synthetic reclaim event does not suppress the 16:48 offer in the test universe',
    async run(ctx) {
      const actualCycle = await driveSpotReclaimLifecycle({
        universeDir: join(ctx.universeRoot, `actual-s${ctx.seed}`),
        observedAt: '2026-12-08T16:30:00.000Z',
        workers: [
          {
            host: 'spot-a',
            offerId: 'aws-spot-r8g-2xl-a',
            zone: 'ap-northeast-2a',
            cloudPayload: {
              state: 'terminated',
              transitionTime: '2026-12-08T13:17:00.000Z',
              reason: 'Server.SpotInstanceTermination',
            },
          },
          {
            host: 'spot-b',
            offerId: 'aws-spot-r8g-2xl-b',
            zone: 'ap-northeast-2b',
            noticePayload: {
              schema: 1,
              host: 'spot-b',
              reason: 'spot-preempt',
              source: 'aws-instance-action',
              noticeAt: '2026-12-08T13:17:00.000Z',
              goneBy: '2026-12-08T13:19:00.000Z',
            },
          },
        ],
        checkTimes: ['2026-12-08T16:48:00.000Z'],
        preferredOfferId: 'aws-spot-r8g-2xl-c',
      });

      const seenCycle = await driveSpotReclaimLifecycle({
        universeDir: join(ctx.universeRoot, `seen-s${ctx.seed}`),
        observedAt: '2026-12-08T16:30:00.000Z',
        workers: [
          {
            host: 'spot-c',
            offerId: 'aws-spot-r8g-2xl-a',
            zone: 'ap-northeast-2a',
            cloudPayload: { state: 'terminated', reason: 'Server.SpotInstanceTermination' },
          },
          {
            host: 'spot-d',
            offerId: 'aws-spot-r8g-2xl-b',
            zone: 'ap-northeast-2b',
            cloudPayload: { state: 'terminated', reason: 'Server.SpotInstanceTermination' },
          },
        ],
        checkTimes: ['2026-12-08T16:48:00.000Z'],
        preferredOfferId: 'aws-spot-r8g-2xl-c',
      });

      const actual1648 = actualCycle.checks[0]!;
      const seen1648 = seenCycle.checks[0]!;
      const actualOffer = actual1648.launchedOffers[0] ?? null;
      const seenOffer = seen1648.launchedOffers[0] ?? null;

      const observations = {
        policyMassPreemption: actualCycle.universe.policy.massPreemption,
        actual1648Hold: actual1648.holdBeforeLaunch,
        actual1648LaunchedOffer: actualOffer?.offerId ?? null,
        actual1648LaunchedMarket: actualOffer?.market ?? null,
        seenFallback1648Hold: seen1648.holdBeforeLaunch,
        seenFallback1648Market: seenOffer?.market ?? null,
      };

      const expected = {
        policyMassPreemption: { count: 2, hostCount: 7, windowMin: 30, holdMin: 60 },
        actual1648Hold: null,
        actual1648LaunchedOffer: 'aws-spot-r8g-2xl-c',
        actual1648LaunchedMarket: 'spot',
        seenFallback1648Hold: 'mass preemption (2 pools in 30분) — spot held to 2026-12-08T17:30:00.000Z',
        seenFallback1648Market: 'on-demand',
      };

      ctx.recorder.event('guardian.spot-reclaim-time-event', observations);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 2,
        completed: 2,
        hints: 0,
        tasks: 2,
        timeMs: 25,
      });

      return isDeepStrictEqual(observations, expected)
        ? { ok: true }
        : {
            ok: false,
            diff: JSON.stringify({ expected, actual: observations }),
            reason: 'spot-reclaim-time-event mismatch',
          };
    },
  },
];
