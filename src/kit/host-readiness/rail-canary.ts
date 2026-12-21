import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { opsNumber } from '../ops-values/reader.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { eligibility, isRoutePurpose, ROUTE_PURPOSES } from '../resource-facts/route.js';
import type { HostFact } from '../resource-facts/types.js';
import { hostKindOf, liveReadinessGate, readinessBlocks, readinessCurrent } from './index.js';

type Counts = Record<string, number>;

// This export runs from both the installed package and the candidate checkout.
export function laneCounts(hosts: readonly HostFact[], now: number, gate = liveReadinessGate(now, hosts)): Counts {
  if (!gate.policy || !gate.contract) throw Error('Readiness policy unavailable');
  const lanes = new Set([...ROUTE_PURPOSES, ...gate.contract.lanes.keys()]);
  const counts: Counts = {};
  for (const lane of lanes) {
    const admitted = hosts.filter(f => isRoutePurpose(lane)
      ? eligibility(f, lane, undefined, gate, now).ok
      : readinessCurrent(f)?.verdict === 'ready' && f.health === 'healthy'
        && (lane !== 'spot-hand' || hostKindOf(f, gate.done) === 'spot-vm')
        && (lane !== 'release-prepare' || eligibility(f, 'full-gate', undefined, gate, now).ok)
        && !readinessBlocks(f, lane, gate.policy, gate.done, gate.contract, now));
    counts[lane] = new Set(admitted.map(f => f.host)).size;
  }
  for (const [name, profile] of Object.entries(gate.contract.placement?.actions ?? {})) {
    const route = gate.contract.established?.['action.' + name]?.[0];
    if (!isRoutePurpose(route)) continue;
    const admitted = hosts.filter(f => eligibility(f, route, undefined, gate, now).ok
      && !readinessBlocks(f, profile.runtime, gate.policy, gate.done, gate.contract, now));
    counts['action.' + name] = new Set(admitted.map(f => f.host)).size;
  }
  return counts;
}

export function regressions(before: Counts, after: Counts, limit = opsNumber('resource-readiness.yaml#canary.max_drop_percent')) {
  return Object.entries(before).flatMap(([lane, prior]) => {
    const next = after[lane] ?? 0;
    if (!Number.isSafeInteger(next) || next < 0) throw Error(`Invalid eligible count for ${lane}`);
    return prior > 0 && (next === 0 || (prior - next) * 100 > prior * limit) ? [`${lane} ${prior} -> ${next}`] : [];
  });
}

export async function railCanary(checkout: string, head: string, root?: string, snapshot?: readonly HostFact[]) {
  let reason: string;
  let evidence = '';
  try {
    const hosts = snapshot ?? resourceFacts({ fresh: true }).hosts;
    // Standalone developer installs have no world ledger. A controller holding the rail lock must measure.
    if (!hosts.some(h => h.source === 'ledger')) {
      if (process.env.ELANOUS_RAIL_LOCK_HELD !== '1') return null;
      throw Error('No live world ledger hosts');
    }
    const now = Date.now();
    const before = laneCounts(hosts, now);
    const url = pathToFileURL(join(checkout, 'src/kit/host-readiness/rail-canary.ts'));
    const candidate: typeof import('./rail-canary.js') = await import(url.href);
    const after = candidate.laneCounts(hosts, now);
    evidence = JSON.stringify({ before, after });
    const drops = regressions(before, after);
    if (!drops.length) return null;
    reason = drops.join(', ');
  } catch (error) { reason = `measurement failed: ${String(error)}`; }
  const message = `Rail install refused by readiness canary: ${reason}`;
  const { submitFailure } = await import('../failure-inbox/index.js');
  await submitFailure(message, { kind: 'loop', by: 'WATCH', ref: 'rail-install', head, evidence }, root);
  return message;
}
