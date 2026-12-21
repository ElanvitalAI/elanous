// GUARDIAN-LEDGER-STALE-ROWS: policy selects lifecycle intent; lease facts prove completion.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { hostRowOf, writeHost } from '../resource-ledger/host-registry.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { readResourceLedger } from '../resource-ledger/resource-ledger.js';
import { loadLeasesStrict, resRoot, type Lease } from './burst.js';
import { seatStateRoot } from '../seat/seat-identity.js';

interface LifecyclePolicy {
  temporary_prefixes: string[];
  standby_hosts: string[];
  standby_prefixes: string[];
  reflex_reason_tokens: string[];
}
export function hostLifecyclePolicy(): LifecyclePolicy {
  const p = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/host-ledger-lifecycle.yaml'), 'utf8'));
  for (const key of ['temporary_prefixes', 'standby_hosts', 'standby_prefixes', 'reflex_reason_tokens']) {
    if (!Array.isArray(p?.[key]) || !p[key].every((v: unknown) => typeof v === 'string' && v.trim()))
      throw Error(`Host lifecycle policy: invalid ${key}`);
  }
  return p;
}
export function reflexLeaseHold(reason: string | null): boolean {
  return hostLifecyclePolicy().reflex_reason_tokens.some(token => reason?.includes(token));
}

/** Normal registry door (audit + guarded readback). Never retire from reachability alone. */
export function reconcileHostLifecycle(ledgerPath: string, now: Date, leases?: readonly Lease[]): void {
  const p = hostLifecyclePolicy();
  const actors = foldWorld(readResourceLedger(ledgerPath), now).actors;
  const latest = new Map<string, Lease>();
  for (const lease of leases ?? loadLeasesStrict(resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()))) {
    if (!latest.has(lease.host) || latest.get(lease.host)!.requestedAt < lease.requestedAt) latest.set(lease.host, lease);
  }
  for (const actor of actors) {
    if (actor.kind !== 'host' && actor.kind !== 'vm') continue;
    const host = actor.host ?? actor.id.slice(actor.id.indexOf(':') + 1);
    const row = hostRowOf(actors, host);
    if (!row?.registered || row.state !== 'active' || row.tags.includes('role:hq') || actor.meta.hq === true) continue;
    const lease = latest.get(host);
    const temporary = row.tags.includes('lifecycle:temporary') || p.temporary_prefixes.some(s => host.startsWith(s));
    const ended = lease && (lease.state === 'stopped' || lease.requesterDone === true ||
      (lease.endsAt && Number.isFinite(Date.parse(lease.endsAt)) && Date.parse(lease.endsAt) <= now.getTime()));
    const standby = row.tags.includes('lifecycle:standby') || p.standby_hosts.includes(host) || p.standby_prefixes.some(s => host.startsWith(s));
    const retire = temporary && ended;
    if (!retire && (!standby || !['down', 'onboarding', 'degraded'].includes(row.health ?? ''))) continue;
    const result = writeHost({ host, op: retire ? 'retire' : 'set', by: 'GUARDIAN',
      ...(retire ? {} : { health: 'standby' }),
      reason: retire ? `Temporary purpose ended: lease ${lease!.id}` : 'Policy expected-off host: standby' }, {
      ledgerPath, now, guard: current => current?.state === row.state && current?.registryHealthRevision === row.registryHealthRevision,
    });
    if (!['applied', 'noop'].includes(result.result)) throw Error(`Host lifecycle ${host}: ${result.why}`);
  }
}
