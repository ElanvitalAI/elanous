// SIM-WORLD guardian · GRD-TRAFFIC-HOST-LIVENESS (RELEASE-TRAFFIC-HOST-LIVENESS · 0.4.5):
//   Guardian lease-officer host liveness facts drive release-traffic reserve:
//   1. Paid absorb host offline 2 days (unhealthy in guardian host facts) -> reserve sets offline host slots = 0,
//      local fallback selected strictly in retryHosts order (local first) -> 1 local fallback host absorbs capacity.
//   2. Paid absorb host recovers (healthy + paidApproved) -> becomes candidate again, converges back to reserve slots,
//      and temporary local fallback restores to its baseline.
//   3. Publish restores all slots cleanly with undo audit rows.
//   Deterministic across seeds 1..5 and `--engine both`.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_HOSTS, DEFAULT_RETRY_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import type { ResourceFacts } from '../../../kit/resource-facts/types.js';
import { readAudit, trafficHostsOf, trafficTick } from '../../../res-graphs/release-traffic.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface GuardianTrafficLivenessUniverse {
  readonly root: string;
}

export const simWorldDevices: readonly SimWorldDeviceDef<GuardianTrafficLivenessUniverse>[] = [{
  id: 'GRD-TRAFFIC-LIVENESS-UNIVERSE',
  title: 'isolated release-traffic + guardian host liveness facts universe',
  create: (ctx) => {
    const root = join(ctx.universeRoot, `grd-traffic-liveness-${ctx.engine}-s${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    return { root };
  },
}];

function makeHostFacts(
  now: Date,
  absorbHost: string,
  absorbHealth: 'unhealthy' | 'healthy',
  note: string | null,
  localDown?: string,
): ResourceFacts {
  const [h1, h2, h3] = DEFAULT_RETRY_HOSTS;
  return resolveFacts({
    now,
    actors: null,
    policy: {
      retryHosts: [...DEFAULT_RETRY_HOSTS],
      hosts: {
        [h1!]: { health: localDown === h1 ? 'unhealthy' : 'healthy', roles: ['test', 'gate', 'review', 'hand'] },
        [h2!]: { health: localDown === h2 ? 'unhealthy' : 'healthy', roles: ['test', 'gate', 'review', 'hand'] },
        [h3!]: { health: localDown === h3 ? 'unhealthy' : 'healthy', roles: ['gate', 'review', 'hand'] },
        [absorbHost]: {
          health: absorbHealth,
          paid: true,
          paidApproved: absorbHealth === 'healthy',
          roles: ['test', 'gate', 'burst'],
          ...(note ? { note } : {}),
        },
      },
    },
  });
}

async function runGuardianTrafficHostLiveness(
  ctx: SimWorldScenarioContext,
): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  const env = ctx.device<GuardianTrafficLivenessUniverse>('GRD-TRAFFIC-LIVENESS-UNIVERSE');
  const [localFirst, localSecond, localThird] = DEFAULT_RETRY_HOSTS;
  const absorbHost = DEFAULT_HOSTS.find((h) => h.paid)!.host;
  // HOSTS-FROM-REGISTRY-TAGS: the pair the registry would tag role:release-host / role:release-absorb.
  const trafficHosts = trafficHostsOf(localFirst!, absorbHost);
  const RESERVE = trafficHosts.reserve;
  const reserveAbsorbTarget = RESERVE[absorbHost]!;
  const releaseTarget = RESERVE[localFirst!]!;

  const baseMs = Date.UTC(2026, 11, 1, 14, ctx.seed * 5, 0);
  const cutAt = new Date(baseMs + 90 * 60_000).toISOString();
  const publishAt = new Date(baseMs + 180 * 60_000).toISOString();
  const rehearsalAt = new Date(baseMs + 10 * 60_000).toISOString();
  let clock = new Date(baseMs);

  const slots: Record<string, number> = {
    [localFirst!]: 5,
    [localSecond!]: 2,
    [localThird!]: 2,
    [absorbHost]: 2,
  };
  let published = false;
  let absorbHealth: 'unhealthy' | 'healthy' = 'unhealthy';
  let absorbNote: string | null = 'tailscale offline 2d';
  let absorbUp = false;
  const cards: string[] = [];
  const capAsks: string[] = [];

  const runTick = () => trafficTick({
    hosts: () => trafficHosts,
    root: env.root,
    live: true,
    now: () => clock,
    facts: () => ({
      'release.version': `0.4.5-s${ctx.seed}`,
      'release.cutAt': cutAt,
      'release.publishAt': publishAt,
      'release.rehearsalAt': rehearsalAt,
      'release.published': published,
      [`res.lease.${absorbHost}.live`]: absorbUp,
    }),
    hostFacts: () => makeHostFacts(clock, absorbHost, absorbHealth, absorbNote),
    getSlots: (h) => slots[h] ?? null,
    setSlots: (h, n) => { slots[h] = n; return true; },
    hostUp: (h) => (h === absorbHost ? absorbUp : true),
    requestCapacity: (reason) => { capAsks.push(reason); return `ok: local fallback ${localSecond}`; },
    updateAll: () => true,
    card: (body) => { cards.push(body); },
    owner: () => 'OP',
  });

  const slotOf = (h: string): number | undefined => slots[h];

  // Step 1: paid absorb host offline 2 days -> slots = 0, local fallback = localSecond (order localFirst->localSecond->localThird)
  const t1 = runTick();
  if (t1.outcome !== 'ok'
    || t1.phase !== 'reserve'
    || slotOf(absorbHost) !== 0
    || slotOf(localFirst!) !== releaseTarget
    || slotOf(localSecond!) !== reserveAbsorbTarget
    || t1.fallbackHost !== localSecond
    || !(t1.offlineHosts ?? []).includes(absorbHost)
    || (t1.localFallbackOrder ?? []).slice(0, 3).join(',') !== [localFirst, localSecond, localThird].join(',')) {
    return {
      ok: false,
      reason: 'offline absorb host did not converge to 0 slots with local-first fallback',
      diff: JSON.stringify({ t1, slots }),
    };
  }

  // Step 2: paid absorb host recovers -> becomes candidate again, gets reserve slots, local fallback restores baseline
  clock = new Date(baseMs + 30 * 60_000);
  absorbHealth = 'healthy';
  absorbNote = null;
  absorbUp = true;
  const t2 = runTick();
  if (t2.outcome !== 'ok'
    || t2.phase !== 'reserve'
    || slotOf(absorbHost) !== reserveAbsorbTarget
    || slotOf(localSecond!) !== 2
    || slotOf(localFirst!) !== releaseTarget
    || t2.fallbackHost !== null
    || (t2.offlineHosts ?? []).length !== 0) {
    return {
      ok: false,
      reason: 'recovered absorb host did not return as candidate or restore local fallback',
      diff: JSON.stringify({ t2, slots }),
    };
  }

  // Step 3: publish restores baseline cleanly with undo rows
  clock = new Date(baseMs + 190 * 60_000);
  published = true;
  const t3 = runTick();
  const auditRows = readAudit(env.root);
  if (t3.outcome !== 'ok'
    || t3.phase !== 'restore'
    || slotOf(localFirst!) !== 5
    || slotOf(absorbHost) !== 2
    || slotOf(localSecond!) !== 2
    || auditRows.filter((r) => r.to !== undefined).some((r) => typeof r.undo !== 'string')) {
    return {
      ok: false,
      reason: 'publish restore did not restore baselines cleanly',
      diff: JSON.stringify({ t3, slots, auditCount: auditRows.length }),
    };
  }

  ctx.recorder.event('guardian:release-traffic-host-liveness', {
    seed: ctx.seed,
    engine: ctx.engine,
    offlineSlots: 0,
    fallbackHost: t1.fallbackHost,
    localOrder: t1.localFallbackOrder,
    recoveredSlots: reserveAbsorbTarget,
    cards: cards.length,
    capAsks: capAsks.length,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRD-TRAFFIC-HOST-LIVENESS',
    title: 'release-traffic reserve reads guardian host liveness facts: offline paid host gets 0 slots, local fallback absorbs first, recovery restores candidate',
    devices: ['GRD-TRAFFIC-LIVENESS-UNIVERSE'],
    run: runGuardianTrafficHostLiveness,
  },
];
