// One snapshot for census discovery, planning and dispatch. A different world name is
// not proof of a different machine: SSH aliases can share any local interface.
import { hqLocalHostName } from '../hq/hq.js';
import { hqHosts } from '../kit/resource-facts/route.js';
import { resolveSshHostIdentity, type HostIdentityResolver } from '../task-orchestrator/surfaces/gate-pod-pool-policy.js';

export type FleetHqIdentity = 'hq' | 'other' | 'unknown';
export const unknownHq = 'HQ identity unknown — refuse_local_on_hq requires a verified host';

export function fleetIdentity(hostname: string, worldName: string, hqs: readonly string[], resolve: HostIdentityResolver = resolveSshHostIdentity) {
  const cache = new Map<string, string | null>();
  function addresses(host: string) {
    if (!cache.has(host)) {
      try { cache.set(host, resolve(host)); } catch { cache.set(host, null); }
    }
    return cache.get(host)?.split(',').filter(Boolean) ?? [];
  }
  function classify(host: string): FleetHqIdentity {
    if (worldName && worldName.toLowerCase() === host.toLowerCase()) return 'hq';
    const local = addresses(hostname);
    const target = addresses(host);
    if (!local.length || !target.length) return 'unknown';
    return target.some(ip => local.includes(ip)) ? 'hq' : 'other';
  }
  const states = hqs.map(classify);
  const hqIdentity: FleetHqIdentity = states.includes('hq') ? 'hq'
    : !states.length || states.includes('unknown') ? 'unknown' : 'other';
  return {
    hqIdentity,
    hqHost: hqs[states.indexOf('hq')] ?? hqs[0] ?? null,
    remote: (host: string) => !hqs.includes(host) && classify(host) === 'other',
  };
}

export function liveFleetIdentity(hostname: string) {
  let worldName = '';
  let hqs: string[] = [];
  try { worldName = hqLocalHostName(); } catch { /* SSH can still identify this machine */ }
  try { hqs = hqHosts(); } catch { /* unknown */ }
  return fleetIdentity(hostname, worldName, hqs);
}

export async function batchCensus(identity: ReturnType<typeof fleetIdentity>, read: () => Promise<Record<string, { idle: number; working: number }>>) {
  if (identity.hqIdentity !== 'hq') return {};
  try {
    return Object.fromEntries(Object.entries(await read()).filter(([host]) => identity.remote(host)));
  } catch { return {}; } // placement refuses without a verified remote
}
