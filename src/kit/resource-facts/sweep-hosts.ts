import type { HostFact } from './types.js';

/** Pure: the hosts the guardian pulse probes — every host the facts know that is not the HQ: each unpaid (capacity) host,
 *  whatever its health (an unhealthy or reserved one must be able to come back by itself — CLOUD-HQ-FORMAL: no office host
 *  list), then every paid VM the facts approve and do not reserve (VM-ROLES 12-02 · 대표 «부하 분산을 위해서 vm 에 역할을
 *  나눠주세요»: an approved VM with no load row counted «unmeasured → 1 slot»). A reserved VM (standby · stopped) is not
 *  probed: no ssh timeout per pulse. The HQ host is never added (it is probed locally by whoever needs it). */
export function pulseProbeHosts(facts: ReadonlyArray<Pick<HostFact, 'host' | 'paid' | 'paidApproved' | 'health' | 'hq'>>): string[] {
  const capacity = facts.filter(f => !f.paid && !f.hq).map(f => f.host);
  const vms = facts.filter(f => f.paid && f.paidApproved && f.health !== 'reserved' && !f.hq).map(f => f.host);
  return [...new Set([...capacity, ...vms])];
}

/** Pure: every active registry host needs a sanitize and hand-disk pass, including paid VMs and reserved hosts.
 *  The caller uses resourceFacts().hosts, which excludes retired rows. */
export function sanitizeHosts(facts: ReadonlyArray<Pick<HostFact, 'host' | 'paid' | 'hq'>>): string[] {
  return [...new Set(facts.map(f => f.host))];
}

/** GUARDIAN-PULSE-BUDGET (12-06 13:2x · the pulse timed out 6× in a row): pure — the hosts a per-host ssh sweep (reap ps ⊕ registry ·
 *  hand-disk) may touch this pulse. A host this pulse's probe found unreachable (tailnet offline · ssh refused · probe timeout) is
 *  skipped: 13 retired spot rows answered nothing and cost ConnectTimeout × 3 sweeps each (218 s of a 600 s budget). A host the
 *  probe did not cover keeps its turn (the probe set is narrower than the sanitize set — HQ · local). The next pulse re-probes. */
export function reachableForSweep(hosts: readonly string[], probes: ReadonlyArray<{ readonly host: string; readonly reachable: boolean }> | null): { hosts: string[]; skipped: string[] } {
  if (!probes) return { hosts: [...hosts], skipped: [] };
  const down = new Set(probes.filter(p => !p.reachable).map(p => p.host));
  return { hosts: hosts.filter(h => !down.has(h)), skipped: hosts.filter(h => down.has(h)) };
}
