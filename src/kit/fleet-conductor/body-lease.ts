// BODY-LEASE, HQ's half: one goal is never worked on by two bodies. HQ renews a mark on every host that runs its batches; a body whose mark
// goes stale stops by itself (src/worker/body-lease.ts) before HQ gives its goal to another one.
// Observation: the last renewal that reached the host, and the cloud's word that the machine stopped. Decision: placement.body_lease minutes.
// Recovery: an unconfirmed old body keeps its goal waiting, and `old-body-unconfirmed` says for how long.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stoppedDuring } from './dead-host.js';
import type { BatchRow, ConductorDeps, Ledger } from './graph-nodes.js';
import { LEASE_FILE, LEASE_READ_FILE } from '../../worker/body-lease.js';

/** Bash for one host: rewrite each batch's mark, then name the batches it reached and whether their build obeys it. */
export function leaseScript(works: readonly { id: string; work: string }[], text: string): string {
  return works.map(({ id, work }) => `( cd ${work} 2>/dev/null && printf '%s\\n' '${text}' > ${LEASE_FILE}.tmp && mv ${LEASE_FILE}.tmp ${LEASE_FILE} && { [ -f ${LEASE_READ_FILE} ] && echo '${id} reads' || echo '${id}'; } )`).join('\n') + '\ntrue\n';
}
export const leaseReply = (out: string): Map<string, boolean> =>
  new Map(out.split('\n').map(x => x.trim().split(' ')).filter(x => x[0]).map(x => [x[0]!, x[1] === 'reads']));

type Seen = Readonly<Record<string, NonNullable<BatchRow['lease']>>>;
const seenFile = (d: Pick<ConductorDeps, 'dir'>): string => join(d.dir, 'body-leases.json');
const seenBetween = (d: Pick<ConductorDeps, 'dir'>): Seen => { try { return JSON.parse(readFileSync(seenFile(d), 'utf8')) as Seen; } catch { return {}; } };
const byHost = (rows: readonly BatchRow[]): Map<string, BatchRow[]> => {
  const hosts = new Map<string, BatchRow[]>();
  for (const b of rows) if (b.state === 'placed' && !b.gateway && !b.adopted && b.executionPath !== 'mission') hosts.set(b.host, [...(hosts.get(b.host) ?? []), b]);
  return hosts;
};

export type RenewedLeases = ReadonlyMap<string, { readonly key: string; readonly reached: ReadonlyMap<string, boolean> | null }>;

/** Ask each host to renew its running batches before the ledger turn is held. */
export async function renewLeasesBeforeTurn(d: ConductorDeps, l: Ledger): Promise<RenewedLeases> {
  const out = new Map<string, { key: string; reached: ReadonlyMap<string, boolean> | null }>();
  if (!d.ports.renewLeases) return out;
  const text = `${d.policy.placement.bodyLease.stopMin} ${d.now.toISOString()}`;
  await Promise.all([...byHost(Object.values(l.batches))].map(async ([host, rows]) => {
    const ids = rows.map(b => b.id);
    try { out.set(host, { key: ids.join('\0'), reached: await Promise.resolve(d.ports.renewLeases!(host, ids, text)) }); }
    catch { /* not renewed: stays as before */ }
  }));
  return out;
}

/** LEASE-RENEWED-BETWEEN-ROUNDS (12-23 18:40: a full round took over 30 min, and three healthy bodies stopped, two of them after 70 min of work).
 *  The refill loop renews too, without the conductor's turn. The ledger belongs to the turn, so these renewals have a file of their own; a host
 *  that did not answer keeps its older time. */
export async function renewLeasesBetween(d: Pick<ConductorDeps, 'dir' | 'policy' | 'ports'>, rows: readonly BatchRow[]): Promise<number> {
  const ask = d.ports.renewLeasesAhead;
  if (!ask) return 0;
  const before = seenBetween(d), hosts = [...byHost(rows)];
  const kept: Record<string, NonNullable<BatchRow['lease']>> = Object.fromEntries(rows.flatMap(b => before[b.id] ? [[b.id, before[b.id]!]] : []));
  let renewed = 0;
  await Promise.all(hosts.map(async ([host, own]) => {
    const reached = await ask(host, own.map(b => b.id), `${d.policy.placement.bodyLease.stopMin} ${new Date().toISOString()}`);
    for (const b of own) if (reached?.has(b.id)) { renewed++; kept[b.id] = { at: new Date().toISOString(), obeys: reached.get(b.id)! }; }
  }));
  const tmp = `${seenFile(d)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(kept)); renameSync(tmp, seenFile(d));
  return renewed;
}

/** Every running batch is renewed before any batch of this tick is judged, so HQ coming back from an outage speaks to its bodies first. */
export function renewLeases(d: ConductorDeps, l: Ledger): void {
  if (!d.ports.renewLeases) return;
  for (const [host, rows] of byHost(Object.values(l.batches))) {
    const pre = d.renewedLeases?.get(host);
    const reached = pre && pre.key === rows.map(b => b.id).join('\0')
      ? pre.reached
      : d.ports.renewLeases(host, rows.map(b => b.id), `${d.policy.placement.bodyLease.stopMin} ${d.now.toISOString()}`);
    for (const b of rows) if (reached?.has(b.id)) b.lease = { at: d.now.toISOString(), obeys: reached.get(b.id)! };
  }
}

/** Why the old body may still be alive · null = it is gone, or it must have stopped by itself. Both ends are HQ's own clock. */
export function oldBodyUnconfirmed(d: ConductorDeps, b: BatchRow): string | null {
  try { if (stoppedDuring(d, b)) return null; } catch { /* unreadable cloud facts confirm nothing */ }
  try { if (d.ports.goingAway?.(b.host) === true || d.ports.machineEnded?.(b.host, b.at)) return null; } catch { /* same */ }
  const p = d.policy.placement.bodyLease;
  const between = seenBetween(d)[b.id];
  const wait = b.lease?.obeys || between?.obeys ? p.moveMin : p.oldBuildMin;
  const since = [b.at, b.lease?.at, between?.at, b.lastReplyAt].filter((x): x is string => !!x).reduce((a, z) => Date.parse(z) > Date.parse(a) ? z : a);
  const min = (d.now.getTime() - Date.parse(since)) / 60_000;
  return min >= wait ? null : `no word that ${b.host} stopped; last contact ${Math.round(min)} min ago, a new body waits until ${wait} min`;
}
