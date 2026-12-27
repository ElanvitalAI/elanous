// ROOM-WAIT-HAS-A-NAME — which limit kept each waiting goal from a seat, how long goals waited for one, and what a landed PR costs.
//
// S: 12-23 21:27 the fleet had 422 goals waiting, 299 of them with one sentence: «every host that could take work is full». At the same time 19
//    cloud servers stood empty, about 170 seats, because their image had no proof yet. C: GUARDIAN answered for «prescriptions consumed», read
//    «met», and had to be told. Q: what does it answer for? A: goal-minutes an hour without a seat, by the limit that would have given the seat,
//    and machine money for one landed PR.
// 세 얼굴: 관측 = <fleet-conductor>/room-wait.json (kpi · limits) and `wait.limit` on every goal / 판단 근거 = guardian agent.yaml room_* policies /
//          수복과 인계 = a limit nobody works on already → one repair for it (kit/flow-step).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DOCTOR, nextFlowSteps, withAct, type FlowPolicy, type FlowRow, type Held } from '../flow-step/index.js';
import type { LaunchWait } from './launch-wait.js';
import type { FleetRoomRow } from '../stage-slots/live.js';

export const ROOM_WAIT_FILE = 'room-wait.json';
/** More goals than seats, on open and closed servers together: only a new server helps. */
export const ALL_FULL = 'every server is full';
/** Seats are open and the tick has not come to them. DSP and the conductor answer for these (SEATS-AND-GOALS-MEET). */
export const NOT_TAKEN = 'a seat is open';
const DISK = 'short of room';
/** Somebody keeps this server for other work on purpose. */
const RESERVED = 'reserved';

interface Goal { readonly id: string; readonly status: string; wait?: LaunchWait }
export interface RoomLimit { readonly limit: string; readonly seats: number; readonly hosts: readonly string[] }
export interface RoomWait { readonly at: string; readonly limits: readonly RoomLimit[]; readonly goals: Readonly<Record<string, number>>;
  readonly samples: readonly { readonly at: string; /** measured minutes since the look before */ readonly span: number; /** goal-minutes in them */ readonly min: number }[];
  readonly kpi: { readonly goal_room_wait_min: number | null } }

/** The goal waits for a seat, and for nothing of its own. */
export const waitsForRoom = (w: LaunchWait | undefined): boolean => w?.code === 'host-room' || (w?.code === 'stage-cap' && w.why.includes('(host-room'));
/** The same limit on two servers has one name: without the measured numbers. */
const nameOf = (why: string): string => why.replace(/\s*[(:·].*$/su, '').trim() || why;

/** The seats each limit keeps shut, the most first. */
export function roomLimits(rows: readonly FleetRoomRow[]): RoomLimit[] {
  const by = new Map<string, { seats: number; hosts: string[] }>();
  for (const r of rows) {
    const seats = r.free || r.shut || 0;
    if (!seats) continue;
    const limit = r.free ? NOT_TAKEN : nameOf(r.why ?? 'not named'), row = by.get(limit) ?? { seats: 0, hosts: [] };
    row.seats += seats; row.hosts.push(r.host); by.set(limit, row);
  }
  return [...by].map(([limit, r]) => ({ limit, ...r })).sort((a, b) => b.seats - a.seats || a.limit.localeCompare(b.limit));
}

/** Goal-minutes without a seat since the look before. A goal counts from the time its row was last written, whether it was placed now or not. */
function since(goals: readonly Goal[], now: Date, last: string | undefined, gapMs: number): { span: number; min: number } | null {
  const span = +now - Date.parse(last ?? '');
  if (!(span > 0) || span > gapMs) return null;   // a longer gap was not looked at: not measured, not zero
  const ms = goals.reduce((n, g) => n + (waitsForRoom(g.wait) ? Math.min(span, Math.max(0, +now - Date.parse(g.wait!.at)) || 0) : 0), 0);
  return { span: span / 60_000, min: ms / 60_000 };   // not-policy: milliseconds to minutes
}

/** Before the tick writes the new reasons. */
export function noteRoomWait(goals: readonly Goal[], last: RoomWait | null, now: Date, p: { windowMs: number; gapMs: number }): Pick<RoomWait, 'at' | 'samples' | 'kpi'> {
  const seen = since(goals, now, last?.at, p.gapMs), at = now.toISOString();
  const samples = [...(last?.samples ?? []).filter(s => +now - Date.parse(s.at) < p.windowMs), ...(seen ? [{ at, ...seen }] : [])];
  const span = samples.reduce((n, s) => n + s.span, 0);
  return { at, samples, kpi: { goal_room_wait_min: span ? Math.round(samples.reduce((n, s) => n + s.min, 0) / span * 60) : null } };   // not-policy: per hour
}

/** After it: the first waiting goals take the seats of the largest limit, the next ones those of the next, and the rest need a new server. */
export function nameLimits(goals: readonly Goal[], limits: readonly RoomLimit[]): Record<string, number> {
  const waiting = goals.filter(g => g.status === 'verified' && waitsForRoom(g.wait)).sort((a, b) => a.wait!.since.localeCompare(b.wait!.since)), counts: Record<string, number> = {};
  const seats = limits.map(l => ({ ...l }));
  for (const g of waiting) {
    while (seats[0]?.seats === 0) seats.shift();
    const limit = seats[0]?.limit ?? ALL_FULL;
    if (seats[0]) (seats[0] as { seats: number }).seats--;
    g.wait = { ...g.wait!, limit }; counts[limit] = (counts[limit] ?? 0) + 1;
  }
  return counts;
}

/** One look of GUARDIAN: each limit nobody works on becomes one repair. Demand opens servers and HEAL cleans disks by themselves. null = not read. */
export function lookAtRoom(waits: readonly { readonly id: string; readonly wait?: LaunchWait }[] | null, value: number | null, last: FlowRow | null, p: FlowPolicy, now: Date): ReturnType<typeof nextFlowSteps> {
  const held: Held[] | null = waits && waits.flatMap(g => (g.wait?.limit ? [{ id: g.id, code: g.wait.limit, since: g.wait.since, why: g.wait.why }] : []));
  return nextFlowSteps(held, value, last, p, code => (code === ALL_FULL || code === NOT_TAKEN || code === DISK || code === RESERVED ? null : []), now);
}

/** Machine money of the KST day for each PR landed in it. null = one of the two was not measured, or nothing landed yet. */
export const usdPerLand = (spotUsd: number | null, fixedHourlyUsd: number | null, hours: number, landed: number | null): number | null =>
  spotUsd === null || fixedHourlyUsd === null || !landed ? null : Math.round((spotUsd + fixedHourlyUsd * hours) / landed * 100) / 100;   // not-policy: cents

const read = <T>(path: string): T | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; } };
export function writeRoomFile(path: string, row: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.${process.pid}.tmp`, `${JSON.stringify(row)}\n`); renameSync(`${path}.${process.pid}.tmp`, path);
}
export const readRoomWait = (conductorDir: string): RoomWait | null => read<RoomWait>(join(conductorDir, ROOM_WAIT_FILE));

export interface RoomFlow extends FlowRow { readonly money: { readonly at: string; readonly usd: number | null }; readonly kpi: { readonly goal_room_wait_min: number | null; readonly vm_usd_per_land: number | null } }
export const ROOM_FLOW_FILE = 'room-flow.json';
/** GUARDIAN's look, once in every pulse. `money` is asked again only when it is older than `moneyMs`: it reads a day of git log. */
export function guardianRoomTick(stateRoot: string, now: Date, p: FlowPolicy & { moneyMs: number; freshMs: number }, ports: { money(): number | null; repair(code: string, detail: string, /** the repairs before did not end it */ doctor: boolean): void }): RoomFlow {
  const agents = join(stateRoot, 'loop-agents'), file = join(agents, 'guardian', ROOM_FLOW_FILE), last = read<RoomFlow>(file);
  const wait = readRoomWait(join(agents, 'fleet-conductor')), fresh = !!wait && +now - Date.parse(wait.at) < p.freshMs;
  const { readRunTable } = require('../run-table/index.js') as typeof import('../run-table/index.js');
  const value = fresh ? wait.kpi.goal_room_wait_min : null, seen = lookAtRoom(fresh ? readRunTable(stateRoot, now).waits : null, value, last, p, now);
  const money = last && +now - Date.parse(last.money.at) < p.moneyMs ? last.money : { at: now.toISOString(), usd: ports.money() };
  let row: FlowRow = seen.row;
  for (const step of seen.steps) {
    const at = wait!.limits.find(l => l.limit === step.code);
    ports.repair(step.code, `${step.count} goals wait for a seat, the oldest for ${step.oldestMin} minutes. «${step.code}» keeps ${at?.seats ?? 0} seats shut on ${at?.hosts.length ?? 0} servers: ${at?.hosts.slice(0, 5).join(', ') ?? 'none now'}`, step.way === DOCTOR);   // not-policy: names shown
    row = withAct(row, step);
  }
  const out: RoomFlow = { ...row, money, kpi: { goal_room_wait_min: value, vm_usd_per_land: money.usd } };
  writeRoomFile(file, out);
  return out;
}

/** The day's machine money and landings, from the spot fleet's own files. */
export function liveUsdPerLand(now: Date): number | null {
  try {
    const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
    const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
    const { kstDayHoursLeft, loadFleet, spotDaySpendUsd } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
    const { gitLandCount } = require('../../fed-state/kpi.js') as typeof import('../../fed-state/kpi.js');
    const root = resRoot(seatStateRoot()), hours = 24 - kstDayHoursLeft(now), fixed = read<{ fixedHourlyUsd?: number }>(join(root, 'spot-workers', 'facts.json'))?.fixedHourlyUsd;   // not-policy: hours of a day
    return usdPerLand(spotDaySpendUsd(loadFleet(root), now), typeof fixed === 'number' ? fixed : null, hours, gitLandCount(new Date(+now - hours * 3_600_000), now));   // not-policy: hours to milliseconds
  } catch { return null; }
}
