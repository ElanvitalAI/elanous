// SUPPLY-KPI-PICKABLE-PER-IDLE (0.4.18 P0 · CEO 12-17 06:4x «세 가지 근본 수리») — the supply KPI counts what a hand can actually take.
//
// S: 12-17 06:3x — the board said «준비 칸 1046» and BRD's control KPI said «ready_to_claim_per_hour 39 ≥ 30 충족», while the fleet
//    conductor could pick ONE goal (impl 1037 waiting · «Skipped (missing contract)» 10 · eligible 0) and five hands sat idle. No alarm.
// C: both numbers were proxies — a stock of yellow cells and a claim rate — neither ran the conductor's own pick predicate.
// Q: what number says «a hand that goes idle now finds work»?
// A: pickable ÷ idle — pickable = the fleet conductor graph's OWN read node verdict (candidates.json `supply` · its admission ⊕ its busy
//    check · written every tick · kit/fleet-conductor boardCellWhy) — this kit never re-implements the predicate (OP 12-17 «로직은 그래프
//    안에»). idle = idle hands (the idle-hands snapshot when fresh) ⊕ the fleet's free goal room (the same candidates.json). Idle 0 → the
//    denominator is 1 (the next hand to go idle) · a stale / unread source → null (UNMEASURED, never a quiet 0) · the ratio is compared
//    raw (display rounds). The floor is throughput-targets `pickable_per_idle` (BRD's control KPI) — no number here.

export interface IdleBodies { readonly idle: number | null; readonly hands: number | null; readonly fleetRoom: number | null; readonly why?: string }
/** Idle hands ⊕ the fleet's free goal room · a stale / unread source counts as unread · both unread = null. */
export function idleBodies(hands: number | null, fleetRoom: number | null): IdleBodies {
  if (hands === null && fleetRoom === null) return { idle: null, hands, fleetRoom, why: 'idle hands snapshot and fleet capacity both unread or stale' };
  return { idle: (hands ?? 0) + (fleetRoom ?? 0), hands, fleetRoom };
}

/** pickable ÷ max(1, idle) — the raw ratio (never rounded before a comparison) · null when either side is unmeasured. */
export function pickablePerIdle(pickable: number | null, idle: number | null): number | null {
  if (pickable === null || idle === null) return null;
  return pickable / Math.max(1, idle);
}

const shown = (v: number): string => (Number.isInteger(v) ? String(v) : v.toFixed(2));
export function formatPickable(s: { pickablePerIdle: number | null; pickableGoals: number | null; idleBodies: IdleBodies | null; pickableWhy?: Readonly<Record<string, number>> | null; floor: number | null; at?: string; stale?: string }): string {
  const v = s.stale ? null : s.pickablePerIdle;
  const verdict = v === null ? 'UNMEASURED' : s.floor === null ? '?' : v >= s.floor ? 'ok' : 'BRD 빨강';
  const idle = s.idleBodies;
  const why = Object.entries(s.pickableWhy ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 4).map(([k, n]) => `${k} ${n}`).join(' · ');
  return `supply pickable/idle: ${v === null ? 'UNMEASURED' : shown(v)} (집을 수 있는 골 ${s.pickableGoals ?? '?'} ÷ 노는 손 ${idle?.idle ?? '?'}${idle ? ` = 손 ${idle.hands ?? '?'} ⊕ 함대 자리 ${idle.fleetRoom ?? '?'}` : ''}) · 하한 ${s.floor ?? '?'} · ${verdict}${why ? ` · 못 집는 이유 ${why}` : ''}${idle?.why ? ` · ${idle.why}` : ''}${s.stale ? ` · ${s.stale}` : ''}${s.at ? ` · ${s.at}` : ''}`;
}
