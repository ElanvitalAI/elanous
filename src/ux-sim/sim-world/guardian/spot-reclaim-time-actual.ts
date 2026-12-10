// SPOT-WATCH-RECLAIM-TIME-2 — Actual reclaim time determines the hold instead of delayed detection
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

const CELL = 'SPOT-WATCH-RECLAIM-TIME-2';
const RECLAIMED_AT = '2026-12-08T13:17:00.000Z';
const OBSERVED_AT = '2026-12-08T16:30:00.000Z';
const OFFER_CHECK_AT = '2026-12-08T16:48:00.000Z';
const LAUNCHED_AT = '2026-12-08T12:00:00.000Z';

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

function cloudOnlySpotAsync(payload: Record<string, unknown>): NonNullable<SpotDeps['spotAsync']> {
  return async (step) => step === 'cloud'
    ? { status: 0, stdout: JSON.stringify(payload), stderr: '' }
    : { status: 1, stdout: '', stderr: '' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-RECLAIM-TIME-ACTUAL',
    title: 'Actual reclaim time determines the hold instead of delayed detection',
    async run(ctx) {
      const basePolicy = loadSpotPolicy();
      const policy = { ...basePolicy, watch: { ...basePolicy.watch, concurrency: 4, deadlineS: 1, writeReserveS: 0.2 } };
      const r8gOnly = {
        ...basePolicy,
        offers: basePolicy.offers.filter(o => o.type === 'r8g.2xlarge' || o.provider === 'gcp'),
      };
      const observedAt = new Date(OBSERVED_AT);
      const offerCheckAt = new Date(OFFER_CHECK_AT);

      // 1. Actual cloud transition time present (13:17) while detection happens at 16:30.
      const actualRoot = join(ctx.universeRoot, `spot-actual-s${ctx.seed}`);
      mkdirSync(actualRoot, { recursive: true });
      saveFleet({ root: actualRoot, now: observedAt }, {
        ...emptyFleet(),
        workers: [
          makeWorker('spot-a', 'aws-spot-r8g-2xl-a', 'ap-northeast-2a'),
          makeWorker('spot-b', 'aws-spot-r8g-2xl-b', 'ap-northeast-2b'),
        ],
      });
      await nodeWatch({
        root: actualRoot,
        now: observedAt,
        policy,
        spotAsync: cloudOnlySpotAsync({ state: 'terminated', transitionTime: RECLAIMED_AT, reason: 'Server.SpotInstanceTermination' }),
        facts: { register() {}, retire() {} },
        meter() {},
      } as unknown as SpotDeps);

      const actualFleet = loadFleet(actualRoot);
      const actualHold = massHold(actualFleet, policy, offerCheckAt);
      const rankedActual = rankOffers(r8gOnly, {
        prices: { 'aws-spot-r8g-2xl-a': 0.2, 'aws-spot-r8g-2xl-b': 0.2, 'aws-spot-r8g-2xl-c': 0.2 },
        onDemand: { 'r8g.2xlarge': 0.56848 },
        hold: actualHold,
        spentUsd: 0,
      });
      const actualRows = actualFleet.preemptions
        .map(p => ({ host: p.host, t: p.t ?? null, seenAt: p.seenAt ?? null, timeSource: p.timeSource ?? null }))
        .sort((a, b) => a.host.localeCompare(b.host));
      const usableOfferIds = rankedActual.usable.map(u => u.offer.id);

      ctx.recorder.event('actual.watch', {
        cell: CELL,
        preemptions: actualRows,
        holdAtOfferCheck: actualHold,
        usableOfferIds,
      });

      // 2. Missing cloud time falls back to t=seenAt with source=seen.
      const fallbackRoot = join(ctx.universeRoot, `spot-fallback-s${ctx.seed}`);
      mkdirSync(fallbackRoot, { recursive: true });
      saveFleet({ root: fallbackRoot, now: observedAt }, {
        ...emptyFleet(),
        workers: [
          makeWorker('spot-c', 'aws-spot-r8g-2xl-a', 'ap-northeast-2a'),
          makeWorker('spot-d', 'aws-spot-r8g-2xl-b', 'ap-northeast-2b'),
        ],
      });
      await nodeWatch({
        root: fallbackRoot,
        now: observedAt,
        policy,
        spotAsync: cloudOnlySpotAsync({ state: 'terminated', reason: 'Server.SpotInstanceTermination' }),
        facts: { register() {}, retire() {} },
        meter() {},
      } as unknown as SpotDeps);

      const fallbackFleet = loadFleet(fallbackRoot);
      const fallbackRows = fallbackFleet.preemptions
        .map(p => ({ host: p.host, t: p.t ?? null, seenAt: p.seenAt ?? null, source: p.source }))
        .sort((a, b) => a.host.localeCompare(b.host));
      const fallbackHold = massHold(fallbackFleet, policy, offerCheckAt);

      ctx.recorder.event('actual.fallback', {
        cell: CELL,
        preemptions: fallbackRows,
        holdAtOfferCheck: fallbackHold,
      });

      const actualOk =
        actualRows.length === 2 &&
        actualRows.every(r => r.t === RECLAIMED_AT && r.seenAt === OBSERVED_AT && r.timeSource === 'cloud') &&
        actualHold === null &&
        usableOfferIds.length === 4 &&
        usableOfferIds[0] === 'aws-spot-r8g-2xl-c';
      const fallbackOk =
        fallbackRows.length === 2 &&
        fallbackRows.every(r => r.t === OBSERVED_AT && r.seenAt === OBSERVED_AT && r.source === 'seen') &&
        fallbackHold === 'mass preemption (2 pools in 30분) — spot held to 2026-12-08T17:30:00.000Z';

      if (!actualOk || !fallbackOk) {
        return {
          ok: false,
          reason: 'Expected actual reclaim time to drive t without false hold and missing cloud time to use seen fallback',
          diff: JSON.stringify({ actualRows, actualHold, usableOfferIds, fallbackRows, fallbackHold }),
        };
      }
      return { ok: true };
    },
  },
];
