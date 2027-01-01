// LAUNCH-WAIT — a goal nobody launched says why, on its own row.
//
// S: 12-22 a goal waited three hours for a slot and ended «timeout: the goal has no PR yet». 559 goals were waiting, half of them for 15 hours.
//    The place tick counted its holds, but no goal carried one, and the caller that waited for the goal was told nothing.
// Q: what does a waiting goal owe its reader? A: a code at once, the hosts it was met on, and after `say_after_min` one event and one step that can move it.
// Observation = `wait` on the ledger row and one `goal-unlaunched` event per wait · Decision = the hold the place tick already named (no new
// judgement here) · Recovery = the longest-waiting goal somebody waits for, held only by hosts, goes first next tick; the other codes have an
// owner and a door in placement.hold_owners.
/** What room, a brain or time on a host would end: only such a goal gains from going first. */
export const HOST_SIDE_CODES: readonly string[] = ['host-room', 'host-draining', 'host-unfit', 'mission-door', 'brain-wait', 'body-environment', 'place-time'];
export interface LaunchWait {
  readonly since: string; readonly at: string; readonly code: string; readonly why: string; readonly hosts?: readonly string[];
  /** which limit keeps its seat shut (room-limits.ts) */ readonly limit?: string;
  /** The unnamed-cause question was sent successfully. */ readonly asked?: true;
  /** its event was written */ readonly said?: true;
  /** its one step was taken: it goes first at the next tick */ readonly first?: true;
}
export interface NamedHold { readonly code: string; readonly why: string; readonly hosts: string[] }
interface WaitingGoal { id: string; status: string; at: string; progressAt?: string; external?: true; joiners?: readonly string[]; why?: string; askRunId?: string; wait?: LaunchWait }

/** Put the tick's reason on every goal still in the queue. One that waited `sayAfterMin` is said once per wait, and one of them goes first. */
export function noteLaunchWaits(goals: readonly WaitingGoal[], named: ReadonlyMap<string, NamedHold>, rest: { code: string; why: string }, hostSide: (code: string) => boolean,
  o: { now: Date; sayAfterMin: number; firstMax: number }): { changed: boolean; said: { id: string; code: string }[]; codes: Record<string, number>; first: string[] } {
  let changed = false;
  const codes: Record<string, number> = {}, said: { id: string; code: string }[] = [], over: WaitingGoal[] = [];
  for (const g of goals) {
    if (g.status !== 'verified') { if (g.wait && g.status === 'placed') { delete g.wait; changed = true; } continue; }
    const hold = named.get(g.id) ?? { ...rest, hosts: [] };
    const since = hold.code === 'same-failure' && g.wait?.code !== 'same-failure'
      ? o.now.toISOString() : g.wait?.since ?? [g.at, g.progressAt ?? g.at].sort().at(-1)!;
    const late = +o.now - Date.parse(since) >= o.sayAfterMin * 60_000;
    if (late && !g.wait?.said) { said.push({ id: g.id, code: hold.code }); codes[hold.code] = (codes[hold.code] ?? 0) + 1; }
    // Room cannot move a goal that now waits for something else, so it hands its first place back.
    g.wait = { since, at: o.now.toISOString(), code: hold.code, why: hold.why.slice(0, 200), ...(hold.hosts.length ? { hosts: hold.hosts } : {}),
      ...(late ? { said: true as const } : {}), ...(g.wait?.first && hostSide(hold.code) ? { first: true as const } : {}) };
    changed = true;
    if (late) over.push(g);
  }
  const left = o.firstMax - over.filter(g => g.wait!.first).length;
  const first = over.filter(g => (g.external || g.joiners?.length || g.askRunId || g.why?.startsWith('elan overflow — ')) && !g.wait!.first && hostSide(g.wait!.code)).sort((a, b) => a.wait!.since.localeCompare(b.wait!.since)).slice(0, Math.max(0, left));
  for (const g of first) g.wait = { ...g.wait!, first: true };
  return { changed, said, codes, first: first.map(g => g.id) };
}
