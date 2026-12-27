// SIM-WORLD alloc-budget · ALLOC-TRAFFIC-HOST-LIVENESS (RELEASE-TRAFFIC-HOST-LIVENESS · 0.4.5):
//   Verifies local-first fallback ordering (retryHosts: localFirst -> localSecond -> localThird)
//   when the paid absorb host is offline for 2 days, including fallthrough to the third local host
//   when the second local host is unhealthy, and re-admission upon recovery.
//   Deterministic across seeds 1..5 and `--engine both`.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import {
  assessHostLiveness,
  rankLocalFallbackHosts,
  trafficHostsOf,
  trafficTick,
} from '../../../res-graphs/release-traffic.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface AllocTrafficLivenessUniverse {
  readonly root: string;
}

export const simWorldDevices: readonly SimWorldDeviceDef<AllocTrafficLivenessUniverse>[] = [{
  id: 'ALLOC-TRAFFIC-LIVENESS-UNIVERSE',
  title: 'isolated alloc-budget release-traffic host liveness + local fallback order universe',
  create: (ctx) => {
    const root = join(ctx.universeRoot, `alloc-traffic-liveness-${ctx.engine}-s${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    return { root };
  },
}];

async function runAllocTrafficHostLiveness(
  ctx: SimWorldScenarioContext,
): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  const env = ctx.device<AllocTrafficLivenessUniverse>('ALLOC-TRAFFIC-LIVENESS-UNIVERSE');
  const [localFirst, localSecond, localThird] = ['local-a', 'local-b', 'local-c'];
  const absorbHost = DEFAULT_HOSTS.find((h) => h.paid)!.host;
  // HOSTS-FROM-REGISTRY-TAGS: the pair the registry would tag role:release-host / role:release-absorb.
  const trafficHosts = trafficHostsOf(localFirst!, absorbHost);
  const reserveAbsorbTarget = 5;
  const now = new Date(Date.UTC(2026, 11, 1, 15, ctx.seed * 3, 0));

  // Case A: paid absorb host offline 2d + localSecond unhealthy -> local fallback falls through to localThird
  const factsSecondDown = resolveFacts({
    now,
    actors: null,
    ledger: null,
    policy: {
      retryHosts: ['local-a', 'local-b', 'local-c'],
      hosts: {
        [localFirst!]: { health: 'healthy', roles: ['test', 'gate', 'review', 'hand'] },
        [localSecond!]: { health: 'unhealthy', note: 'maintenance', roles: ['test', 'gate', 'review', 'hand'] },
        [localThird!]: { health: 'healthy', roles: ['gate', 'review', 'hand'] },
        [absorbHost]: { health: 'unhealthy', note: 'tailscale offline 2d', paid: true, paidApproved: true, roles: ['test', 'gate', 'burst'] },
      },
    },
  });

  const liveCheck = assessHostLiveness(absorbHost, factsSecondDown, (h) => h !== absorbHost);
  const localOrder = rankLocalFallbackHosts(factsSecondDown, (h) => h !== absorbHost);
  if (liveCheck.live || localOrder.slice(0, 2).join(',') !== [localFirst, localThird].join(',')) {
    return { ok: false, reason: 'local fallback ranking with second local unhealthy mismatch', diff: JSON.stringify({ liveCheck, localOrder }) };
  }

  const slots: Record<string, number> = {
    [localFirst!]: 5,
    [localSecond!]: 2,
    [localThird!]: 1,
    [absorbHost]: 3,
  };
  let absorbRecovered = false;
  const runTick = () => trafficTick({
    hosts: () => trafficHosts,
    root: env.root,
    live: true,
    now: () => now,
    facts: () => ({
      'release.version': `0.4.5-alloc-s${ctx.seed}`,
      'release.cutAt': new Date(now.getTime() + 60 * 60_000).toISOString(),
      'release.publishAt': new Date(now.getTime() + 150 * 60_000).toISOString(),
      'release.rehearsalAt': new Date(now.getTime() + 5 * 60_000).toISOString(),
      'release.published': false,
      [`res.lease.${absorbHost}.live`]: absorbRecovered,
    }),
    hostFacts: () => (absorbRecovered
      ? resolveFacts({
        now,
        actors: null,
        ledger: null,
        policy: {
          retryHosts: ['local-a', 'local-b', 'local-c'],
          hosts: {
            [localFirst!]: { health: 'healthy', roles: ['test', 'gate', 'review', 'hand'] },
            [localSecond!]: { health: 'healthy', roles: ['test', 'gate', 'review', 'hand'] },
            [localThird!]: { health: 'healthy', roles: ['gate', 'review', 'hand'] },
            [absorbHost]: { health: 'healthy', paid: true, paidApproved: true, roles: ['test', 'gate', 'burst'] },
          },
        },
      })
      : factsSecondDown),
    getSlots: (h) => slots[h] ?? null,
    setSlots: (h, n) => { slots[h] = n; return true; },
    hostUp: (h) => (h === absorbHost ? absorbRecovered : true),
    hostLoad: () => 0,
    requestCapacity: () => `ok: local ${localThird}`,
    updateAll: () => true,
    card: () => {},
    owner: () => 'OP',
  });

  const slotOf = (host: string): number | undefined => slots[host];
  const tOffline = runTick();
  if (tOffline.outcome !== 'ok' || slotOf(absorbHost) !== 0 || slots[localThird!] !== reserveAbsorbTarget || tOffline.fallbackHost !== localThird) {
    return { ok: false, reason: 'alloc fallback to third local host failed', diff: JSON.stringify({ tOffline, slots }) };
  }

  // Case B: absorb host recovers -> returns as candidate and localThird restores to baseline 1
  absorbRecovered = true;
  const tRecovered = runTick();
  if (tRecovered.outcome !== 'ok' || slotOf(absorbHost) !== reserveAbsorbTarget || slots[localThird!] !== 1 || tRecovered.fallbackHost !== null) {
    return { ok: false, reason: 'alloc recovery failed to restore localThird or re-admit absorb host', diff: JSON.stringify({ tRecovered, slots }) };
  }

  ctx.recorder.event('alloc-budget:release-traffic-host-liveness', {
    seed: ctx.seed,
    engine: ctx.engine,
    offlineSlots: 0,
    fallbackHost: tOffline.fallbackHost,
    recoveredSlots: slots[absorbHost],
    restoredFallbackSlots: slots[localThird!],
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ALLOC-TRAFFIC-HOST-LIVENESS',
    title: 'alloc-budget release-traffic host liveness: offline paid host gets 0 slots, local fallback cascades across healthy retryHosts, recovery restores',
    devices: ['ALLOC-TRAFFIC-LIVENESS-UNIVERSE'],
    run: runAllocTrafficHostLiveness,
  },
];
