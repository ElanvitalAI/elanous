import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { spotDrain, type SpotSignal } from '../../worker/spot-park.js';
import { readWorldActors } from '../resource-facts/facts.js';
import { isSpotFact } from '../resource-facts/spot-fact.js';

/** Only an explicit drain or a terminal ledger fact can reclaim work. */
export function spotSignalOf(stateRoot: string, host: string): SpotSignal | undefined {
  const drain = spotDrain(stateRoot, host);
  if (drain) return drain.signal;
  // Asked for every server and every waiting check: the ledger is read anew each time, only this server's rows are judged.
  const { actors: matches } = readWorldActors(resourceLedgerPath(stateRoot), new Date(), a => (a.kind === 'host' || a.kind === 'vm')
    && (a.host === host || a.id === `host:${host}` || a.id === `vm:${host}`));
  const row = matches?.find(a => a.kind === 'host') ?? matches?.[0];
  if (!row) return undefined;
  const m = row.meta;
  const tags = Array.isArray(m.tags) ? m.tags.filter((t): t is string => typeof t === 'string') : [];
  if (!isSpotFact({ preemptible: m.preemptible === true, tags })) return undefined;
  const end = typeof m.leaseEndsAt === 'string' ? Date.parse(m.leaseEndsAt)
    : typeof m.expiresAt === 'string' ? Date.parse(m.expiresAt) : NaN;
  if (row.declaredState === 'off' || m.registryState === 'removed' || (Number.isFinite(end) && end <= Date.now())) return 'interrupt';
  return undefined;
}
