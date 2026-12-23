// Observation: skipped host reasons; basis: guardian facts + shared readiness bundles;
// recovery: refresh the same view on the next captain tick. A candidate is probed directly only when an old load would refuse it.
import { batchRemoteRoom } from '../../worker/fleet-batch-remote.js';
import type { BatchRemoteDispatch, BatchRemoteRoom, FleetBatchPolicy } from '../../worker/fleet-batch.js';
import { probeHost } from '../../guardian-agent/hosts.js';
import { bodyReady, liveBrainEvidence, type BrainEvidence } from '../host-readiness/body-ready.js';
import { capabilityView } from '../host-readiness/capability.js';
import { liveReadinessGate } from '../host-readiness/index.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { eligibility } from '../resource-facts/route.js';
import { isSpotFact } from '../resource-facts/spot-fact.js';
import type { ResourceFacts } from '../resource-facts/types.js';

export interface CaptainHostFilter { hosts?: readonly string[]; avoid?: readonly string[]; excludeTags?: readonly string[]; minSpotHosts?: number }
/** A host whose registry row names it for work of hands takes members, also when it runs checks beside them. */
const HAND = 'role:hand';
export function filterCaptainRoom(room: BatchRemoteRoom, facts: Pick<ResourceFacts, 'hosts'>, filter: CaptainHostFilter): BatchRemoteRoom {
  const key = (host: string) => host.toLowerCase().split('.')[0];
  const has = (list: readonly string[] | undefined, host: string) => list?.some(h => key(h) === key(host));
  const skipped = [...room.skipped];
  const entries = Object.entries(room.slots).filter(([host, n]) => {
    const fact = facts.hosts.find(f => key(f.host) === key(host));
    const why = has(filter.avoid, host) ? 'excluded by --avoid'
      : filter.hosts && !has(filter.hosts, host) ? 'outside --hosts'
      : !fact?.tags?.includes(HAND) && fact?.tags?.some(t => filter.excludeTags?.includes(t)) ? 'reserved for pre-land checks' : null;
    if (why) skipped.push(`${host}: ${why}`);
    return !why && n > 0;
  });
  const spots = entries.filter(([h]) => facts.hosts.some(f => key(f.host) === key(h) && isSpotFact(f)));
  const onlySpots = filter.minSpotHosts !== undefined && spots.length >= filter.minSpotHosts;
  if (onlySpots) for (const [h] of entries) if (!spots.some(([s]) => s === h)) skipped.push(`${h}: sufficient spot capacity`);
  return { slots: Object.fromEntries(onlySpots ? spots : entries), skipped };
}

const BODY = { 'fleet-goal': 'subagent', mission: 'mission' } as const;
/** Every host must be able to finish the body (READY-BY-BODY); a spot also needs the bundle its placement profile names. */
export function captainReadyRoom(room: BatchRemoteRoom, facts: Pick<ResourceFacts, 'hosts'>, action: 'fleet-goal' | 'mission', brains: BrainEvidence,
  nowMs = Date.now(), gate = liveReadinessGate(nowMs)): BatchRemoteRoom {
  const slots: Record<string, number> = {};
  const skipped = [...room.skipped];
  const profile = gate.contract?.placement?.actions[action];
  for (const [host, count] of Object.entries(room.slots)) {
    const fact = facts.hosts.find(f => f.host === host);
    let why = !fact || fact.source !== 'ledger' ? 'guardian host fact missing' : null;
    if (fact && !why) {
      const eligible = eligibility(fact, 'ta-launch', undefined, gate, nowMs);
      if (!eligible.ok) why = eligible.why;
      else if (isSpotFact(fact)) {
        const view = capabilityView(fact, nowMs, gate.contract);
        if (!profile?.bundle || !view.bundles.includes(profile.bundle)) why = `${profile?.bundle ?? action}: capabilities missing or stale`;
      }
    }
    if (fact && !why) {
      const ready = bodyReady(fact, BODY[action], brains, nowMs, gate.contract);
      if (!ready.open) why = `${ready.body}: ${ready.why}`;
    }
    if (why) skipped.push(`${host}: ${why}`);
    else if (Number.isSafeInteger(count) && count > 0) slots[host] = count;
  }
  return { slots, skipped };
}

export function liveCaptainRoom(local: string, policy: FleetBatchPolicy, filter?: CaptainHostFilter): BatchRemoteRoom {
  const now = new Date();
  const facts = resourceFacts({ fresh: true, now });
  const room = captainReadyRoom(batchRemoteRoom(local, policy, { facts, now, measure: probeHost }), facts, 'fleet-goal', liveBrainEvidence(now.getTime()), now.getTime());
  return filter ? filterCaptainRoom(room, facts, filter) : room;
}

/** Revalidate immediately before dispatch using the common view, retaining the existing transport and lease watchdog. */
export function guardianCaptainRemote(remote: BatchRemoteDispatch, room: () => BatchRemoteRoom): BatchRemoteDispatch {
  return { ...remote, ready: async (host, signal) => !signal?.aborted && (room().slots[host] ?? 0) > 0 };
}
