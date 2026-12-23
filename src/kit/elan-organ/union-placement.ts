// UNION-SPREADS-MEMBERS-OVER-HOSTS — where each member of a union goes, by one rule that the launch and the look before it share.
// S: a slice named the servers it must not use. C: the runner wrote its own list over it, so on 12-23 four members that were meant for four
// servers all started on one. Q: how is that seen before anything starts? A: the runner keeps what a slice asks, and the same choice is made
// on paper first: a union whose members would not get their servers does not start.
// 세 얼굴: 관측 = the placement table of `fleet union plan` and the receipt / 판단 = pickMemberHost, the captain's own choice / 수복 = seen before
//          the first member, with the server and the reason, so the slices can name an open one. placeUnion lets such a name go and starts.
import { placeRemoteBatch, type BatchPlacement } from '../../worker/fleet-batch.js';
import type { LiveUnit } from './live.js';

/** The host a captain gives the next member: one with room that the slice allows, with the fewest members on it. */
export function pickMemberHost(slots: Readonly<Record<string, number>>, active: ReadonlyMap<string, number>, unit: Pick<LiveUnit, 'host' | 'avoidHosts'> | undefined, localHost: string, lost: ReadonlySet<string> = new Set()): BatchPlacement {
  const on = (h: string): number => active.get(h) ?? 0;
  const byHost = Object.fromEntries(Object.entries(slots).filter(([h, n]) => !lost.has(h) && !unit?.avoidHosts?.includes(h) && (!unit?.host || unit.host === h) && n > on(h))
    .map(([h, n]) => [h, { idle: n - on(h), working: on(h) }]));
  const candidates = Object.keys(byHost).filter(h => h !== localHost), fewest = Math.min(...candidates.map(on));
  return placeRemoteBatch(localHost, localHost, byHost, candidates.filter(h => on(h) === fewest));
}

/** Hosts a member of this role may not use, so that a check never runs where the work was made. */
export function independentOf(role: string, at: { readonly known: ReadonlySet<string>; readonly makerHosts: ReadonlySet<string>; readonly madeHosts: ReadonlySet<string>; readonly last?: string; readonly gone?: ReadonlySet<string> }): string[] {
  if (role === 'verify') return [...at.madeHosts];
  if (role === 'review') return at.last ? [at.last] : [];
  if (role !== 'make' || !at.makerHosts.size) return [];
  // A host that is full for a moment is still the one kept free for the check.
  const unused = [...at.known].filter(h => !at.makerHosts.has(h) && !at.gone?.has(h));
  return unused.length === 1 ? unused : [];
}
/** All a member may not use: the rule of its role and what its slice asks. */
export const memberAvoids = (unit: Pick<LiveUnit, 'host' | 'avoidHosts'>, role: readonly string[], known: Iterable<string>): string[] =>
  [...new Set([...role, ...(unit.avoidHosts ?? []), ...(unit.host ? [...known].filter(h => h !== unit.host) : [])])];

/** `host` null = it has no room now; the union waits for one. */
export interface UnionPlace { readonly unit: string; readonly role: string; readonly asked: string | null; readonly host: string | null }

/** The units and their servers of now. A server a slice names is its wish: when it cannot take the member, the captain chooses among the ready ones.
 *  `moved` says which wishes were let go and why. */
export function placeUnion(units: readonly LiveUnit[], ...at: UnionRooms): { readonly units: readonly LiveUnit[]; readonly places: readonly UnionPlace[]; readonly moved: string | null } {
  const moved: string[] = [];
  for (let now = units; ;) {
    const { places, refused } = unionPlacement(now, ...at), missed = now.find(u => u.host && places.some(p => p.unit === u.id && p.host !== u.host));
    if (!missed) return { units: now, places, moved: moved.length ? moved.join(' · ') : null };
    moved.push(refused!.split(' · ').find(r => r.startsWith(`${missed.id} asks for `))!);
    now = now.map(u => u === missed ? { ...u, host: undefined } : u);
  }
}
type UnionRooms = Parameters<typeof unionPlacement> extends [unknown, ...infer R] ? R : never;
/** The whole union on paper, with the rooms of now. `refused` = a member would not get the server its slice names. */
export function unionPlacement(units: readonly LiveUnit[], waves: readonly (readonly string[])[], slots: Readonly<Record<string, number>>, localHost: string, skipped: readonly string[] = []): { readonly places: readonly UnionPlace[]; readonly refused: string | null } {
  const known = new Set(Object.keys(slots)), makerHosts = new Set<string>(), places: UnionPlace[] = [], refused: string[] = [];
  let last: string | undefined;
  for (const wave of waves) {
    const active = new Map<string, number>(); // the wave before has ended
    const order = waves.flat();
    for (const unit of units.filter(u => wave.includes(u.role!)).sort((a, b) => order.indexOf(a.role!) - order.indexOf(b.role!))) {
      const role = unit.role!, own = independentOf(role, { known, makerHosts, madeHosts: makerHosts, last });
      const got = pickMemberHost(slots, active, { ...unit, avoidHosts: memberAvoids(unit, own, known) }, localHost), host = got.mode === 'placed' ? got.host : null;
      places.push({ unit: unit.id, role, asked: unit.host ?? null, host });
      if (host) { active.set(host, (active.get(host) ?? 0) + 1); last = host; if (role === 'make') makerHosts.add(host); }
      if (unit.host && host !== unit.host) refused.push(`${unit.id} asks for ${unit.host}: ${own.includes(unit.host) ? `a ${role} member may not run there` : skipped.find(s => s.startsWith(`${unit.host}:`))?.slice(unit.host.length + 2) ?? 'no room there'}`);
    }
  }
  return { places, refused: refused.length ? refused.join(' · ') : null };
}
