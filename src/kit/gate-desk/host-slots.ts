import { hostSlots, reserveGbFor, reserveKindOf } from '../../land-graph/land-checks-remote.js';
import { gateRemoteHostCap, MAX_HOST_CAP, type GateRemoteSettings } from '../../self-implement/gate-remote.js';
import { resourceFacts } from '../resource-facts/facts.js';
import type { HostFact } from '../resource-facts/types.js';
import type { DeskStore } from './index.js';
import { hostBatchLimit, placementPolicy } from './placement.js';

const key = (host: string) => host.slice(host.lastIndexOf('@') + 1).toLowerCase();

/** One pool shared by desk lanes and remote locks. Charge a full check against total RAM.
 * Placement separately checks current free RAM and dispatch debits running jobs. */
export function deskHostSlots(settings: GateRemoteSettings, now: number, store?: Pick<DeskStore, 'event'>,
  facts: readonly HostFact[] = resourceFacts({ now: new Date(now) }).hosts) {
  const byHost = new Map(facts.map(f => [key(f.host), f]));
  const snapshot = (() => { try { return placementPolicy(); } catch { return null; } })();
  const slots = snapshot?.slots;
  const maxAge = snapshot && snapshot.policy.maxFactAgeMin * 60_000;
  const limits = { ...settings, hostCap: MAX_HOST_CAP };
  const factOf = (host: string) => byHost.get(key(host));
  const capOf = (host: string) => {
    const f = factOf(host);
    const capacity = f?.guardian?.capacity as { cores?: unknown; memGb?: unknown } | undefined;
    const ncpu = capacity?.cores ?? f?.ncpu;
    const total = capacity?.memGb ?? f?.spotProfile?.ramGiB;
    const age = now - Date.parse(f?.loadAt ?? '');
    const mem = total ?? (maxAge != null && age >= 0 && age <= maxAge ? f?.memAvailGb : null);
    const ceiling = gateRemoteHostCap(limits, host);
    if (!slots || !f || typeof ncpu !== 'number' || !Number.isSafeInteger(ncpu) || ncpu <= 0 ||
        typeof mem !== 'number' || !Number.isFinite(mem) || mem < 0 || (mem === 0 && total != null)) {
      const slotCap = Math.min(ceiling, settings.hostCap);
      store?.event({ ev: 'host-slots-defaulted', host, slotCap, ncpu: ncpu ?? null, memGb: mem ?? null,
        why: !slots ? 'missing slot policy' : 'missing or invalid capacity' });
      return slotCap;
    }
    const budget = hostSlots(slots, f);
    return hostBatchLimit({ batches_max: ceiling, body_gib: { tsc: budget.memGb.tsc } },
      // Without the total, hostBatchLimit keeps the reserve of a big machine: a 30 GB spot had no slot even when empty.
      { ncpu, memAvailGb: mem, ...(typeof total === 'number' ? { spotProfile: { tailnetIp: null, ramGiB: total } } : {}) }, reserveGbFor(budget, reserveKindOf(f)), 'tsc', 0);
  };
  return { capOf, factOf };
}
