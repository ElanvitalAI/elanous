// SPOT-WATCH-RECLAIM-TIME-1 — Delayed detection reproduces the false mass-preemption hold
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import {
  emptyFleet,
  loadFleet,
  loadSpotPolicy,
  massHold,
  nodeWatch,
  rankOffers,
  saveFleet,
  type SpotDeps,
  type SpotWorker,
} from '../../../res-graphs/spot-workers.js';

const CELL = 'SPOT-WATCH-RECLAIM-TIME-1';
const RECLAIMED_AT = '2026-12-08T13:17:00.000Z';
const OBSERVED_AT = '2026-12-08T16:30:00.000Z';
const OFFER_CHECK_AT = '2026-12-08T16:48:00.000Z';
const LAUNCHED_AT = '2026-12-08T12:00:00.000Z';
const EXPECTED_HOLD = 'mass preemption (2 pools in 30분) — spot held to 2026-12-08T17:30:00.000Z';

function makeWorker(host: string, offerId: string, zone: string): SpotWorker {
  return {
    host,
    offerId,
    provider: 'aws',
    market: 'spot',
    region: 'ap-northeast-2',
    zone,
    type: 'r8g.2xlarge',
    instanceId: null,
    publicIp: null,
    tailnetIp: null,
    hourlyUsd: 0.213,
    state: 'ready',
    launchedAt: LAUNCHED_AT,
    stateAt: LAUNCHED_AT,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-RECLAIM-TIME-REPRO',
    title: 'Delayed detection reproduces the false mass-preemption hold',
    async run(ctx) {
      const root = join(ctx.universeRoot, `spot-repro-s${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const basePolicy = loadSpotPolicy();
      const policy = { ...basePolicy, watch: { ...basePolicy.watch, concurrency: 4, deadlineS: 1, writeReserveS: 0.2 } };
      const r8gOnly = {
        ...basePolicy,
        offers: basePolicy.offers.filter(o => o.type === 'r8g.2xlarge' || o.provider === 'gcp'),
      };
      const observedAt = new Date(OBSERVED_AT);
      const offerCheckAt = new Date(OFFER_CHECK_AT);

      saveFleet({ root, now: observedAt }, {
        ...emptyFleet(),
        workers: [
          makeWorker('spot-a', 'aws-spot-r8g-2xl-a', 'ap-northeast-2a'),
          makeWorker('spot-b', 'aws-spot-r8g-2xl-b', 'ap-northeast-2b'),
        ],
      });

      const spotAsync: NonNullable<SpotDeps['spotAsync']> = async (step) => {
        if (step === 'cloud') {
          return {
            status: 0,
            stdout: JSON.stringify({ state: 'terminated', reclaimedAt: RECLAIMED_AT, reason: 'Server.SpotInstanceTermination' }),
            stderr: '',
          };
        }
        return { status: 1, stdout: '', stderr: '' };
      };

      const watchResult = await nodeWatch({
        root,
        now: observedAt,
        policy,
        spotAsync,
        facts: { register() {}, retire() {} },
        meter() {},
      } as unknown as SpotDeps);

      const fleet = loadFleet(root);
      const preemptionPairs = fleet.preemptions.map(p => [p.host, p.at] as const).sort((a, b) => a[0].localeCompare(b[0]));
      ctx.recorder.event('repro.watch', {
        cell: CELL,
        reclaimedAt: RECLAIMED_AT,
        observedAt: OBSERVED_AT,
        gone: (watchResult.gone as string[]).slice().sort(),
        preemptionPairs,
      });

      const hold = massHold(fleet, policy, offerCheckAt);
      const ranked = rankOffers(r8gOnly, {
        prices: { 'aws-spot-r8g-2xl-a': 0.2, 'aws-spot-r8g-2xl-b': 0.2, 'aws-spot-r8g-2xl-c': 0.2 },
        onDemand: { 'r8g.2xlarge': 0.56848 },
        hold,
        spentUsd: 0,
      });
      const usableMarkets = ranked.usable.map(u => u.offer.market);
      const skippedCount = ranked.skipped.filter(s => s.why === hold).length;
      ctx.recorder.event('repro.hold', {
        cell: CELL,
        offerCheckAt: OFFER_CHECK_AT,
        hold,
        usableMarkets,
        skippedCount,
      });

      const stampedObserved =
        preemptionPairs.length === 2 &&
        preemptionPairs[0]?.[0] === 'spot-a' &&
        preemptionPairs[0]?.[1] === OBSERVED_AT &&
        preemptionPairs[1]?.[0] === 'spot-b' &&
        preemptionPairs[1]?.[1] === OBSERVED_AT;
      const blockedOffer =
        hold === EXPECTED_HOLD &&
        usableMarkets.length === 1 &&
        usableMarkets[0] === 'on-demand' &&
        skippedCount === r8gOnly.offers.filter(o => o.market === 'spot').length;

      if (!stampedObserved || !blockedOffer) {
        return {
          ok: false,
          reason: 'Expected origin/main nodeWatch to stamp observedAt (16:30) and trigger false 16:48 mass-preemption hold',
          diff: JSON.stringify({ preemptionPairs, hold, usableMarkets, skippedCount }),
        };
      }
      return { ok: true };
    },
  },
];
