import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseCapLedger } from '../../../kit/gate-desk/capacity.js';
import { loadSpotPolicy, offerDeskSlots, rankOffers, buysDeskSlots, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-22T08:00:00Z');
const OFFER_IDS = ['aws-spot-c8g-2xl-a', 'aws-spot-m7g-2xl-a', 'aws-spot-r7g-2xl-a'] as const;
const RATES_TSV = [
  'vm\tc8g.2xlarge\tap-northeast-2\tlinux\t0.38',
  'vm\tm7g.2xlarge\tap-northeast-2\tlinux\t0.40',
  'vm\tr7g.2xlarge\tap-northeast-2\tlinux\t0.50',
].join('\n') + '\n';

async function runGateLaunch(root: string, opts: {
  prices: Record<string, number>;
  stock?: Record<string, 'ok' | 'nostock' | 'error'>;
  lane?: 'pregate' | 'test-run';
}) {
  const ledger = join(root, 'seat', 'gate-desk', 'capacity.jsonl');
  mkdirSync(dirname(ledger), { recursive: true });
  writeFileSync(ledger, [
    JSON.stringify({
      v: 1, type: 'request', kind: 'scale-up', lane: opts.lane ?? 'pregate', id: 'desk-ask-slot-rank', by: 'GATE-DESK',
      at: '2026-12-22T07:58:00Z', expiresAt: '2026-12-22T08:15:00Z', ttlMin: 17, slots: 3,
      reason: { queued: 9, oldestAgeMin: 6, estMin: 3, targetMin: 2, running: 0, room: 0, needSlots: 3 },
    }),
    JSON.stringify({
      v: 1, type: 'response', requestId: 'desk-ask-slot-rank', at: '2026-12-22T07:59:00Z',
      decision: 'refused', grantedSlots: 0, why: '빈 후보 호스트 없음',
    }),
  ].join('\n') + '\n');

  const w = spotWorld(root, {
    now: NOW,
    offerIds: OFFER_IDS,
    prices: opts.prices,
    scores: { 'aws-spot-c8g-2xl-a': 5, 'aws-spot-m7g-2xl-a': 5, 'aws-spot-r7g-2xl-a': 1 },
    stock: opts.stock,
    deskRows: () => parseCapLedger(readFileSync(ledger, 'utf8')),
  });
  const baseDeps = w.deps.bind(w);
  w.deps = (): SpotDeps => ({ ...baseDeps(), ratesTsv: () => RATES_TSV });

  try {
    await w.walk('guardian-spot-workers', w.deps());
    const launches = w.calls.filter(c => c.startsWith('launch:')).map(c => c.split(':')[2]);
    return { launches, events: w.events() };
  } finally {
    w.restoreEnv();
  }
}

async function runNonDeskLaunch(root: string, opts: {
  prices: Record<string, number>;
}) {
  const w = spotWorld(root, {
    now: NOW,
    offerIds: OFFER_IDS,
    prices: opts.prices,
    scores: { 'aws-spot-c8g-2xl-a': 5, 'aws-spot-m7g-2xl-a': 5, 'aws-spot-r7g-2xl-a': 1 },
    stageSlots: () => ({ stages: { judge: { queueDepth: 6 } } }),
    deskRows: () => [],
  });
  const baseDeps = w.deps.bind(w);
  w.deps = (): SpotDeps => ({ ...baseDeps(), ratesTsv: () => RATES_TSV });

  try {
    await w.walk('guardian-spot-workers', w.deps());
    const launches = w.calls.filter(c => c.startsWith('launch:')).map(c => c.split(':')[2]);
    return { launches, events: w.events(), stages: w.fleet().workers.map(worker => worker.stage) };
  } finally {
    w.restoreEnv();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-RANK-BY-DESK-SLOT',
    title: 'Spot offers rank by hourly price per desk slot and 0-slot sizes never launch for gate/test',
    async run(ctx) {
      const base = loadSpotPolicy().offers.find(o => o.id === 'aws-spot-m7g-2xl-a')!;
      const slotMap = offerDeskSlots([
        { ...base, id: 'sim-16g', ncpu: 8, memGb: 16 },
        { ...base, id: 'sim-30g', ncpu: 8, memGb: 30 },
        { ...base, id: 'sim-60g', ncpu: 8, memGb: 60 },
      ], NOW);
      if (slotMap['sim-16g'] !== 0 || slotMap['sim-30g'] !== 1 || slotMap['sim-60g'] !== 2) {
        return { ok: false, reason: 'desk slot counts did not match 0/1/2 for 16/30/60 GB', diff: JSON.stringify(slotMap) };
      }

      // Case 1: 64 GB (2 slots of 21 GB, $0.16 -> $0.08/slot) beats 32 GB (1 slot, $0.14 -> $0.14/slot); 16 GB (0 slots, $0.10) is skipped.
      const sixtyCheaperPerSlot = await runGateLaunch(join(ctx.universeRoot, 'sixty-cheaper'), {
        prices: { 'aws-spot-c8g-2xl-a': 0.10, 'aws-spot-m7g-2xl-a': 0.14, 'aws-spot-r7g-2xl-a': 0.16 },
      });
      const zeroSkipped = sixtyCheaperPerSlot.events.some(e => e.kind === 'offer-skip' && e.id === 'aws-spot-c8g-2xl-a' && String(e.why).includes('desk slots 0'));
      if (sixtyCheaperPerSlot.launches[0] !== 'aws-spot-r7g-2xl-a' || !zeroSkipped) {
        return { ok: false, reason: 'expected 64GB offer first by price/slot and 16GB skipped', diff: JSON.stringify(sixtyCheaperPerSlot) };
      }

      // Case 2: 32 GB (1 slot, $0.05 -> $0.05/slot) beats 64 GB (2 slots, $0.24 -> $0.12/slot).
      const thirtyCheaperPerSlot = await runGateLaunch(join(ctx.universeRoot, 'thirty-cheaper'), {
        prices: { 'aws-spot-c8g-2xl-a': 0.04, 'aws-spot-m7g-2xl-a': 0.05, 'aws-spot-r7g-2xl-a': 0.24 },
      });
      if (thirtyCheaperPerSlot.launches[0] !== 'aws-spot-m7g-2xl-a') {
        return { ok: false, reason: 'expected 32GB offer first when cheaper per slot', diff: JSON.stringify(thirtyCheaperPerSlot) };
      }

      // Case 3: When 1-slot and 2-slot offers are out of stock, 0-slot 16 GB never launches for gate/test.
      const onlyZeroInStock = await runGateLaunch(join(ctx.universeRoot, 'only-zero'), {
        prices: { 'aws-spot-c8g-2xl-a': 0.10, 'aws-spot-m7g-2xl-a': 0.14, 'aws-spot-r7g-2xl-a': 0.16 },
        stock: { 'aws-spot-m7g-2xl-a': 'nostock', 'aws-spot-r7g-2xl-a': 'nostock' },
      });
      if (onlyZeroInStock.launches.includes('aws-spot-c8g-2xl-a')) {
        return { ok: false, reason: '0-slot 16GB offer launched for gate/test', diff: JSON.stringify(onlyZeroInStock) };
      }

      // Case 4: a queue of tests alone is desk work too.
      const testsOnly = await runGateLaunch(join(ctx.universeRoot, 'tests-only'), {
        lane: 'test-run', prices: { 'aws-spot-c8g-2xl-a': 0.10, 'aws-spot-m7g-2xl-a': 0.14, 'aws-spot-r7g-2xl-a': 0.16 },
      });
      if (testsOnly.launches[0] !== 'aws-spot-r7g-2xl-a' || testsOnly.launches.includes('aws-spot-c8g-2xl-a')) {
        return { ok: false, reason: 'expected the 64GB offer for a queue of tests', diff: JSON.stringify(testsOnly) };
      }

      // Case 4b: the same queue with only a 16 GB machine in stock buys nothing.
      const testsOnlyZero = await runGateLaunch(join(ctx.universeRoot, 'tests-only-zero'), {
        lane: 'test-run', prices: { 'aws-spot-c8g-2xl-a': 0.10, 'aws-spot-m7g-2xl-a': 0.14, 'aws-spot-r7g-2xl-a': 0.16 },
        stock: { 'aws-spot-m7g-2xl-a': 'nostock', 'aws-spot-r7g-2xl-a': 'nostock' },
      });
      if (testsOnlyZero.launches.includes('aws-spot-c8g-2xl-a')) {
        return { ok: false, reason: '0-slot 16GB offer launched for a queue of tests', diff: JSON.stringify(testsOnlyZero) };
      }

      // Case 4c: a named stage answers alone, whatever else is waiting.
      const both = { tscDemand: true, desk: true } as unknown as Parameters<typeof buysDeskSlots>[1];
      if (buysDeskSlots('impl', both) || !buysDeskSlots('test', undefined) || !buysDeskSlots(undefined, both) || buysDeskSlots(undefined, undefined)) {
        return { ok: false, reason: 'expected only desk work to be ranked by slots', diff: 'buysDeskSlots' };
      }

      // Case 5: work the desk does not run keeps the plain price order, 16 GB included.
      const policy = loadSpotPolicy();
      const plain = rankOffers({ ...policy, offers: policy.offers.filter(o => OFFER_IDS.some(id => id === o.id)) },
        { prices: { 'aws-spot-c8g-2xl-a': 0.10, 'aws-spot-m7g-2xl-a': 0.14, 'aws-spot-r7g-2xl-a': 0.16 }, onDemand: { 'c8g.2xlarge': 0.38, 'm7g.2xlarge': 0.40, 'r7g.2xlarge': 0.50 }, hold: null, spentUsd: 0 });
      if (plain.usable.map(u => u.offer.id).join() !== OFFER_IDS.join()) {
        return { ok: false, reason: 'expected the plain price order without desk slots', diff: JSON.stringify(plain) };
      }

      // Case 5b: guardian walk under non-desk stage demand keeps plain price order and selects 0-slot 16 GB when cheapest.
      const nonDesk = await runNonDeskLaunch(join(ctx.universeRoot, 'non-desk'), {
        prices: { 'aws-spot-c8g-2xl-a': 0.10, 'aws-spot-m7g-2xl-a': 0.14, 'aws-spot-r7g-2xl-a': 0.16 },
      });
      if (nonDesk.launches[0] !== 'aws-spot-c8g-2xl-a') {
        return { ok: false, reason: 'expected aws-spot-c8g-2xl-a first under non-desk stage demand', diff: `expected=aws-spot-c8g-2xl-a observed=${JSON.stringify(nonDesk.launches)}` };
      }
      if (nonDesk.stages[0] !== 'judge') {
        return { ok: false, reason: 'expected the first non-desk launch to serve the judge stage', diff: JSON.stringify(nonDesk.stages) };
      }

      // Case 6: a 32 GB offer with a measured history does not outrank a cheaper 64 GB one without.
      const history = { id: 'aws-spot-m7g-2xl-a', provider: 'aws', region: base.region, zone: base.zone, type: base.type, usd: 0.14, status: 'known' as const,
        evictionsPerDay: 0, coldStartP50Min: 12, lostHours: 0, usefulHourUsd: 0.15 };
      const pair = policy.offers.filter(o => o.id === 'aws-spot-m7g-2xl-a' || o.id === 'aws-spot-r7g-2xl-a');
      const measured = rankOffers({ ...policy, offers: pair }, { prices: { 'aws-spot-m7g-2xl-a': 0.14, 'aws-spot-r7g-2xl-a': 0.16 }, onDemand: { 'm7g.2xlarge': 0.40, 'r7g.2xlarge': 0.50 },
        hold: null, spentUsd: 0, values: { 'aws-spot-m7g-2xl-a': history }, deskSlots: offerDeskSlots(pair, NOW) });
      if (measured.usable[0]?.offer.id !== 'aws-spot-r7g-2xl-a') {
        return { ok: false, reason: 'expected the slot price before the history', diff: JSON.stringify(measured) };
      }
      // Case 7: an old, dearer measurement does not push back the machine that is cheaper per slot today.
      const stale = rankOffers({ ...policy, offers: pair }, { prices: { 'aws-spot-m7g-2xl-a': 0.14, 'aws-spot-r7g-2xl-a': 0.16 }, onDemand: { 'm7g.2xlarge': 0.40, 'r7g.2xlarge': 0.50 },
        hold: null, spentUsd: 0, values: { 'aws-spot-r7g-2xl-a': { ...history, id: 'aws-spot-r7g-2xl-a', usefulHourUsd: 0.90 } }, deskSlots: offerDeskSlots(pair, NOW) });
      if (stale.usable[0]?.offer.id !== 'aws-spot-r7g-2xl-a') {
        return { ok: false, reason: 'expected the current quote to decide', diff: JSON.stringify(stale) };
      }

      ctx.recorder.event('spot.rank-by-desk-slot', {
        slotMap,
        sixtyFirst: sixtyCheaperPerSlot.launches[0],
        thirtyFirst: thirtyCheaperPerSlot.launches[0],
        onlyZeroLaunches: onlyZeroInStock.launches,
        nonDeskFirst: nonDesk.launches[0],
        nonDeskStage: nonDesk.stages[0],
      });
      return { ok: true };
    },
  },
];
