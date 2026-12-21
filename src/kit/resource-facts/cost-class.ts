// LOCAL-FIRST-PLACEMENT (대표 12-21 15:4x «자원 확보 순서 = 로컬 > 스팟 > 고정 · 고정 VM 은 2대까지»): 12-21 15:5x the fleet sent
// 6 of 10 batches to three fixed r7i VMs while msb1 (32 cores · 288 GB free) took none — the fleet-goal sort put every gate-role
// host last («gate workers reserved») and had no cost order at all. One pure rank every placement sort reads first.
// Callers: gate-desk/placement.ts gatePlacement (fleet-goal) · resource-facts/capacity.ts capacityRouteOrder (pregate local bonus).
// SPOT-FIRST-FLEET-AND-GATE (spot readiness · mirror seed · demand forecast) builds on this rank — it does not add another order.

import { billingTier } from './spot-fact.js';

/** 0 = local (owned · not paid) · 1 = spot (paid ⊕ preemptible) · 2 = fixed (paid on-demand). */
export type HostCostClass = 0 | 1 | 2;

export function hostCostClass(f: { readonly paid?: boolean | undefined; readonly preemptible?: boolean | undefined; readonly tags?: readonly string[] | undefined }): HostCostClass {
  // SPOT-CLASSIFY-BY-BILLING: an explicit billing tag wins (a disposable on-demand fallback keeps a stale preemptible flag).
  const tier = billingTier(f.tags);
  if (tier) return tier === 'local' ? 0 : tier === 'spot' ? 1 : 2;
  if (!f.paid) return 0;
  return f.preemptible ? 1 : 2;
}
