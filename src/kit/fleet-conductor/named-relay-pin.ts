// UNION-RELAY-BRAINS: a goal that names `hq:<backend>` thinks with that HQ session, also on a host with its own logins.
import { relayPin, type CapsulePin, type RelayPinFacts } from './account-pin.js';
import type { FleetConductorPolicy } from './index.js';
import { parseHqRelayRef } from '../../llm/brain-relay/policy.js';

export interface RelayReach { readonly facts: RelayPinFacts; /** the one backend a rented host's own key opens · undefined = any */ readonly only?: string; /** in use on HQ */ readonly known: boolean }
/** Why this host cannot think with that HQ session, or null. */
export function relayShut(backend: string, reach: RelayReach): string | null {
  if (!reach.known) return `hq:${backend} is not an HQ relay brain in use`;
  if (reach.only && reach.only !== backend) return `the relay key of this host opens hq:${reach.only} only`;
  return reach.facts.url ? null : `HQ relay: ${reach.facts.why}`;
}
export function liveRelayReach(host: string, backend: string, preemptible = false): RelayReach {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { liveRelayPinFacts, activeRelayLease } = require('../../llm/brain-relay/serve-facts.js') as typeof import('../../llm/brain-relay/serve-facts.js');
  const { liveRelayPolicy } = require('../../llm/brain-relay/policy.js') as typeof import('../../llm/brain-relay/policy.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const { policy } = liveRelayPolicy();
  return { facts: liveRelayPinFacts({ kind: preemptible ? 'spot-capsule' : 'fleet-capsule', onHq: false, host }), only: activeRelayLease(host)?.spotKey?.backend,
    known: policy.enabled && policy.order.includes(backend) && policy.backends[backend]?.enabled === true };
}

/** null = the goal names no relay brain. A relay this host cannot reach is a refusal: the goal asked for this subscription, not for any. */
export function namedRelayPin(policy: FleetConductorPolicy, host: string, preemptible: boolean, brain: string | undefined, reach = liveRelayReach,
  pick: Parameters<typeof relayPin>[1] = provider => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { livePick } = require('../resource-facts/llm-pick.js') as typeof import('../resource-facts/llm-pick.js');
    return livePick({ use: policy.placement.account.use as Parameters<typeof livePick>[0]['use'], provider, host });
  }): CapsulePin | null {
  const backend = parseHqRelayRef(brain)?.backend;
  if (!backend) return null;
  const r = reach(host, backend, preemptible), why = relayShut(backend, r);
  return why ? { account: null, why } : relayPin(policy.placement.account.preemptible, pick, { ...r.facts, backend });
}
