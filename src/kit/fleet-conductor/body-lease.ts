// BODY-LEASE, HQ's half: one goal is never worked on by two bodies. HQ renews a mark on every host that runs its batches; a body whose mark
// goes stale stops by itself (src/worker/body-lease.ts) before HQ gives its goal to another one.
// Observation: the last renewal that reached the host, and the cloud's word that the machine stopped. Decision: placement.body_lease minutes.
// Recovery: an unconfirmed old body keeps its goal waiting, and `old-body-unconfirmed` says for how long.
import { stoppedDuring } from './dead-host.js';
import type { BatchRow, ConductorDeps, Ledger } from './graph-nodes.js';
import { LEASE_FILE, LEASE_READ_FILE } from '../../worker/body-lease.js';

/** Bash for one host: rewrite each batch's mark, then name the batches it reached and whether their build obeys it. */
export function leaseScript(works: readonly { id: string; work: string }[], text: string): string {
  return works.map(({ id, work }) => `( cd ${work} 2>/dev/null && printf '%s\\n' '${text}' > ${LEASE_FILE}.tmp && mv ${LEASE_FILE}.tmp ${LEASE_FILE} && { [ -f ${LEASE_READ_FILE} ] && echo '${id} reads' || echo '${id}'; } )`).join('\n') + '\ntrue\n';
}
export const leaseReply = (out: string): Map<string, boolean> =>
  new Map(out.split('\n').map(x => x.trim().split(' ')).filter(x => x[0]).map(x => [x[0]!, x[1] === 'reads']));

/** Every running batch is renewed before any batch of this tick is judged, so HQ coming back from an outage speaks to its bodies first. */
export function renewLeases(d: ConductorDeps, l: Ledger): void {
  if (!d.ports.renewLeases) return;
  const hosts = new Map<string, BatchRow[]>();
  for (const b of Object.values(l.batches)) if (b.state === 'placed' && !b.gateway && !b.adopted && b.executionPath !== 'mission') hosts.set(b.host, [...(hosts.get(b.host) ?? []), b]);
  for (const [host, rows] of hosts) {
    const reached = d.ports.renewLeases(host, rows.map(b => b.id), `${d.policy.placement.bodyLease.stopMin} ${d.now.toISOString()}`);
    for (const b of rows) if (reached?.has(b.id)) b.lease = { at: d.now.toISOString(), obeys: reached.get(b.id)! };
  }
}

/** Why the old body may still be alive · null = it is gone, or it must have stopped by itself. Both ends are HQ's own clock. */
export function oldBodyUnconfirmed(d: ConductorDeps, b: BatchRow): string | null {
  try { if (stoppedDuring(d, b)) return null; } catch { /* unreadable cloud facts confirm nothing */ }
  try { if (d.ports.goingAway?.(b.host) === true || d.ports.machineEnded?.(b.host, b.at)) return null; } catch { /* same */ }
  const p = d.policy.placement.bodyLease;
  const wait = b.lease?.obeys ? p.moveMin : p.oldBuildMin;
  const since = [b.at, b.lease?.at, b.lastReplyAt].filter((x): x is string => !!x).reduce((a, z) => Date.parse(z) > Date.parse(a) ? z : a);
  const min = (d.now.getTime() - Date.parse(since)) / 60_000;
  return min >= wait ? null : `no word that ${b.host} stopped; last contact ${Math.round(min)} min ago, a new body waits until ${wait} min`;
}
