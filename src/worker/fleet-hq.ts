// One snapshot for census discovery, planning and dispatch. A different world name is
// not proof of a different machine: SSH aliases can share any local interface.
import { isIP } from 'node:net';
import { declaredHqHost } from '../hq/declaration.js';
import { spawnTailnetStatus } from '../kit/tailnet-status.js';
import { hqLocalHostName } from '../hq/hq.js';
import { hqHosts } from '../kit/resource-facts/route.js';
import { resolveSshHostIdentity, type HostIdentityResolver } from '../task-orchestrator/surfaces/gate-pod-pool-policy.js';

export type FleetHqIdentity = 'hq' | 'other' | 'unknown';

// A registry short name also matches its local or MagicDNS FQDN. Keep IP literals intact.
export function sameFleetHost(a: string, b: string): boolean {
  const x = a.trim().toLowerCase().replace(/\.$/, '');
  const y = b.trim().toLowerCase().replace(/\.$/, '');
  return !!x && !!y && (x === y || (!isIP(x) && !isIP(y) && (x.split('.')[0] === y || y.split('.')[0] === x)));
}

export function fleetIdentity(hostname: string, worldName: string, hqs: readonly string[], resolve: HostIdentityResolver = resolveSshHostIdentity, tailnetName = '') {
  const cache = new Map<string, string | null>();
  function addresses(host: string) {
    if (!cache.has(host)) {
      try { cache.set(host, resolve(host)); } catch { cache.set(host, null); }
    }
    return cache.get(host)?.split(',').filter(Boolean) ?? [];
  }
  function classify(host: string): FleetHqIdentity {
    if ([hostname, worldName, tailnetName].some(name => sameFleetHost(name, host))) return 'hq';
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
    remote: (host: string) => !hqs.some(hq => sameFleetHost(hq, host)) && classify(host) === 'other',
  };
}

export function liveFleetIdentity(hostname: string) {
  let worldName = '';
  let hqs: string[] = [];
  try { worldName = hqLocalHostName(); } catch { /* SSH can still identify this machine */ }
  try { hqs = hqHosts(); } catch { /* fall back to the local declaration */ }
  if (!hqs.length) {
    const declared = declaredHqHost();
    if (declared) hqs = [declared];
  }
  let tailnetName = '';
  if (hqs.length && !hqs.some(hq => sameFleetHost(hostname, hq) || sameFleetHost(worldName, hq))) {
    try {
      const self = JSON.parse(spawnTailnetStatus().stdout)?.Self;
      if (typeof self?.DNSName === 'string') tailnetName = self.DNSName;
    } catch { /* SSH aliases can still identify HQ */ }
  }
  return fleetIdentity(hostname, worldName, hqs, resolveSshHostIdentity, tailnetName);
}

export async function batchCensus(identity: ReturnType<typeof fleetIdentity>, read: () => Promise<Record<string, { idle: number; working: number }>>) {
  if (identity.hqIdentity !== 'hq') return {};
  try {
    return Object.fromEntries(Object.entries(await read()).filter(([host]) => identity.remote(host)));
  } catch { return {}; } // placement refuses without a verified remote
}
