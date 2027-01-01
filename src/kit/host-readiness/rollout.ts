import type { HostFact } from '../resource-facts/types.js';
import type { OnboardDone } from '../onboard-done/index.js';
import { opsNumber } from '../ops-values/reader.js';
import { lifecycleBlocks, type ReadinessContract } from './contract.js';
import { hostKindOf, readinessCurrent, type ReadinessPolicy } from './index.js';

// One cohort per gate refresh. A repeated row, stale probe or retired machine cannot promote a check.
export function rollout(policy: ReadinessPolicy, contract: ReadinessContract, done: OnboardDone | null,
  hosts: readonly HostFact[], now: number, minimum = opsNumber('resource-readiness.yaml#canary.min_hosts')) {
  const live = hosts.flatMap(f => {
    const row = readinessCurrent(f);
    const kind = hostKindOf(f, done);
    if (f.source !== 'ledger' || f.health !== 'healthy' || (f.state && f.state !== 'active')
      || (f.registryHealth && f.registryHealth !== 'ready') || row?.verdict !== 'ready' || !row.passed
      || !(Date.parse(row.at) <= now) || !contract.lifecycle?.has(kind)
      || lifecycleBlocks(kind, row, f.registryHealth, contract, now)) return [];
    return [{ host: f.host, kind, passed: row.passed }];
  });
  const info: string[] = [];
  function filter<T extends string>(scope: string, ids: Iterable<T>, machine = false): T[] {
    return [...ids].filter(id => {
      // Mirror is a launch precondition, not a new capability to shadow: without it
      // the remote push fails before any gate work runs, including during canary bootstrap.
      if (id === 'server_bun' && scope === 'required') return true;
      if (id === 'gate_mirror' && ['cheap-check', 'pregate', 'full-gate', 'tsc', 'test-run', 'spot-shard'].includes(scope)) return true;
      if (contract.established?.[scope]?.includes(id)) return true;
      const count = new Set(live.filter(h => (!machine || h.kind === scope) && h.passed.includes(id)).map(h => h.host)).size;
      if (count >= minimum) return true;
      info.push(`Readiness info: ${scope}.${id} observed on ${count}/${minimum} live hosts`);
      return false;
    });
  }
  const lanes = new Map([...contract.lanes].map(([lane, ids]) => [lane, new Set(filter(lane, ids))]));
  const roles = Object.fromEntries(Object.entries(contract.roles).map(([role, ids]) => [role, filter('role.' + role, ids)]));
  const promoted = new Map([...contract.hostChecks ?? []].map(([kind, ids]) => [kind, filter(kind, ids, true)]));
  // A new placement binding needs joint evidence for its runtime, even for previously known probes.
  const placement = contract.placement && { ...contract.placement, actions: { ...contract.placement.actions } };
  for (const [action, profile] of Object.entries(placement?.actions ?? {})) {
    const previous = contract.established?.['action.' + action]?.[0];
    if (previous === profile.runtime) continue;
    const needs = [...contract.lanes.get(profile.runtime) ?? []];
    const count = new Set(live.filter(h => needs.length && needs.every(id => h.passed.includes(id))).map(h => h.host)).size;
    if (count >= minimum) continue;
    info.push(`Placement info: ${action}.${profile.runtime} observed on ${count}/${minimum} live hosts`);
    // An empty runtime adds no requirement beyond the caller's normal route.
    placement!.actions[action] = { ...profile, runtime: previous ?? '' };
  }
  const required = new Set(filter('required', policy.required));
  return { policy: { ...policy, required, roleChecks: roles }, contract: { ...contract, lanes, roles, promoted, placement }, done, info };
}
