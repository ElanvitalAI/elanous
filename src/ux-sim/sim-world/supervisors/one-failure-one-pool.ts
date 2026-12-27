// ONE-FAILURE-ONE-POOL — One failed spot closes its own pool, not every machine of its kind
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, prepId, saveFleet, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const T0 = new Date('2026-12-23T09:00:00Z');
const FAILURE_BACKOFF_MIN = 20;
const STOP_FAILURES = 2;
const STOP_HOLD_H = 6;
const KNOWN_GOOD_H = 24;

const OFFER_IDS = [
  'aws-spot-r8g-2xl-a',
  'aws-spot-r8g-2xl-b',
  'aws-spot-m7g-2xl-a',
  'gcp-spot-n2d-16-b',
] as const;

const PRICES: Record<string, number> = {
  'aws-spot-r8g-2xl-a': 0.18,
  'aws-spot-r8g-2xl-b': 0.20,
  'aws-spot-m7g-2xl-a': 0.21,
};

const RATES = [
  'vm\tm7g.2xlarge\tap-northeast-2\tlinux\t0.48',
  'vm-spot\tn2d-standard-16\tasia-northeast3\tlinux\t0.2222',
].join('\n') + '\n';

const before = (min: number, from = T0) => new Date(+from - min * 60_000).toISOString();
const noLogin = (user: string) =>
  `onboard sanitize exit 1: source_tree_fresh: Cloning into '/home/${user}/source/elanous-agent'...\nfatal: could not read Username for 'https://github.com'`;

const failedWorker = (
  offerId: string,
  type: string,
  zone: string,
  i: number,
  minAgo: number,
  why: string,
): SpotWorker => ({
  host: `spot-aws-sim-${i}`,
  offerId,
  provider: 'aws',
  market: 'spot',
  region: 'ap-northeast-2',
  zone,
  type,
  imageFamily: 'golden-aws',
  prepId: prepId(),
  instanceId: null,
  publicIp: null,
  tailnetIp: null,
  hourlyUsd: 0.18,
  state: 'failed',
  launchedAt: before(minAgo + 3),
  stateAt: before(minAgo),
  failureAt: before(minAgo),
  endedAt: before(minAgo),
  costUsd: 0,
  why,
} as SpotWorker);

const readyWorker = (readyMinAgo: number): SpotWorker => ({
  host: 'spot-aws-good-0',
  offerId: 'aws-spot-r8g-2xl-a',
  provider: 'aws',
  market: 'spot',
  region: 'ap-northeast-2',
  zone: 'ap-northeast-2a',
  type: 'r8g.2xlarge',
  imageFamily: 'golden-aws',
  prepId: prepId(),
  instanceId: 'i-good0000',
  publicIp: null,
  tailnetIp: '100.64.0.10',
  hourlyUsd: 0.18,
  state: 'ready',
  launchedAt: before(readyMinAgo + 10),
  stateAt: before(readyMinAgo),
  readyAt: before(readyMinAgo),
  costUsd: 0.1,
} as SpotWorker);

async function withSpotWorld<T>(
  ctx: SimWorldScenarioContext,
  name: string,
  workers: SpotWorker[],
  fn: (w: ReturnType<typeof spotWorld>) => Promise<T>,
  offerIds: readonly string[] = OFFER_IDS,
): Promise<T> {
  const root = join(ctx.universeRoot, name);
  const w = spotWorld(root, {
    now: T0,
    offerIds,
    prices: PRICES,
    rates: RATES,
    stageSlots: () => ({ stages: { ratchet: { queueDepth: 10 } } }),
  });
  try {
    w.setPressure(false);
    saveFleet(w.deps(), { ...emptyFleet(), workers });
    return await fn(w);
  } finally {
    w.restoreEnv();
    rmSync(root, { recursive: true, force: true });
  }
}

const roundEvents = (w: ReturnType<typeof spotWorld>, startIdx: number) => w.events().slice(startIdx);
const launchesIn = (events: Array<Record<string, unknown>>) =>
  events.filter((e) => e.kind === 'launch').map((e) => String(e.offer));
const skipsIn = (events: Array<Record<string, unknown>>) =>
  events.filter((e) => e.kind === 'offer-skip').map((e) => ({ id: String(e.id), why: String(e.why) }));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ONE-FAILURE-ONE-POOL',
    title: 'One failed spot closes its own pool, not every machine of its kind',
    async run(ctx) {
      const failures: string[] = [];

      // 1. U1 / C1: Known-good kind + 1 failure -> only that pool closes, no incident, same-image other pool launches in same round.
      await withSpotWorld(
        ctx,
        'known-good-one-failure',
        [readyWorker(80), failedWorker('aws-spot-r8g-2xl-a', 'r8g.2xlarge', 'ap-northeast-2a', 1, 1, noLogin('user1'))],
        async (w) => {
          await w.walk('guardian-spot-workers');
          const events = roundEvents(w, 0);
          const launched = launchesIn(events);
          const skips = skipsIn(events);
          const failedPoolSkip = skips.find((s) => s.id === 'aws-spot-r8g-2xl-a');
          if (!failedPoolSkip || failedPoolSkip.why !== `failed launch backoff (${FAILURE_BACKOFF_MIN}분)`) {
            failures.push(`known-good-pool-not-skipped: ${JSON.stringify(skips)}`);
          }
          if (launched.includes('aws-spot-r8g-2xl-a')) {
            failures.push(`closed-pool-launched: ${JSON.stringify(launched)}`);
          }
          if (!launched.some((id) => id === 'aws-spot-r8g-2xl-b' || id === 'aws-spot-m7g-2xl-a')) {
            failures.push(`same-image-other-pool-did-not-launch: launched=${JSON.stringify(launched)} skips=${JSON.stringify(skips)}`);
          }
          if (w.incidents.length !== 0) {
            failures.push(`unexpected-incident-on-single-failure: ${JSON.stringify(w.incidents)}`);
          }
        },
      );

      // 2a. E1: Failure without any ready server stops the entire kind; other kinds keep launching.
      await withSpotWorld(
        ctx,
        'no-ready-server',
        [failedWorker('aws-spot-r8g-2xl-a', 'r8g.2xlarge', 'ap-northeast-2a', 1, 1, noLogin('user1'))],
        async (w) => {
          await w.walk('guardian-spot-workers');
          const events = roundEvents(w, 0);
          const launched = launchesIn(events);
          const skips = skipsIn(events);
          for (const awsId of ['aws-spot-r8g-2xl-a', 'aws-spot-r8g-2xl-b', 'aws-spot-m7g-2xl-a']) {
            if (!skips.some((s) => s.id === awsId && s.why === `failed launch backoff (${FAILURE_BACKOFF_MIN}분)`)) {
              failures.push(`no-ready-kind-not-held(${awsId}): ${JSON.stringify(skips)}`);
            }
          }
          if (launched.some((id) => id.startsWith('aws-'))) {
            failures.push(`no-ready-kind-launched-aws: ${JSON.stringify(launched)}`);
          }
          if (!launched.includes('gcp-spot-n2d-16-b')) {
            failures.push(`no-ready-other-kind-did-not-launch: ${JSON.stringify(launched)}`);
          }
        },
      );

      // 2b. E1: Ready server older than policy known_good_h (24h) also stops the entire kind.
      await withSpotWorld(
        ctx,
        'stale-ready-server',
        [readyWorker(KNOWN_GOOD_H * 60 + 5), failedWorker('aws-spot-r8g-2xl-a', 'r8g.2xlarge', 'ap-northeast-2a', 1, 1, noLogin('user1'))],
        async (w) => {
          await w.walk('guardian-spot-workers');
          const events = roundEvents(w, 0);
          const launched = launchesIn(events);
          if (launched.some((id) => id.startsWith('aws-'))) {
            failures.push(`stale-ready-kind-launched-aws: ${JSON.stringify(launched)}`);
          }
          if (!launched.includes('gcp-spot-n2d-16-b')) {
            failures.push(`stale-ready-other-kind-did-not-launch: ${JSON.stringify(launched)}`);
          }
        },
      );

      // 3. E1: Two consecutive same-reason failures stop even a working kind, record one incident, and other kinds keep launching.
      await withSpotWorld(
        ctx,
        'two-consecutive-failures',
        [
          readyWorker(80),
          failedWorker('aws-spot-r8g-2xl-a', 'r8g.2xlarge', 'ap-northeast-2a', 1, 25, noLogin('user1')),
          failedWorker('aws-spot-r8g-2xl-b', 'r8g.2xlarge', 'ap-northeast-2b', 2, 1, noLogin('user2')),
        ],
        async (w) => {
          await w.walk('guardian-spot-workers');
          const events = roundEvents(w, 0);
          const launched = launchesIn(events);
          const skips = skipsIn(events);
          for (const awsId of ['aws-spot-r8g-2xl-a', 'aws-spot-r8g-2xl-b', 'aws-spot-m7g-2xl-a']) {
            if (!skips.some((s) => s.id === awsId && s.why.startsWith(`stopped: ${STOP_FAILURES} failures in a row`))) {
              failures.push(`two-failures-kind-not-stopped(${awsId}): ${JSON.stringify(skips)}`);
            }
          }
          if (launched.some((id) => id.startsWith('aws-'))) {
            failures.push(`two-failures-launched-aws: ${JSON.stringify(launched)}`);
          }
          if (w.incidents.length !== 1 || !w.incidents[0]!.startsWith('aws/golden-aws spots stopped:')) {
            failures.push(`two-failures-incident-mismatch: ${JSON.stringify(w.incidents)}`);
          }
          if (!launched.includes('gcp-spot-n2d-16-b')) {
            failures.push(`two-failures-other-kind-did-not-launch: ${JSON.stringify(launched)}`);
          }
        },
      );

      // 4. E1: Repeated failures double the wait only once (2 * hold_h = 12h), reopening within twice the policy wait on scene clock.
      await withSpotWorld(
        ctx,
        'double-wait-once-reopen',
        [
          readyWorker(80),
          failedWorker('aws-spot-r8g-2xl-a', 'r8g.2xlarge', 'ap-northeast-2a', 1, 21, noLogin('u1')),
          failedWorker('aws-spot-r8g-2xl-a', 'r8g.2xlarge', 'ap-northeast-2a', 2, 16, noLogin('u2')),
          failedWorker('aws-spot-r8g-2xl-a', 'r8g.2xlarge', 'ap-northeast-2a', 3, 11, noLogin('u3')),
          failedWorker('aws-spot-r8g-2xl-a', 'r8g.2xlarge', 'ap-northeast-2a', 4, 6, noLogin('u4')),
          failedWorker('aws-spot-r8g-2xl-a', 'r8g.2xlarge', 'ap-northeast-2a', 5, 1, noLogin('u5')),
        ],
        async (w) => {
          // At t = 0 (1 min after 5th failure): stopped.
          await w.walk('guardian-spot-workers');
          const r0 = launchesIn(roundEvents(w, 0));
          if (r0.some((id) => id.startsWith('aws-'))) {
            failures.push(`five-failures-t0-launched-aws: ${JSON.stringify(r0)}`);
          }

          // Advance to 11h51m after 5th failure (< 2 * 6h = 12h): still stopped.
          w.tick(11 * 60 + 50);
          const idxBeforeB = w.events().length;
          await w.walk('guardian-spot-workers');
          const rB = launchesIn(roundEvents(w, idxBeforeB));
          if (rB.some((id) => id.startsWith('aws-'))) {
            failures.push(`five-failures-before-2x-launched-aws: ${JSON.stringify(rB)}`);
          }

          // Advance past 2 * hold_h (12h01m after 5th failure): reopened and launches AWS again.
          w.tick(10);
          const idxBeforeC = w.events().length;
          await w.walk('guardian-spot-workers');
          const rC = launchesIn(roundEvents(w, idxBeforeC));
          if (!rC.some((id) => id.startsWith('aws-'))) {
            failures.push(`five-failures-did-not-reopen-within-2x-hold(${2 * STOP_HOLD_H}h): ${JSON.stringify(rC)}`);
          }
        },
        ['aws-spot-r8g-2xl-a'],
      );

      ctx.recorder.event('simkit.metric', {
        tasks: 5,
        completed: failures.length === 0 ? 5 : 5 - failures.length,
        hints: 0,
        calls: 5,
        costUsd: 0,
        timeMs: 1,
      });

      if (failures.length > 0) {
        return simWorldFailure(failures[0]!, failures.join(' | '));
      }
      return { ok: true };
    },
  },
];
