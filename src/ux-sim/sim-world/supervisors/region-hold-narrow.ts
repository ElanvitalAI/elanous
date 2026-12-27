// REGION-HOLD-NARROW — The operating-value ledger decides when a spot region is closed.
// Drives the shipped guardian-spot-workers graph (`spotWorld.walk('guardian-spot-workers')`) against fake cloud/machine devices
// in ctx.universeRoot, with only the Seoul spot preemption events synthesized. Expected numbers are literals from the promise
// (2 pools open · 4 pools close Seoul for 20 min · ledger changes re-evaluated at both boundaries).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { emptyFleet, type SpotFleet, type SpotPreemption, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RECLAIM_AT = '2026-12-23T07:00:00Z';
const SEOUL_POOLS = [
  { id: 'aws-spot-r8g-2xl-a', type: 'r8g.2xlarge', zone: 'ap-northeast-2a' },
  { id: 'aws-spot-r8g-2xl-b', type: 'r8g.2xlarge', zone: 'ap-northeast-2b' },
  { id: 'aws-spot-r8g-2xl-c', type: 'r8g.2xlarge', zone: 'ap-northeast-2c' },
  { id: 'aws-spot-r7g-2xl-d', type: 'r7g.2xlarge', zone: 'ap-northeast-2d' },
  { id: 'aws-spot-m7g-2xl-a', type: 'm7g.2xlarge', zone: 'ap-northeast-2a' },
] as const;
const SEOUL_OFFER_IDS = SEOUL_POOLS.map(p => p.id);
const EXTRA_RATES = [
  'vm\tr7g.2xlarge\tap-northeast-2\tlinux\t0.504',
  'vm\tm7g.2xlarge\tap-northeast-2\tlinux\t0.408',
].join('\n');

function writePreemptedFleet(root: string, pools: number): void {
  const workers: SpotWorker[] = SEOUL_POOLS.slice(0, pools).map((p, i) => ({
    host: `spot-seoul-${i}`,
    offerId: p.id,
    provider: 'aws',
    market: 'spot',
    region: 'ap-northeast-2',
    zone: p.zone,
    type: p.type,
    instanceId: null,
    publicIp: null,
    tailnetIp: null,
    hourlyUsd: 0.2,
    state: 'gone',
    launchedAt: '2026-12-23T06:00:00Z',
    stateAt: RECLAIM_AT,
  } as SpotWorker));
  const preemptions: SpotPreemption[] = SEOUL_POOLS.slice(0, pools).map((_, i) => ({
    host: `spot-seoul-${i}`,
    t: RECLAIM_AT,
    source: 'seen',
  }));
  const dir = join(root, 'spot-workers');
  mkdirSync(dir, { recursive: true });
  const fleet: SpotFleet = { ...emptyFleet(), workers, preemptions };
  writeFileSync(join(dir, 'fleet.json'), JSON.stringify(fleet));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REGION-HOLD-NARROW',
    title: 'The operating-value ledger decides when a spot region is closed',
    async run(ctx) {
      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      const stateRoot = join(ctx.universeRoot, 'state');
      const atMs = Date.parse(RECLAIM_AT);
      let totalCalls = 0;

      const setLedger = async (key: 'count' | 'hold_min', value: string) => {
        const res = await setOpsValue(
          { key: `guardian-spot-workers.yaml#mass_preemption.${key}`, value, by: 'GUARDIAN', why: 'REGION-HOLD-NARROW' },
          { stateRoot },
        );
        resetOpsValuesMemo();
        return res;
      };

      const evaluateSeoul = async (tag: string, pools: number, elapsedMin: number) => {
        const w = spotWorld(join(ctx.universeRoot, tag), {
          now: new Date(atMs + elapsedMin * 60_000),
          offerIds: SEOUL_OFFER_IDS,
          rates: EXTRA_RATES,
          gateMinutes: 9,
          stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 30 } } } }),
        });
        try {
          writePreemptedFleet(w.root, pools);
          w.setPressure(true);
          resetOpsValuesMemo();
          const path = await w.walk('guardian-spot-workers');
          totalCalls += w.calls.length;
          const seoulLaunched = w.calls.some(c => c.startsWith('launch:') && c.includes(':aws-spot-'));
          return { open: seoulLaunched, path };
        } finally {
          w.restoreEnv();
        }
      };

      try {
        process.env.ELANOUS_STATE_DIR = stateRoot;
        resetOpsValuesMemo();

        const setCount4 = await setLedger('count', '4');
        const setHold20 = await setLedger('hold_min', '20');
        if (!setCount4.ok || !setHold20.ok) {
          return simWorldFailure('ledger rejected mass_preemption keys', JSON.stringify({ setCount4, setHold20 }));
        }

        const twoPools = await evaluateSeoul('r-2pools-1m', 2, 1);
        const threePools = await evaluateSeoul('r-3pools-1m', 3, 1);
        const fourPools = await evaluateSeoul('r-4pools-1m', 4, 1);
        const beforeExpiry = await evaluateSeoul('r-4pools-19m', 4, 19);
        const afterExpiry = await evaluateSeoul('r-4pools-21m', 4, 21);

        const setCount5 = await setLedger('count', '5');
        if (!setCount5.ok) return simWorldFailure('ledger rejected count=5', JSON.stringify(setCount5));
        const fourPoolsCount5 = await evaluateSeoul('r-4pools-count5-1m', 4, 1);

        const restoreCount4 = await setLedger('count', '4');
        const setHold30 = await setLedger('hold_min', '30');
        if (!restoreCount4.ok || !setHold30.ok) {
          return simWorldFailure('ledger rejected count=4 or hold_min=30', JSON.stringify({ restoreCount4, setHold30 }));
        }
        const afterExpiryHold30 = await evaluateSeoul('r-4pools-hold30-21m', 4, 21);

        const checks = {
          twoPoolsOpen: twoPools.open === true,
          threePoolsOpen: threePools.open === true,
          fourPoolsClosed: fourPools.open === false,
          before20mClosed: beforeExpiry.open === false,
          after20mOpen: afterExpiry.open === true,
          ledgerCount5Reopens4Pools: fourPoolsCount5.open === true,
          ledgerHold30ClosesAt21m: afterExpiryHold30.open === false,
        };
        const passed = Object.values(checks).filter(Boolean).length;
        ctx.recorder.event('region-hold-narrow', {
          checks,
          observed: {
            twoPools: twoPools.open,
            threePools: threePools.open,
            fourPools: fourPools.open,
            beforeExpiry: beforeExpiry.open,
            afterExpiry: afterExpiry.open,
            fourPoolsCount5: fourPoolsCount5.open,
            afterExpiryHold30: afterExpiryHold30.open,
          },
        });
        ctx.recorder.event('simkit.metric', {
          tasks: Object.keys(checks).length,
          completed: passed,
          hints: 0,
          calls: totalCalls,
          costUsd: 0,
          timeMs: 0,
        });

        const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
        if (failed.length > 0) {
          return simWorldFailure(`region-hold-narrow checks failed: ${failed.join(', ')}`, JSON.stringify(checks));
        }
        return { ok: true };
      } finally {
        resetOpsValuesMemo();
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
      }
    },
  },
];
