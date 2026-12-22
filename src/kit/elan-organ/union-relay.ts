// UNION-RELAY-BRAINS: a union member can think with a subscription its host is not signed in to. The name is `hq:<backend>` of
// graphs/policies/llm/mix.yaml hq_relay: the model runs in HQ's session of that vendor, and the tools run on the member's host.
import { elanBrain, type BrainFamilies, type ElanBrain, type RouteLookup } from './brain.js';
import type { LoopVoicePolicy } from '../../loop-agent/role-llm.js';
import { liveRelayPolicy, liveRelayRef, parseHqRelayRef, type RelayPolicy } from '../../llm/brain-relay/policy.js';
import { HQ_RELAY_PROVIDER_NAME } from '../../llm/brain-relay/client.js';
import type { BrainCandidate } from '../brain-door/index.js';
import type { BrainDoor } from '../brain-door/live.js';
import type { AnsweredBrain } from '../../agent/types.js';

const backends = (policy: RelayPolicy) => policy.enabled ? policy.order.map(id => policy.backends[id]!).filter(b => b?.enabled) : [];

/** The brain of `hq:<backend>`, or null when the name asks for no relay session. The family and channel are those of the vendor behind it. */
export function relayElanBrain(name: string | undefined, agent: string, voices: LoopVoicePolicy, routes: RouteLookup, families: BrainFamilies,
  policy = liveRelayPolicy().policy): ReturnType<typeof elanBrain> | null {
  const asked = parseHqRelayRef(name);
  if (!asked) return null;
  const backend = backends(policy).find(b => b.id === asked.backend);
  if (!backend) return { refused: `${name} is not an HQ relay brain in use`, skipped: [] };
  const brain = elanBrain({ agent, member: liveRelayRoute(backend.route, routes) }, voices, routes, families);
  return 'refused' in brain ? brain : { ...brain, declared: name!, model: name! } satisfies ElanBrain;
}
/** A relay route may be an alias. The lookup answers for both, so the alias itself is a usable member name. */
const liveRelayRoute = (route: string, routes: RouteLookup) => { if (!routes(route)) throw Error(`Relay route ${route} is not in the LLM catalog`); return route; };

/** The subscription that really answered. A relayed answer names HQ's model, not whose it is: null = nobody can tell, so it is no receipt. */
export function answeredProvider(worked: AnsweredBrain, policy = liveRelayPolicy().policy, refOf = liveRelayRef): string | null {
  // An ACP answer names its channel too. The reviewer check compares subscriptions, and `acp:agy` is agy.
  if (worked.provider !== HQ_RELAY_PROVIDER_NAME) return worked.provider.replace(/^acp:/, '');
  return Object.values(policy.backends).map(b => refOf(b)).find(r => r.ref !== null && r.ref === worked.model)?.provider ?? null;
}

export interface RelayReviewPorts {
  readonly relays: readonly { readonly id: string; readonly provider: string }[];
  /** why this host cannot think with that backend, or null */ readonly shut: (host: string, backend: string) => string | null;
  /** why this host's own login cannot think with that route, or null */ readonly ready: (host: string, c: BrainCandidate) => string | null;
  readonly hqHost: string;
}
export function liveRelayReviewPorts(door: BrainDoor): RelayReviewPorts {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { liveRelayBackends } = require('../fleet-conductor/mission-brain.js') as typeof import('../fleet-conductor/mission-brain.js');
  const { liveRelayReach, relayShut } = require('../fleet-conductor/named-relay-pin.js') as typeof import('../fleet-conductor/named-relay-pin.js');
  const { hostRouteReady, loadFleetConductorPolicy } = require('../fleet-conductor/graph-nodes.js') as typeof import('../fleet-conductor/graph-nodes.js');
  const { thisHost } = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const ask = hostRouteReady(loadFleetConductorPolicy());
  const ready = (host: string, c: BrainCandidate) => { const r = ask(host, c); return r === undefined ? `${host} did not say whether ${c.id} is signed in` : r; };
  return { ready, relays: liveRelayBackends(door), hqHost: thisHost(), shut: (host, backend) => relayShut(backend, liveRelayReach(host, backend)) };
}
/** The review brains HQ can think for a host that has no login of its own, in the brain door's order. */
export function relayReviewRoute(hosts: readonly string[], door: Pick<BrainDoor, 'ask' | 'candidatesFor'>, admit: (c: BrainCandidate) => string | null, p: RelayReviewPorts): { id: string; host: string } | { refused: string } {
  const candidates = door.candidatesFor('review').flatMap((c): BrainCandidate[] => {
    const relay = c.unresolved || c.accounts.length ? undefined : p.relays.find(r => r.provider === c.provider);
    return relay ? [{ ...c, id: `hq:${relay.id}`, route: c.route ?? c.id, host: p.hqHost }] : [];
  }).filter((c, i, all) => all.findIndex(x => x.id === c.id) === i);
  const why: string[] = [];
  for (const host of hosts) {
    const pick = door.ask({ role: 'review', host, quiet: true, needs: { work: 'judge' }, candidates, admit: c => admit(c) ?? p.shut(host, c.id.slice(3)) });
    if (pick.ok) return { id: pick.id, host };
    why.push(`${host} over HQ relay: ${pick.refused}`);
  }
  return { refused: why.join(' · ') };
}
