// kit/elan-resident/lease-health — the «lease holder is sick» organ input (ELAN-INTELLIGENCE-CONTRACT · DSP release-unhealthy-lease).
//
// S: 12-03 DSP's WIP-1 rule kept a cell with the hand that held its lease while that hand was erroring — the cell waited, the
//    rule said «held», nobody judged whether the holder could still finish it.
// A: pure: a worker that holds an item and is erroring (a health signal) or stale (no turn for `staleMin` while holding) =
//    one candidate {item, worker, state, why, ageMin}. The body asks Jev (kit/elan-resident/decide · site elan.dsp.lease-holder)
//    whether to release and retarget · the rule (fallback) releases at `releaseMin`. Shared, so a run doctor or a queue steward
//    reads the same verdict.
export interface LeaseHolder { readonly seat: string; readonly state: string; readonly since?: number; readonly cell?: string; readonly judge?: boolean }
export interface HolderHealth { readonly state: 'erroring' | 'stale'; readonly why: string; readonly sinceMs?: number }
export interface UnhealthyLease { readonly item: string; readonly seat: string; readonly state: 'erroring' | 'stale'; readonly why: string; readonly ageMin: number }

/** Pure. `health` = explicit signals by seat (erroring wins) · a holder idle with its item past `staleMin` = stale. */
export function unhealthyLeases(holders: readonly LeaseHolder[], health: Readonly<Record<string, HolderHealth>>, nowMs: number, staleMin: number): UnhealthyLease[] {
  const out: UnhealthyLease[] = [];
  for (const h of holders) {
    if (!h.cell || h.judge) continue;
    const seat = h.seat.toUpperCase();
    const sig = health[seat];
    if (sig) { out.push({ item: h.cell, seat, state: sig.state, why: sig.why, ageMin: sig.sinceMs !== undefined ? Math.max(0, (nowMs - sig.sinceMs) / 60_000) : 0 }); continue; }
    if (h.state === 'idle' && h.since !== undefined) {
      const ageMin = (nowMs - h.since) / 60_000;
      if (ageMin >= staleMin) out.push({ item: h.cell, seat, state: 'stale', why: `${seat} holds ${h.cell} with no turn for ${Math.round(ageMin)}m`, ageMin });
    }
  }
  return out.sort((a, b) => b.ageMin - a.ageMin || a.seat.localeCompare(b.seat));
}

/** The closed choice table of the lease-holder decision (jev site elan.dsp.lease-holder). */
export const LEASE_HOLDER_CHOICES: Readonly<Record<string, string>> = {
  'keep-waiting': 'the holder will finish — keep the lease',
  'release-and-retarget': 'release the lease and give the item to a healthy idle worker',
  'ask-owner': 'ask the item owner before moving it',
};
