import { hostSlots, reserveGbFor, reserveKindOf } from '../../land-graph/land-checks-remote.js';
import { gateRemoteHostCap, MAX_HOST_CAP, type GateRemoteSettings } from '../../self-implement/gate-remote.js';
import { KNOB, knobOf } from '../resource-facts/cap-knobs.js';
import { resourceFacts } from '../resource-facts/facts.js';
import type { HostFact } from '../resource-facts/types.js';
import type { DeskStore, Job } from './index.js';
import { hostBatchLimit, placementPolicy } from './placement.js';

const key = (host: string) => host.slice(host.lastIndexOf('@') + 1).toLowerCase();

/** One pool shared by desk lanes and remote locks. Charge a full check against total RAM.
 * Placement separately checks current free RAM and dispatch debits running jobs. */
export function deskHostSlots(settings: GateRemoteSettings, now: number, store?: Pick<DeskStore, 'event'> & Partial<Pick<DeskStore, 'open'>>,
  facts: readonly HostFact[] = resourceFacts({ now: new Date(now) }).hosts) {
  const byHost = new Map(facts.map(f => [key(f.host), f]));
  const snapshot = (() => { try { return placementPolicy(); } catch { return null; } })();
  const slots = snapshot?.slots;
  const maxAge = snapshot && snapshot.policy.maxFactAgeMin * 60_000;
  const limits = { ...settings, hostCap: MAX_HOST_CAP };
  let running: Job[] | undefined;
  const factOf = (host: string) => byHost.get(key(host));
  const capOf = (host: string) => {
    const f = factOf(host);
    const capacity = f?.guardian?.capacity as { cores?: unknown; memGb?: unknown; memTotalGb?: unknown } | undefined;
    const ncpu = capacity?.cores ?? f?.ncpu;
    const total = capacity?.memGb ?? f?.spotProfile?.ramGiB;
    const age = now - Date.parse(f?.loadAt ?? '');
    const mem = total ?? (maxAge != null && age >= 0 && age <= maxAge ? f?.memAvailGb : null);
    const caps = settings.hostCaps;
    const bareHost = host.split('@').at(-1)!;
    const explicitHostCap = !!caps && (Object.hasOwn(caps, host) || Object.hasOwn(caps, bareHost));
    const hostLimit = gateRemoteHostCap(limits, host, () => f);
    const ceiling = explicitHostCap ? hostLimit : Math.min(settings.hostCapConfigured === false ? MAX_HOST_CAP : settings.hostCap, hostLimit);
    if (!slots || !f || typeof ncpu !== 'number' || !Number.isSafeInteger(ncpu) || ncpu <= 0 ||
        typeof mem !== 'number' || !Number.isFinite(mem) || mem < 0 || (mem === 0 && total != null)) {
      const slotCap = explicitHostCap ? ceiling : Math.min(ceiling, knobOf(f, KNOB.slots) ?? settings.hostCap);
      store?.event({ ev: 'host-slots-defaulted', host, slotCap, ncpu: ncpu ?? null, memGb: mem ?? null,
        why: !slots ? 'missing slot policy' : 'missing or invalid capacity' });
      return slotCap;
    }
    const budget = hostSlots(slots, f);
    const one = budget.memGb.tsc, reserve = reserveGbFor(budget, reserveKindOf(f)), whole = capacity?.memTotalGb;
    // Callers subtract the running jobs. Free RAM already misses what the jobs it saw hold, so give those slots back.
    let seen = 0, limit = ceiling;
    if (total === undefined && typeof whole === 'number' && Number.isFinite(whole) && whole > 0) {
      running ??= store?.open?.().filter(j => j.status === 'running') ?? [];
      seen = running.filter(j => key(j.host ?? '') === key(host) && Date.parse(j.startedAt ?? '') < Date.parse(f.loadAt ?? '')).length;
      // A check can grow after the reading: with one at its heaviest (box_gb), the others must still fit in the whole RAM.
      if (seen) limit = Math.min(ceiling, 1 + Math.max(0, Math.floor((whole - reserve - (budget.boxGb ?? one)) / one)));
    }
    const full = hostBatchLimit({ batches_max: limit, body_gib: { tsc: one } },
      // Without the total, hostBatchLimit keeps the reserve of a big machine: a 30 GB spot had no slot even when empty.
      { ncpu, memAvailGb: mem, ...(typeof total === 'number' ? { spotProfile: { tailnetIp: null, ramGiB: total } } : {}) }, reserve, 'tsc', seen, { count: 0, gib: 0 });
    // THIRD-CHECK-PLACE: `one` is the size of the type part, which a check runs last, and only when this server's own book of type checks has
    // the memory free (tsc-radius-slots.yaml). Until then it needs `beside.gb`. So count one check with its type part and the others at that
    // size, and only as many as have their cores. A start still asks for the full size in free memory (gatePlacement).
    const beside = budget.beside;
    if (!beside || typeof total !== 'number') return full;
    const byRam = 1 + Math.floor((total - reserve - one) / beside.gb);
    return Math.max(full, Math.min(limit, byRam, Math.floor(ncpu / beside.coresEach)));
  };
  return { capOf, factOf };
}
