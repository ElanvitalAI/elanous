// LEASE-LIST-DROPS-ENDED-SPOT — S: `secret-lease-policy.json` names, per secret, the hosts that may hold a lease. C: spots were written into
// it and stayed after they ended (ten names on 12-23). Q: how does a name leave? A: each mirror run takes out every host whose machines in
// the spot fleet ledger have all ended. Observed: the run's answer and the log name what left. Judged by: `endedAt`, which that ledger
// writes after the cloud confirmed the end. Recovery: a ledger or list that cannot be read changes nothing, and the next run looks again.
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface FleetRow { readonly host: string; readonly endedAt?: string }

/** Host names whose every machine has ended. A host the ledger does not know, or that also has a running machine, is not one. */
export function endedHosts(rows: readonly FleetRow[]): ReadonlySet<string> {
  const running = new Set(rows.filter(r => !r.endedAt).map(r => r.host.toLowerCase()));
  return new Set(rows.map(r => r.host.toLowerCase()).filter(h => !running.has(h)));
}

/** Takes the ended hosts out of every item's list → the names that left. Nothing else in the file changes. */
export function dropEndedLeaseHosts(path: string, ended: ReadonlySet<string>): string[] {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const policy = JSON.parse(text) as { items?: Record<string, { allowedHosts?: unknown }> };
  const left = new Set<string>();
  for (const item of Object.values(policy.items ?? {})) {
    if (!Array.isArray(item?.allowedHosts)) continue;
    item.allowedHosts = item.allowedHosts.filter(h => {
      const gone = typeof h === 'string' && ended.has(h.toLowerCase());
      if (gone) left.add(h);
      return !gone;
    });
  }
  if (!left.size) return [];
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(policy, null, 2)}\n`, { mode: 0o600 });
    if (readFileSync(path, 'utf8') !== text) throw new Error('the lease allow list changed while it was read');
    renameSync(tmp, path);
  } finally { rmSync(tmp, { force: true }); }
  return [...left].sort();
}

/** The live files: the spot fleet ledger of this HQ and the lease allow list of this config. */
export function dropEndedLeaseHostsLive(configDir: string): string[] {
  const { seatStateRoot } = require('../seat/seat-identity.js') as typeof import('../seat/seat-identity.js');
  const { resRoot } = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js');
  const { STATIC_LEASE_POLICY_FILE } = require('./static-lease.js') as typeof import('./static-lease.js');
  const fleet = join(resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()), 'spot-workers', 'fleet.json');
  const { workers } = JSON.parse(readFileSync(fleet, 'utf8')) as { workers: FleetRow[] };
  const left = dropEndedLeaseHosts(join(configDir, STATIC_LEASE_POLICY_FILE), endedHosts(workers));
  if (left.length) {
    const { debug } = require('../debug/log.js') as typeof import('../debug/log.js');
    debug.log('secret', 'lease-allow-list-dropped', { hosts: left });
  }
  return left;
}
