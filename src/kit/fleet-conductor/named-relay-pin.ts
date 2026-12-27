// UNION-RELAY-BRAINS: a goal that names `hq:<backend>` thinks with that HQ session, also on a host with its own logins.
import { relayPin, type CapsulePin, type RelayPinFacts } from './account-pin.js';
import type { FleetConductorPolicy } from './index.js';
import { parseHqRelayRef } from '../../llm/brain-relay/policy.js';

export interface RelayReach { readonly facts: RelayPinFacts; /** the backends a rented host's own key opens · undefined = any */ readonly only?: readonly string[]; /** in use on HQ */ readonly known: boolean }
/** Why this host cannot think with that HQ session, or null. */
export function relayShut(backend: string, reach: RelayReach): string | null {
  if (!reach.known) return `hq:${backend} is not an HQ relay brain in use`;
  if (reach.only && !reach.only.includes(backend)) return `the relay key of this host opens ${reach.only.map(id => `hq:${id}`).join(', ') || 'no HQ relay brain'} only`;
  return reach.facts.url ? null : `HQ relay: ${reach.facts.why}`;
}
export function liveRelayReach(host: string, backend: string, preemptible = false): RelayReach {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { liveRelayPinFacts, hostKeyBackends } = require('../../llm/brain-relay/serve-facts.js') as typeof import('../../llm/brain-relay/serve-facts.js');
  const { liveRelayPolicy } = require('../../llm/brain-relay/policy.js') as typeof import('../../llm/brain-relay/policy.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const { policy } = liveRelayPolicy();
  return { facts: liveRelayPinFacts({ kind: preemptible ? 'spot-capsule' : 'fleet-capsule', onHq: false, host }), only: hostKeyBackends(host, policy),
    known: policy.enabled && policy.backends[backend]?.enabled === true && policy.backends[backend]?.billing !== 'credit' };
}

/** The HQ brains a rented host may be given: what the key it holds opens now. One without a key of its own yet gets what its key will open. */
export function spotKeyBackends<T extends { id: string }>(host: string, all: readonly T[]): T[] {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { hostKeyBackends } = require('../../llm/brain-relay/serve-facts.js') as typeof import('../../llm/brain-relay/serve-facts.js');
  const { policy } = (require('../../llm/brain-relay/policy.js') as typeof import('../../llm/brain-relay/policy.js')).liveRelayPolicy();
  /* eslint-enable @typescript-eslint/no-require-imports */
  const own = hostKeyBackends(host, policy) ?? policy.spotKey?.backends;
  return all.filter(b => !own || own.includes(b.id));
}
/** The same for any host: one whose key is not a spot's own is not limited by it. */
export function ownKeyBackends<T extends { id: string }>(host: string, all: readonly T[]): T[] {
  return liveRelayReach(host, '').only ? spotKeyBackends(host, all) : [...all];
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
