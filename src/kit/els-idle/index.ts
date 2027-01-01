// kit/els-idle — «which seats are idle, and since when» from one `els ls --json` read (IDLE-WAKE-NEVER-FIRES · 11-29 P0).
//
// S: the `idle-with-open-cell` predicate (idle-with-work-wake · #40797) never fired while `eln fed snapshot` counted 13 seats
//    idle with work. Its idleSeats probe keyed panes by `workspace` — a herdr-era equation (one workspace = one seat). Under els
//    a workspace is a space (OP · TC · JUD) holding many seat panes plus an always-WORKING «↻ loops» tab, so no workspace was
//    ever idle and the probe answered only the seatless spaces (SUPERVISORS · ELS-POPUP).
//    Second, `status.since` is the els server's in-memory seat clock: every `els` restart (rails restart it, 10:16 and 10:29 on
//    11-29) stamps every pane «idle since now», so `idle_min 15` was never reached even by a pane silent for 7 hours.
// A: key by the pane's own `seat` (els stamps it on every seat pane); seatless panes (loops tab · boards · popup) are no seat.
//    A pane's idle-since = the earlier of `status.since` and `lastEventAtMs` (the pane's real last PTY output or delivery —
//    it survives an els restart). A seat is idle when every pane of that seat is IDLE; idle-since = its most recently idled
//    pane (unknown when any is unknown).
// 세 얼굴: 관측 = the predicate evidence names the targets · 판단 = this one rule · 수복 = the idle-wake node's OP request wake.

/** The slice of an `els ls --json` pane this rule reads. */
export interface ElsPaneLike {
  readonly seat?: string | null;
  readonly state?: string | null;
  readonly lastEventAtMs?: number | null;
  readonly status?: { readonly state?: string | null; readonly since?: number | null } | null;
}

export interface IdleSeat { seat: string; sinceMs: number | null }

/** Idle seats from els panes: grouped by `seat` (uppercased) · every pane IDLE · since = newest pane's min(status.since, lastEventAtMs). */
export function idleSeatsFromPanes(panes: readonly ElsPaneLike[]): IdleSeat[] {
  const bySeat = new Map<string, { idle: boolean; sinceMs: number | null }>();
  const seatOf = (pane: ElsPaneLike) => (pane.seat ?? '').trim().toUpperCase();
  const exited = (pane: ElsPaneLike) => (pane.status?.state ?? pane.state ?? '').toUpperCase() === 'EXITED';
  // The closed pane of an earlier run stands beside the seat's living one: it says nothing about the living one.
  const living = new Set(panes.filter(p => !exited(p)).map(seatOf));
  for (const pane of panes) {
    const seat = seatOf(pane);
    if (!seat || (exited(pane) && living.has(seat))) continue;
    const prev = bySeat.get(seat) ?? { idle: true, sinceMs: 0 };
    const idle = (pane.status?.state ?? pane.state ?? '').toUpperCase() === 'IDLE';
    const clock = typeof pane.status?.since === 'number' ? pane.status.since : null;
    const lastEvent = typeof pane.lastEventAtMs === 'number' && pane.lastEventAtMs > 0 ? pane.lastEventAtMs : null;
    const since = clock === null ? lastEvent : lastEvent === null ? clock : Math.min(clock, lastEvent);
    bySeat.set(seat, { idle: prev.idle && idle, sinceMs: prev.sinceMs === null || since === null ? null : Math.max(prev.sinceMs, since) });
  }
  return [...bySeat].filter(([, v]) => v.idle).map(([seat, v]) => ({ seat, sinceMs: v.sinceMs }));
}
