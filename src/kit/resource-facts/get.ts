// `eln world facts get <key>` — one fact by key, for ops scripts (seat-state tools) that must not carry literals.
//   hosts                       every host fact (json)
//   hosts.<purpose>             routable hosts for a purpose (space-separated · --json array)
//   host.<name>                 one host fact (json)
//   workers                     every worker host (gate/test/hand/review · healthy · never HQ) — lease/rail/gate targets
//   review | review.<field>     review routing policy
//   caps | caps.<name>          usage caps / thresholds
//   expiry.<name>               ISO expiry · expiry.<name>.epoch = seconds
//   accounts.<provider>         account names · llm-accounts = fuel rows
//   retryHosts                  tsc-timeout re-run order
//   creditAccounts[.<provider>] accounts allowed to spend paid credits (absent provider = unrestricted)
import { eligibility, hostsByTag, hostsFor, isRoutePurpose, workerHosts } from './route.js';
import { ROUTE_PURPOSES } from './route-purposes.js';
import type { ResourceFacts } from './types.js';
import type { HostProbe } from '../../guardian-agent/hosts.js';

export type FactValue = string | number | boolean | null | readonly unknown[] | Record<string, unknown>;

/** The value for a key; hosts.pregate additionally probes disk. */
export function factGet(facts: ResourceFacts, key: string, probe?: (host: string) => HostProbe): FactValue | undefined {
  const [head, ...rest] = key.split('.');
  const tail = rest.join('.');
  switch (head) {
    case 'hosts':
      if (!tail) return facts.hosts as unknown as readonly unknown[];
      if (tail === 'pregate-shards') {
        const shards = new Set(hostsByTag('role:test-shard', { facts }));
        const localOrder = new Map(facts.retryHosts.map((host, index) => [host, index]));
        const local = (host: ResourceFacts['hosts'][number]) =>
          !host.paid && (host.tags?.includes('cloud:local') || localOrder.has(host.host));
        const retryRank = (host: string) => localOrder.get(host) ?? localOrder.size;
        return facts.hosts.filter(host => shards.has(host.host) && eligibility(host, 'tsc').ok)
          .sort((left, right) => Number(!!local(right)) - Number(!!local(left))
            || retryRank(left.host) - retryRank(right.host) || left.priority - right.priority)
          .map(host => host.host);
      }
      return isRoutePurpose(tail) ? hostsFor(tail, { facts, probe }) : undefined;
    case 'workers': return workerHosts({ facts });
    case 'host': return (facts.hosts.find(h => h.host === tail) as unknown as Record<string, unknown>) ?? undefined;
    case 'review':
      if (!tail) return facts.review as unknown as Record<string, unknown>;
      return (facts.review as unknown as Record<string, FactValue>)[tail];
    case 'caps': return tail ? facts.caps[tail] : facts.caps as unknown as Record<string, unknown>;
    case 'expiry': {
      const [name, fmt] = tail.endsWith('.epoch') ? [tail.slice(0, -'.epoch'.length), 'epoch'] : [tail, 'iso'];
      const v = facts.expiries[name!];
      if (!v) return undefined;
      return fmt === 'epoch' ? Math.floor(Date.parse(v) / 1000) : v;
    }
    case 'expiries': return facts.expiries as Record<string, unknown>;
    case 'accounts': return tail ? facts.accountNames[tail] : facts.accountNames as unknown as Record<string, unknown>;
    case 'llm-accounts': return facts.accounts as unknown as readonly unknown[];
    case 'retryHosts': return facts.retryHosts;
    case 'creditAccounts': return tail ? facts.creditAccounts[tail] : facts.creditAccounts as unknown as Record<string, unknown>;
    default: return undefined;
  }
}

export const factKeysHelp = () => `hosts · hosts.mission-placement · hosts.pregate-placement · hosts.pregate-shards · hosts.<${ROUTE_PURPOSES.join('|')}> · workers · host.<name> · review[.field] · caps[.name] · expiry.<name>[.epoch] · accounts[.<provider>] · llm-accounts · retryHosts · creditAccounts[.<provider>]`;

/** Shell form: arrays space-separated, scalars as-is, objects as JSON. */
export function formatFact(v: FactValue): string {
  if (Array.isArray(v)) return v.every(x => typeof x !== 'object') ? v.join(' ') : JSON.stringify(v);
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
