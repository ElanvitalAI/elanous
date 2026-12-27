// SPOT-OFFER-PRICE-CACHE — Share collectOfferValues results with fetch time across spot-workers nodes per run.
// Drives the real spot-workers nodes and guardian-spot-workers graph against a fake cloud in ctx.universeRoot.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeFacts, nodeLaunch, nodeReport } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const OFFER_ID = 'aws-spot-r8g-2xl-c';
const T0_ISO = '2026-12-15T01:00:00.000Z';
const T12_ISO = '2026-12-15T01:12:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-OFFER-PRICE-CACHE',
    title: 'Share collectOfferValues results with fetch time across spot-workers nodes per run',
    async run(ctx): Promise<SimWorldScenarioOutcome> {
      const w = spotWorld(join(ctx.universeRoot, 'spot-offer-price-cache'), {
        pressure: true,
        offerIds: [OFFER_ID],
        scores: { [OFFER_ID]: 8 },
      });
      try {
        const dir = join(w.root, 'spot-workers');
        const cachePath = join(dir, 'offer-values.json');
        const lastPath = join(dir, 'last.json');

        // C1: Within a single run (nodeFacts -> nodeLaunch with SupplyRequest calling collectOfferValues twice -> nodeReport),
        // identical spot values are fetched at most once before launch and reused with their fetch timestamp.
        w.setPressure(true);
        const deps0 = w.deps();
        const factsOut = await nodeFacts(deps0);
        if (factsOut.outcome !== 'ok') {
          return simWorldFailure('facts failed', JSON.stringify(factsOut));
        }
        const launchOut = await nodeLaunch(deps0, undefined, {
          regular: false,
          ttlMin: 60,
          ramGiB: 16,
          budgetUsd: 5,
          reason: 'spot-offer-price-cache',
          requester: 'sim',
        });
        if (launchOut.outcome !== 'ok') {
          return simWorldFailure('supply-request launch failed', JSON.stringify(launchOut));
        }
        const createIdx = w.calls.findIndex(c => c.startsWith('launch:'));
        if (createIdx < 0) {
          return simWorldFailure('create call missing', JSON.stringify(w.calls));
        }
        const beforeCreate = w.calls.slice(0, createIdx);
        const pricesBeforeCreate = beforeCreate.filter(c => c.startsWith(`price:-:${OFFER_ID}`)).length;
        const scoresBeforeCreate = beforeCreate.filter(c => c.startsWith('score:-')).length;
        if (pricesBeforeCreate !== 1 || scoresBeforeCreate !== 1) {
          return simWorldFailure(
            'expected at most 1 price and 1 score fetch before create in single run',
            JSON.stringify({ pricesBeforeCreate, scoresBeforeCreate, beforeCreate }),
          );
        }

        const reportCallsStart = w.calls.length;
        const reportOut = nodeReport(deps0, ['facts', 'launch', 'report']);
        if (reportOut.outcome !== 'ok') {
          return simWorldFailure('report failed', JSON.stringify(reportOut));
        }
        const reportCalls = w.calls.slice(reportCallsStart);
        if (reportCalls.some(c => c.startsWith('price:') || c.startsWith('score:'))) {
          return simWorldFailure('report refetched offer values', JSON.stringify(reportCalls));
        }

        const cachedT0 = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, { priceAt?: string; scoreAt?: string; observedAt?: string }>;
        if (cachedT0[OFFER_ID]?.priceAt !== T0_ISO || cachedT0[OFFER_ID]?.scoreAt !== T0_ISO || cachedT0[OFFER_ID]?.observedAt !== T0_ISO) {
          return simWorldFailure('fetch timestamps not recorded at T0', JSON.stringify(cachedT0[OFFER_ID] ?? null));
        }
        const lastT0 = JSON.parse(readFileSync(lastPath, 'utf8')) as { offerValues?: Record<string, { observedAt?: string }> };
        if (lastT0.offerValues?.[OFFER_ID]?.observedAt !== T0_ISO) {
          return simWorldFailure('report missing observedAt from shared cache', JSON.stringify(lastT0.offerValues ?? null));
        }
        const offerValueEvents0 = w.events().filter(e => e.kind === 'offer-values');
        const secondOfferEv = offerValueEvents0[1];
        const reused0 = (secondOfferEv?.reused as string[] | undefined) ?? [];
        const requested0 = (secondOfferEv?.requested as string[] | undefined) ?? [];
        if (!reused0.includes(`${OFFER_ID}:price`) || !reused0.includes(`${OFFER_ID}:score`) || requested0.length !== 0) {
          return simWorldFailure('second collectOfferValues in same run did not reuse cached values', JSON.stringify(offerValueEvents0));
        }

        // Fresh reuse on next round within cache_max_age_min (10 min): 0 fetches before create.
        rmSync(join(dir, 'fleet.json'), { force: true });
        w.calls.length = 0;
        w.tick(1);
        w.setPressure(true);
        await w.walk('guardian-spot-workers');
        const createFreshIdx = w.calls.findIndex(c => c.startsWith('launch:'));
        if (createFreshIdx < 0) {
          return simWorldFailure('fresh round create missing', JSON.stringify(w.calls));
        }
        const beforeFresh = w.calls.slice(0, createFreshIdx);
        const pricesBeforeFresh = beforeFresh.filter(c => c.startsWith(`price:-:${OFFER_ID}`)).length;
        const scoresBeforeFresh = beforeFresh.filter(c => c.startsWith('score:-')).length;
        if (pricesBeforeFresh !== 0 || scoresBeforeFresh !== 0) {
          return simWorldFailure('fresh cache was not reused before launch', JSON.stringify({ pricesBeforeFresh, scoresBeforeFresh, beforeFresh }));
        }
        const launchEvFresh = w.events().filter(e => e.kind === 'launch').at(-1);
        if (
          !((launchEvFresh?.valuesReused as string[] | undefined) ?? []).includes(`${OFFER_ID}:price`) ||
          !((launchEvFresh?.valuesReused as string[] | undefined) ?? []).includes(`${OFFER_ID}:score`) ||
          ((launchEvFresh?.valuesRequested as string[] | undefined) ?? []).length !== 0
        ) {
          return simWorldFailure('fresh launch event did not report pure reuse', JSON.stringify(launchEvFresh ?? null));
        }

        // E1: When cached values are stale (>= cache_max_age_min) right before buying, refetch before create.
        rmSync(join(dir, 'fleet.json'), { force: true });
        w.calls.length = 0;
        w.tick(11); // T0 + 12 min >= 10 min cache_max_age_min
        w.setPressure(true);
        await w.walk('guardian-spot-workers');
        const createStaleIdx = w.calls.findIndex(c => c.startsWith('launch:'));
        if (createStaleIdx < 0) {
          return simWorldFailure('stale round create missing', JSON.stringify(w.calls));
        }
        const beforeStale = w.calls.slice(0, createStaleIdx);
        const pricesBeforeStale = beforeStale.filter(c => c.startsWith(`price:-:${OFFER_ID}`)).length;
        const scoresBeforeStale = beforeStale.filter(c => c.startsWith('score:-')).length;
        if (pricesBeforeStale !== 1 || scoresBeforeStale !== 1) {
          return simWorldFailure('stale cache was not refetched before create', JSON.stringify({ pricesBeforeStale, scoresBeforeStale, beforeStale }));
        }
        const cachedT12 = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, { priceAt?: string; scoreAt?: string; observedAt?: string }>;
        if (cachedT12[OFFER_ID]?.priceAt !== T12_ISO || cachedT12[OFFER_ID]?.scoreAt !== T12_ISO || cachedT12[OFFER_ID]?.observedAt !== T12_ISO) {
          return simWorldFailure('stale refetch did not update timestamps to T12', JSON.stringify(cachedT12[OFFER_ID] ?? null));
        }
        const lastT12 = JSON.parse(readFileSync(lastPath, 'utf8')) as { offerValues?: Record<string, { observedAt?: string }> };
        if (lastT12.offerValues?.[OFFER_ID]?.observedAt !== T12_ISO) {
          return simWorldFailure('stale report missing T12 observedAt from shared cache', JSON.stringify(lastT12.offerValues ?? null));
        }

        // E2: A non-object offer-values.json (e.g. `null`) must not crash collectOfferValues or corrupt the merged cache.
        rmSync(join(dir, 'fleet.json'), { force: true });
        writeFileSync(cachePath, 'null\n');
        w.calls.length = 0;
        w.setPressure(true);
        const nullCacheOut = await nodeLaunch(w.deps(), undefined, {
          regular: false,
          ttlMin: 60,
          ramGiB: 16,
          budgetUsd: 5,
          reason: 'spot-offer-price-cache-null',
          requester: 'sim',
        });
        if (nullCacheOut.outcome !== 'ok') {
          return simWorldFailure('launch failed with null offer-values.json', JSON.stringify(nullCacheOut));
        }
        const cachedAfterNull = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, { observedAt?: string }>;
        if (!cachedAfterNull || Array.isArray(cachedAfterNull) || cachedAfterNull[OFFER_ID]?.observedAt !== T12_ISO) {
          return simWorldFailure('null offer-values.json was not repaired cleanly', JSON.stringify(cachedAfterNull ?? null));
        }

        // U1: Synthetic event matching the 12-23 HQ measurement shape.
        ctx.recorder.event('spot-offer-price-cache', {
          offerId: OFFER_ID,
          pricesBeforeCreate,
          scoresBeforeCreate,
          pricesBeforeFresh,
          scoresBeforeFresh,
          pricesBeforeStale,
          scoresBeforeStale,
          observedAtT0: cachedT0[OFFER_ID]?.observedAt,
          observedAtT12: cachedT12[OFFER_ID]?.observedAt,
        });

        return { ok: true };
      } finally {
        w.restoreEnv();
      }
    },
  },
];
