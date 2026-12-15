import { batchSlots, liveBatchHost, loadFleetBatchPolicy, placeRemoteBatch, type BatchHost, type FleetBatchPolicy } from '../worker/fleet-batch.js';
import { liveFleetIdentity, unknownHq, type FleetHqIdentity } from '../worker/fleet-hq.js';
import { liveWorkerCensus } from '../worker/census.js';
import type { WorkerFleet } from '../worker/fleet.js';
import type { RunLedgerEntry } from '../self-implement/run-ledger.js';

export async function submitAskFleet(input: {
  fleet: Pick<WorkerFleet, 'spawn'>; runId: string; goal: string; host: string; why: string;
  base?: string; seat?: string; correlation?: string; append: (entry: RunLedgerEntry) => void;
}) {
  const result = await input.fleet.spawn({ target: 'child-harness', owner: input.seat ?? 'harness-ask', goal: input.goal,
    params: { askRunId: input.runId, askHost: input.host, ...(input.base !== undefined ? { base: input.base } : {}),
      ...(input.seat !== undefined ? { seat: input.seat } : {}), ...(input.correlation !== undefined ? { correlation: input.correlation } : {}) } });
  input.append({ runId: input.runId, event: result.ok ? 'fleet-submitted' : 'fleet-refused',
    data: { substrate: 'fleet', host: input.host, hostStatus: 'planned', why: input.why,
      ...(input.correlation !== undefined ? { correlation: input.correlation } : {}),
      ...(result.ok ? { workerId: result.workerId } : { reason: result.refused, next: 'check fleet conductor and retry' }) } });
  return result;
}

/** A plan with no host is a refused run: one `fleet-refused` row (reason · next action) under a fresh run id — never a silent
 *  local fallback, and the operator can find it by run id like any submitted ask. */
export function recordAskFleetRefusal(input: { runId: string; why: string; correlation?: string; append: (entry: RunLedgerEntry) => void }): void {
  input.append({ runId: input.runId, event: 'fleet-refused', data: { substrate: 'fleet', host: null, reason: input.why, next: 'check worker census and retry',
    ...(input.correlation !== undefined ? { correlation: input.correlation } : {}) } });
}

export interface AskFleetPlanInput {
  readonly requested: 'local' | 'pod' | 'fleet';
  readonly host: BatchHost;
  readonly hqIdentity?: FleetHqIdentity;
  readonly hqHost: string | null;
  readonly byHost: Readonly<Record<string, { readonly idle: number; readonly working: number }>>;
  readonly policy: FleetBatchPolicy;
  /** The only hosts the fleet conductor places an ask goal on: its placement-purpose hosts minus preemptible ones (the same facts
   *  `nodePlace` reads). A census host outside this set is never planned — `nodePlace` would refuse it; an empty set refuses every
   *  host. null = the facts could not be read (no filter; `nodePlace` still refuses an unplaceable host with a run-ledger row). */
  readonly routable?: ReadonlySet<string> | null;
}

export type AskFleetPlan =
  | { readonly substrate: 'local' | 'pod' }
  | { readonly substrate: 'fleet'; readonly host: string | null; readonly why: string };

export async function liveAskFleetPlan(requested: 'local' | 'pod' | 'fleet'): Promise<AskFleetPlan> {
  if (requested === 'pod') return { substrate: 'pod' };
  const host = liveBatchHost();
  const identity = liveFleetIdentity(host.hostname);
  const common = { requested, host, hqHost: identity.hqHost, hqIdentity: identity.hqIdentity, policy: loadFleetBatchPolicy() };
  const initial = planAskFleet({ ...common, byHost: {} });
  if (initial.substrate !== 'fleet' || (requested === 'local' && identity.hqIdentity === 'unknown')) return initial;
  const census = await liveWorkerCensus();
  const byHost = requested === 'fleet' ? census.kpi.byHost : Object.fromEntries(Object.entries(census.kpi.byHost).filter(([name]) => identity.remote(name)));
  return planAskFleet({ ...common, byHost, routable: liveConductorRoutableHosts() });
}

/** The conductor's placement hosts (resource-facts route purpose) minus preemptible ones · null = the facts could not be read. */
export function liveConductorRoutableHosts(): ReadonlySet<string> | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { loadFleetConductorPolicy } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
    const purpose = loadFleetConductorPolicy().placement.purpose;
    // an empty list is a fact (the conductor places nowhere → the plan refuses), not «unknown»; only a failed read is null
    const placeable = rf.isRoutePurpose(purpose) ? rf.hostsFor(purpose).map(shortName) : [];
    const spot = new Set(rf.resourceFacts().hosts.filter(h => h.preemptible === true).map(h => shortName(h.host)));
    return new Set(placeable.filter(h => !spot.has(h)));
  } catch { return null; }
}
const shortName = (host: string): string => host.trim().toLowerCase().split('.')[0]!;

export function planAskFleet(input: AskFleetPlanInput): AskFleetPlan {
  if (input.requested === 'pod') return { substrate: 'pod' };
  const short = (host: string) => host.trim().toLowerCase().split('.')[0];
  if (input.requested === 'local' && input.policy.refuseLocalOnHq && (input.hqIdentity ?? 'unknown') === 'unknown') return { substrate: 'fleet', host: null, why: unknownHq };
  const slots = batchSlots(input.host, input.policy);
  const overflow = input.requested === 'local' && input.policy.refuseLocalOnHq && input.hqIdentity === 'hq' && slots.slots === 0;
  if (input.requested === 'local' && !overflow) return { substrate: 'local' };
  const remoteHosts = Object.fromEntries(Object.entries(input.byHost).filter(([name]) => (!input.hqHost || short(name) !== short(input.hqHost))
    && (!input.routable || input.routable.has(short(name)))));
  const placement = placeRemoteBatch(short(input.host.hostname), input.host.hostname, remoteHosts);
  const reason = overflow ? `HQ ${slots.limitedBy}: 0 slots` : 'explicit fleet';
  if (placement.mode !== 'placed') return { substrate: 'fleet', host: null,
    why: `${reason} · ${overflow && placement.mode === 'refused' ? placement.reason : (input.routable ? 'worker census names no conductor-routable non-preemptible host' : 'worker census names no other host')} · check worker census and retry` };
  return { substrate: 'fleet', host: placement.host, why: overflow ? `${reason} · ${placement.reason}` : `${reason} · remote candidate ${placement.host} (worker census)` };
}
