// GRID-CAPTAIN-BORROWS-RESIDENCES, the ledger's side: seats on several residences are lent to a captain for a short time.
// S: a captain runs its bodies on its own server only, so one chunk is as large as that server's memory. C: a captain cannot see the other servers and
// may not write HQ's ledger, and the conductor fills every free seat within minutes. Q: how does a captain get seats elsewhere that nobody gives away
// twice, and that come back when it dies? A: a row `lent` in the conductor's ledger for each seat. Such a row counts as running bodies wherever room is
// counted, so the seat is taken from the moment it is lent. The captain stays alive by asking for its rows; without that they end by themselves.
// A row past its time is still counted until its server was seen without a body of it, or is gone: a seat goes back when it is empty, not when a clock says so.
// Observe = events seats-lent / seats-back · judge = room of the guardian, tools and brain door, never a name · recover = a lost residence drops its row only.
import { createHash } from 'node:crypto';
import type { RunningBody } from '../gate-desk/placement.js';
import { noteSeatBack, noteSeatOn } from './seat-notes.js';
import { withTurn } from './turn.js';
import { atTurn, event, heldHosts, hostBatchRoom, hostTier, lightBatchRoom, readLedger, runningBodies, saveLedger, type ConductorDeps, type Ledger } from './graph-nodes.js';

export interface LentSeat {
  readonly seat: string; readonly host: string; readonly residence: string; readonly captain: string; readonly batch: string;
  readonly places: number; readonly epoch: number; readonly at: string; readonly reason?: 'next captain over its share' | 'check over its share'; readonly check?: true;
  /** the captain may use it until then */ until: number; /** the end of the whole chunk: no renewal goes past it */ readonly end: number;
}
/** What the captain reads. It names no server: HQ carries the work and asks `seatHost`. */
export interface SeatRow { readonly seat: string; readonly residence: string; readonly kinds: readonly ['subagent']; readonly places: number; readonly until: number; readonly epoch: number }
export interface SeatWant { readonly batch: string; /** the seats of these batches stand on other servers than the ones asked for */ readonly apart?: readonly string[]; /** bodies at the same time */ readonly want: number; /** end of the chunk, ms */ readonly until: number; /** residences this captain gave up on */ readonly without?: readonly string[]; /** a replacement captain: one place even when its share is used up, as many as its share leaves otherwise */ readonly nextCaptain?: true; readonly check?: true }
export interface SeatsGiven { readonly seats: readonly SeatRow[]; /** why there are fewer than wanted */ readonly short?: string }

export const residenceOf = (host: string): string => `r-${createHash('sha256').update(host.toLowerCase()).digest('hex').slice(0, 10)}`;
/** The first words of every work folder of a seat on its server: how HQ sees whether a body of it still runs. */
export const seatFolder = (s: Pick<LentSeat, 'seat' | 'epoch'>): string => `grid-${s.seat}-${s.epoch}`;
const rowOf = (s: LentSeat): SeatRow => ({ seat: s.seat, residence: s.residence, kinds: ['subagent'], places: s.places, until: s.until, epoch: s.epoch });
export const lentRows = (l: Pick<Ledger, 'lent'>): LentSeat[] => Object.values(l.lent ?? {});
/** Lent seats as the bodies they are for, for every count of room. */
export function lentBodies(l: Pick<Ledger, 'lent'>, host?: string): Map<string, RunningBody[]> {
  const out = new Map<string, RunningBody[]>();
  for (const s of lentRows(l)) if (host === undefined || s.host === host) out.set(s.host, [...out.get(s.host) ?? [], ...Array.from({ length: s.places }, () => ({ body: 'subagent' as const, at: s.at }))]);
  return out;
}
const lentPlaces = (l: Pick<Ledger, 'lent'>, captain?: string): number => lentRows(l).filter(s => captain === undefined || s.captain === captain).reduce((n, s) => n + s.places, 0);
const usable = (s: LentSeat, now: number): boolean => s.until > now;
const leaving = (d: ConductorDeps, host: string): boolean => !!d.ports.drain?.(host) || !!d.ports.goingAway?.(host);

/** Lends what there is, up to what is asked and to the shares. Local before spot before fixed, the most room first, one row for each residence. */
export function lendOnLedger(d: ConductorDeps, l: Ledger, captain: string, ask: SeatWant): SeatsGiven {
  const now = d.now.getTime(), p = d.policy.grid, until = Math.min(ask.until, now + p.seatMin * 60_000);
  if (!/^[\w-]{1,80}$/u.test(captain) || !/^[\w-]{1,80}$/u.test(ask.batch)) throw new Error('a captain and a batch need plain names');
  if (!Number.isSafeInteger(ask.want) || ask.want <= 0) return { seats: [], short: 'no seat was asked for' };
  if (!(until > now)) return { seats: [], short: 'the chunk is over' };
  if (ask.check && lentRows(l).some(s => s.captain === captain && s.check)) return { seats: [], short: 'the captain already has a check seat' };
  const held = heldHosts(d, l), mine = new Set(lentRows(l).filter(s => s.captain === captain).map(s => s.residence)), without = new Set(ask.without ?? []);
  // Only sibling chunks of the same shared job need separate failure domains.
  // Independent and legacy chunks may use the remaining room on a host.
  const chunks = Object.values(l.chunks ?? {});
  const ownChunk = ask.nextCaptain ? chunks.find(c => `${c.batch}-captain` === ask.batch && c.captain === captain) : undefined;
  const siblings = new Set([...ask.apart ?? [], ...(ownChunk?.job ? chunks.filter(c => c.job === ownChunk.job && c.batch !== ownChunk.batch).map(c => `${c.batch}-captain`) : [])]);
  const captainHosts = new Set(lentRows(l).filter(s => siblings.has(s.batch)).map(s => s.host));
  let free = 0, unfit = 0;
  const offers = d.ports.hosts(d.policy.placement.purpose).flatMap(host => {
    if (d.ports.gateway?.(host) || held.has(host) || leaving(d, host)) return [];
    const placed = hostBatchRoom(d, l, host).placed, room = lightBatchRoom(d, l, host, placed)?.left ?? 0;   // null = no sandbox or no measured facts: no tools for a body
    free += room;
    if (room <= 0) return [];   // no seat, whatever could think there
    // A place without a brain is no seat.
    let brain = false; try { brain = !d.ports.accountPin(host).wait; } catch { /* not known = no */ }
    if (!brain) unfit++;
    return brain && (ask.nextCaptain || ask.check || !mine.has(residenceOf(host))) && !without.has(residenceOf(host)) && (!ask.nextCaptain || !captainHosts.has(host)) ? [{ host, room, tier: hostTier(d, host) }] : [];
  }).sort((a, b) => a.tier - b.tier || b.room - a.room || a.host.localeCompare(b.host));
  // Shares of all light seats: the free ones, the ones that are out, and the ones where a goal of the fleet runs. Without the last, a full fleet
  // of 30 light bodies with 2 free seats was «3 seats», a quarter of it was none, and a captain that waited got nothing (12-25 19:34).
  const running = d.ports.hosts(d.policy.placement.purpose).reduce((n, host) => n + runningBodies(l, host).filter(b => (typeof b === 'string' ? b : b.body) === 'subagent').length, 0);
  const all = free + running, own = Math.floor(all * p.captainShare) - lentPlaces(l, captain), every = Math.floor(all * p.allShare) - lentPlaces(l);
  const allowance = ask.nextCaptain || ask.check ? Math.max(1, own) : own;
  let left = Math.min(ask.want, ask.check ? 1 : ask.want, Math.max(0, allowance), Math.max(0, every));
  const cut = left < ask.want ? (allowance <= every ? `one captain has at most ${p.captainShare} of all ${all} seats` : `the captains have at most ${p.allShare} of all ${all} seats`) : undefined;
  const seats: LentSeat[] = [];
  for (const o of offers) {
    if (left <= 0) break;
    const places = Math.min(o.room, left, p.residencePlaces), epoch = (l.lentEpoch = (l.lentEpoch ?? 0) + 1);
    const s: LentSeat = { seat: `s${epoch}`, host: o.host, residence: residenceOf(o.host), captain, batch: ask.batch, places, epoch, at: d.now.toISOString(), until, end: ask.until, ...(ask.check ? { check: true as const } : {}), ...(own <= 0 && ask.check ? { reason: 'check over its share' as const } : ask.nextCaptain && own <= 0 ? { reason: 'next captain over its share' as const } : {}) };
    (l.lent ??= {})[s.seat] = s; seats.push(s); left -= places;
  }
  const given = seats.reduce((n, s) => n + s.places, 0);
  event(d, { kind: 'seats-lent', captain, batch: ask.batch, asked: ask.want, given, on: seats.map(s => [s.host, s.places]), all, free });
  return { seats: seats.map(rowOf), ...(given < ask.want ? { short: free === 0 || left > 0 ? `no more residence with room, tools and a brain (${unfit} without a brain)` : cut ?? 'no more seats' } : {}) };
}
/** The captain is alive. Every row it may still use goes on; a residence that leaves or stands on hold is not in the answer any more. */
export function renewOnLedger(d: ConductorDeps, l: Ledger, captain: string, batch: string): SeatRow[] {
  const now = d.now.getTime(), known = new Set(d.ports.hosts(d.policy.placement.purpose)), held = heldHosts(d, l);
  return lentRows(l).filter(s => s.captain === captain && s.batch === batch && usable(s, now)).flatMap(s => {
    if (!known.has(s.host) || held.has(s.host) || leaving(d, s.host)) { s.until = now; return []; }   // counted until it is seen empty
    s.until = Math.min(s.end, now + d.policy.grid.seatMin * 60_000);
    return [rowOf(s)];
  });
}
/** The body of these seats was seen to have ended. An older epoch gives nothing back. */
export function returnOnLedger(d: ConductorDeps, l: Ledger, captain: string, back: readonly Pick<LentSeat, 'seat' | 'epoch'>[]): number {
  let n = 0;
  for (const b of back) { const s = l.lent?.[b.seat]; if (s?.captain === captain && s.epoch === b.epoch) { delete l.lent![b.seat]; n++; } }
  if (n) event(d, { kind: 'seats-back', captain, seats: n, why: 'returned' });
  return n;
}
/** Seats past their time whose server says that no body of them runs, or that is gone. `empty` = asked before the turn. */
export function reclaimOnLedger(d: ConductorDeps, l: Ledger, empty: ReadonlySet<string>): string[] {
  const now = d.now.getTime(), gone = lentRows(l).filter(s => !usable(s, now) && empty.has(seatFolder(s)));
  for (const s of gone) delete l.lent![s.seat];
  if (gone.length) event(d, { kind: 'seats-back', seats: gone.map(s => s.seat), captains: [...new Set(gone.map(s => s.captain))], why: 'past their time and empty' });
  return gone.map(s => s.seat);
}
/** Asked outside the turn: which of the seats past their time are empty now? A server that does not answer keeps its rows. */
export async function emptySeats(d: ConductorDeps): Promise<Set<string>> {
  const past = lentRows(readLedger(d)).filter(s => !usable(s, d.now.getTime())), out = new Set<string>(), hosts = [...new Set(past.map(s => s.host))];
  await Promise.all(hosts.map(async host => {
    const own = past.filter(s => s.host === host).map(seatFolder);
    let busy: readonly string[] | null = null;
    try { busy = own.length && past.filter(s => s.host === host).every(s => d.ports.machineEnded?.(host, s.at)) ? [] : await d.ports.busyFolders?.(host, own) ?? null; } catch { /* no answer */ }
    if (busy) for (const f of own) if (!busy.includes(f)) out.add(f);
  }));
  return out;
}
/** Takes empty seats back. No turn is taken when there is none. */
export async function reclaimSeats(d: ConductorDeps): Promise<string[]> {
  const empty = await emptySeats(d);
  return empty.size ? inTurn(d, l => reclaimOnLedger(atTurn(d), l, empty)) : [];
}

async function inTurn<T>(d: ConductorDeps, change: (l: Ledger) => T): Promise<T> {
  const r = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => { const l = readLedger(d), out = change(l); saveLedger(atTurn(d), l); return out; });
  if (!r.ok) throw new Error(`the ledger stayed with ${r.late}`);
  return r.value;
}
/** LOAN-READS-BEFORE-ITS-TURN (12-26 17:23 to 19:09: every ten minutes one loan of the green proofs held the ledger for 100 to 320 s and no body started
 *  meanwhile. It read the facts of all servers twice for each server, inside the turn). What the servers and the accounts say is read once, before the turn. */
export function readBeforeLoan(d: ConductorDeps): ConductorDeps {
  const { ports } = d, l = readLedger(d), held = heldHosts(d, l), hosts = [...ports.hosts(d.policy.placement.purpose)], room = ports.roomReader?.();
  const asked = hosts.filter(h => !ports.gateway?.(h) && !held.has(h) && !leaving(d, h));
  const early = <T>(ask: (host: string) => T): ((host: string) => T) => {
    const said = new Map<string, T>();
    for (const h of asked) try { said.set(h, ask(h)); } catch { /* asked again in the turn, where a fault has its meaning */ }
    return h => said.has(h) ? said.get(h)! : ask(h);
  };
  const read: ConductorDeps = { ...d, ports: { ...ports, hosts: (purpose, placement) => !placement && purpose === d.policy.placement.purpose ? hosts : ports.hosts(purpose, placement),
    ...(ports.missionAvailable ? { missionAvailable: early(h => ports.missionAvailable!(h)) } : {}),
    ...(room ? { resourceRoom: room } : {}) } };
  // Who may think there is asked only where a seat is free: that question is a command on the server (12-29: 32 of the 53 s before a loan, all for servers that were full).
  // A server that got room in the meantime is left to the next look.
  const pins = new Map<string, ReturnType<typeof ports.accountPin>>(), full = new Set<string>();
  for (const h of asked) try { if (!((lightBatchRoom(read, l, h, hostBatchRoom(read, l, h).placed)?.left ?? 0) > 0)) full.add(h); else pins.set(h, ports.accountPin(h)); } catch { /* asked again in the turn, where a fault has its meaning */ }
  return { ...read, ports: { ...read.ports, accountPin: (h, ...more) => pins.get(h) ?? (full.has(h) ? { account: null, why: 'it had no room', wait: 'it had no room' } : ports.accountPin(h, ...more)) } };
}
export const lendSeats = async (live: ConductorDeps, captain: string, ask: SeatWant): Promise<SeatsGiven> => { const d = readBeforeLoan(live); return inTurn(d, l => lendOnLedger(atTurn(d), l, captain, ask)); };
/** SEATS-GO-ON-WITHOUT-THE-TURN: what the captain says about its own seats is a note beside the ledger. When a note cannot be written, the turn is taken as before. */
export async function renewSeats(d: ConductorDeps, captain: string, batch: string): Promise<SeatRow[]> {
  const now = atTurn(d), l = readLedger(now), mine = lentRows(l).filter(s => s.captain === captain && s.batch === batch && usable(s, now.now.getTime())), on = renewOnLedger(now, l, captain, batch);
  try { for (const s of mine) noteSeatOn(d.dir, s.seat, s.epoch, s.until, !on.some(o => o.seat === s.seat)); return on; }
  catch (error) { event(now, { kind: 'seat-note-failed', captain, why: String(error).slice(0, 200) }); return inTurn(d, again => renewOnLedger(atTurn(d), again, captain, batch)); }
}
export async function returnSeats(d: ConductorDeps, captain: string, back: readonly Pick<LentSeat, 'seat' | 'epoch'>[]): Promise<number> {
  const now = atTurn(d), l = readLedger(now), mine = back.filter(b => { const s = l.lent?.[b.seat]; return s?.captain === captain && s.epoch === b.epoch; });
  try { for (const s of mine) noteSeatBack(d.dir, s.seat, s.epoch); return returnOnLedger(now, l, captain, mine); }
  catch (error) { event(now, { kind: 'seat-note-failed', captain, why: String(error).slice(0, 200) }); return inTurn(d, again => returnOnLedger(atTurn(d), again, captain, back)); }
}
/** Where HQ puts the work of a seat · null = this seat is not to be used (past its time, an older epoch, unknown). */
export function seatHost(d: ConductorDeps, seat: string, epoch: number): string | null {
  const s = readLedger(d).lent?.[seat];
  return s && s.epoch === epoch && usable(s, d.now.getTime()) ? s.host : null;
}
