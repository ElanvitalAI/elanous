import type { HostFact } from './types.js';

type ProbeFact = Pick<HostFact, 'host' | 'paid' | 'paidApproved' | 'health' | 'hq' | 'tags' | 'state' | 'preemptible'>;

export function fixedVm(f: ProbeFact): boolean {
  return f.paid && !f.preemptible && !!f.tags?.includes('billing:fixed') && !f.tags.includes('billing:spot');
}

/** Only the guardian may extend the normal sweep to held fixed VMs. Other consumers use this list for work. */
export function pulseProbeHosts(facts: readonly ProbeFact[], opts: { readiness?: boolean } = {}): string[] {
  const capacity = facts.filter(f => !f.paid && !f.hq).map(f => f.host);
  const vms = facts.filter(f => f.paid && f.paidApproved && !f.hq && (f.state ?? 'active') === 'active'
    && (f.health !== 'reserved' || (opts.readiness && fixedVm(f)))).map(f => f.host);
  return [...new Set([...capacity, ...vms])];
}

/** Pure: every active registry host needs a sanitize and hand-disk pass, including paid VMs and reserved hosts.
 *  The caller uses resourceFacts().hosts, which excludes retired rows. */
export function sanitizeHosts(facts: ReadonlyArray<Pick<HostFact, 'host' | 'paid' | 'hq' | 'registryHealth'>>): string[] {
  // `standby` in the registry = switched off on purpose: nothing answers there, and each question waits for ssh to give up.
  return [...new Set(facts.filter(f => f.registryHealth !== 'standby').map(f => f.host))];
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
