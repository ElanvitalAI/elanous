// GUARDIAN-BODY-ROOM-SELF-HEAL · how many of each body every host can still start, and why not. GUARDIAN writes it into the world ledger.
// 12-22: it counted room by check lane only, so «no subagent could start anywhere» for hours was never a fault to it.
// The numbers are placement's own answers (hostBatchRoom · lightBatchRoom · schedulerCapacity); nothing is worked out a second time here.
import { existsSync, readFileSync } from 'node:fs';
import { opsNumber } from '../ops-values/reader.js';
import { capabilityView } from '../host-readiness/capability.js';
import { workerMarket } from '../resource-facts/spot-fact.js';
import type { HostFact } from '../resource-facts/types.js';
import type { ConductorDeps, Ledger } from './graph-nodes.js';

export const ROOM_BODIES = ['subagent', 'subagent-code', 'child-harness', 'mission'] as const;
export type RoomBody = typeof ROOM_BODIES[number];
/** n = how many can start now · null = not known (never counted as free or as full) · also = further blocks behind the first one. */
export interface BodyRoom { readonly n: number | null; readonly why?: string; readonly also?: readonly string[] }
export interface HostBodyRoom { readonly at: string; readonly factsAt: string | null; readonly running: Readonly<Record<string, number>>; readonly bodies: Readonly<Record<RoomBody, BodyRoom>> }
export const isBodyRoom = (v: unknown): v is HostBodyRoom => !!v && typeof v === 'object' && typeof (v as HostBodyRoom).at === 'string' && typeof (v as HostBodyRoom).bodies === 'object';

const NO_ROLE = 'tag-mismatch';
/** Refusals that mean «nobody measured it lately», not «full». */
const UNKNOWN = /^(stale or missing facts|incomplete facts)$|^readiness (unmeasured|stale)|unmeasured$/;

/** One host × every body. The caller's deps decide which world answers. */
export function hostBodyRoom(d: ConductorDeps, l: Ledger, f: HostFact, held: ReadonlySet<string>): HostBodyRoom {
  const g = require('./graph-nodes.js') as typeof import('./graph-nodes.js');
  const s = require('./subagent-scheduler.js') as typeof import('./subagent-scheduler.js');
  const host = f.host;
  const view = capabilityView(f, +d.now);
  const running: Record<string, number> = {};
  for (const b of Object.values(l.batches)) if (b.host === host && b.state === 'placed' && g.takesSlot(b)) {
    const body = b.executionPath === 'subagent' ? 'subagent' : b.executionPath === 'mission' ? 'mission' : 'child-harness';
    running[body] = (running[body] ?? 0) + b.goals.length;
  }
  const stop = held.has(host) ? 'held after a host fault' : d.ports.drain?.(host) || d.ports.goingAway?.(host) ? 'the guardian is draining the host' : null;
  // The bundle offers several ways in; name the shortest one.
  const gaps = (action: string, body?: string) => [...(body ? capabilityView(f, +d.now, undefined, body) : view).parity.find(p => p.action === action)?.missing ?? []].sort((a, b) => a.length - b.length)[0]?.join('+');
  const answer = (room: { left: number; why?: string; detail?: string; all?: readonly string[] }, action: string, body?: string): BodyRoom => {
    const why = stop ?? (room.left > 0 ? null : room.detail ?? room.why ?? 'placement gave no answer');
    if (!why) return { n: room.left };
    const missing = gaps(action, body);
    const also = room.why === NO_ROLE ? [] : [...stop && room.why ? [room.detail ?? room.why] : [], ...room.all?.slice(1) ?? [], ...missing ? [`missing ${missing}`] : []];
    return { n: !stop && (!room.why || UNKNOWN.test(why) || UNKNOWN.test(room.why)) ? null : 0, why: room.why === NO_ROLE ? NO_ROLE : why, ...(also.length ? { also } : {}) };
  };
  const child = g.hostBatchRoom(d, l, host, 'child-harness');
  const mission = g.hostBatchRoom(d, l, host, 'codex-mission');
  const seat = g.hostBatchRoom(d, l, host, 'subagent');
  const room = answer(g.lightBatchRoom(d, l, host, child.placed) ?? (seat.left ? { left: 0, why: 'incomplete facts' } : seat), 'fleet-goal', 'subagent');
  const slots = (level: 'L0' | 'L2b') => s.schedulerCapacity(d, host, level).slots;
  const light: BodyRoom = room.n && slots('L0') <= 0 ? { n: 0, why: 'no capsule slot on the host' } : room;
  // Code goals pass three more limits after the host's room.
  const limits: [number, string][] = [[s.subagentMayWrite(d) ? Infinity : 0, 'capsule.isolation.max_subagent_level keeps code away from subagents'],
    [slots('L2b'), 'no capsule slot on the host'], [d.policy.yield.subagentHostMax - (s.codeSubagentLoad(l).hosts.get(host) ?? 0), 'the host runs its share of code subagents'],
    [d.policy.yield.subagentCodeMax - s.codeSubagentsOut(l), 'every code subagent the fleet allows is running']];
  const shut = limits.filter(([n]) => n <= 0).map(([, why]) => why);
  const code: BodyRoom = !light.n ? { ...light, ...(light.why !== NO_ROLE && shut.length ? { also: [...light.also ?? [], ...shut.filter(w => w !== light.why)] } : {}) }
    : shut.length ? { n: 0, why: shut[0]!, ...(shut.length > 1 ? { also: shut.slice(1) } : {}) } : { n: Math.min(light.n, ...limits.map(([n]) => n)) };
  return { at: d.now.toISOString(), factsAt: f.loadAt ?? null, running,
    bodies: { subagent: light, 'subagent-code': code, 'child-harness': answer(child, 'fleet-goal', 'child-harness'), mission: answer(mission, 'mission') } };
}

export interface BodyTotal { readonly body: RoomBody; readonly n: number; readonly unknown: readonly string[]; /** Every reason with its hosts: a host with three reasons is in three rows. */ readonly blocks: readonly { readonly why: string; readonly hosts: readonly string[] }[] }
const reasons = (b: BodyRoom): string[] => b.why ? [b.why, ...b.also ?? []] : [];
/** A host the registry never offers to the fleet is neither room nor a fault. The table still shows it. */
const offered = (b: BodyRoom | undefined): boolean => !b || !reasons(b).some(r => r === NO_ROLE || /^no (role|tag) /.test(r));
const kindOf = (why: string): string => why.startsWith('missing ') ? why : /^(free cores|load\/cpu)/.test(why) ? 'overloaded' : /^free RAM/.test(why) ? 'below RAM floor' : why.replace(/ \(.*$/, '');
/** Pure: the fleet's total by body. A row older than maxAgeMin, or missing on a fleet worker, is unknown. */
export function bodyTotals(hosts: readonly HostFact[], nowMs: number, maxAgeMin: number): BodyTotal[] {
  return ROOM_BODIES.map(body => {
    let n = 0; const unknown: string[] = [], blocks = new Map<string, string[]>();
    for (const f of hosts) {
      if (f.hq || (f.state ?? 'active') !== 'active') continue;
      const row = f.bodyRoom, age = (nowMs - Date.parse(row?.at ?? '')) / 60_000;   // not-policy: unit conversion
      if (!row) { if (f.roles.includes('hand')) unknown.push(f.host); continue; }
      const b = row.bodies[body];
      if (!offered(b)) continue;
      if (!b || b.n === null || !(age >= 0 && age <= maxAgeMin)) { unknown.push(f.host); continue; }
      n += b.n;
      if (!b.n) for (const why of new Set(reasons(b).filter(r => !/^B-\w+ unavailable$/.test(r)).map(kindOf))) blocks.set(why, [...blocks.get(why) ?? [], f.host]);
    }
    return { body, n, unknown, blocks: [...blocks].map(([why, on]) => ({ why, hosts: on })).sort((a, b) => b.hosts.length - a.hosts.length) };
  });
}
/** How many more goals each server takes now, whatever body carries them: the bodies share one room, so the largest answer counts. An unknown or old one is left out. */
export function freeSeats(hosts: readonly HostFact[], nowMs: number, maxAgeMin: number): Record<string, number> {
  return Object.fromEntries(hosts.filter(f => !f.hq && (f.state ?? 'active') === 'active').flatMap(f => {
    const row = f.bodyRoom, age = (nowMs - Date.parse(row?.at ?? '')) / 60_000;   // not-policy: unit conversion
    const known = row && age >= 0 && age <= maxAgeMin ? ROOM_BODIES.flatMap(b => offered(row.bodies[b]) ? row.bodies[b]?.n ?? [] : []) : [];
    return known.length ? [[f.host, Math.max(...known)] as const] : [];
  }));
}
/** One line for `eln fed kpi` and the hourly summary: totals, and for a body with no room every reason with its number of hosts. */
export function bodyRoomLine(totals: readonly BodyTotal[]): string {
  const unknown = [...new Set(totals.flatMap(t => t.unknown))];
  return `body room: ${totals.map(t => `${t.body} ${t.n}${!t.n && t.blocks.length ? ` (${t.blocks.map(b => `${b.why} ×${b.hosts.length}`).join(', ')})` : ''}`).join(' · ')}${unknown.length ? ` · unknown ${unknown.join(' ')}` : ''}`;
}
/** The table for people: one line per host that does fleet work. */
export function bodyRoomTable(hosts: readonly HostFact[], nowMs: number, maxAgeMin: number): string {
  const rows = hosts.filter(f => f.bodyRoom && ROOM_BODIES.some(b => f.bodyRoom!.bodies[b]?.why !== NO_ROLE)).map(f => {
    const r = f.bodyRoom!, age = Math.round((nowMs - Date.parse(r.at)) / 60_000), old = !(age <= maxAgeMin);   // not-policy: unit conversion
    const cell = (b: RoomBody) => { const x = r.bodies[b]; return `${b} ${old || !x || x.n === null ? '?' : x.n}`; };
    const why = new Map<string, string[]>();
    for (const b of ROOM_BODIES) { const x = r.bodies[b]; if (x?.why) { const t = [x.why, ...x.also ?? []].join(' + '); why.set(t, [...why.get(t) ?? [], b]); } }
    return [`${f.host.padEnd(28)} ${workerMarket(f).padEnd(6)} ${ROOM_BODIES.map(cell).join(' · ')} · running ${Object.entries(r.running).map(([b, n]) => `${b} ${n}`).join(' ') || '0'} · measured ${age}m ago${old ? ' (too old, not known)' : ''}`,
      ...[...why].map(([t, bodies]) => `  ${bodies.join(' ')}: ${t}`)].join('\n');
  });
  return [...rows, bodyRoomLine(bodyTotals(hosts, nowMs, maxAgeMin))].join('\n');
}

export const bodyRoomMaxAgeMin = (root?: string): number => opsNumber('guardian-idle-capacity.yaml#body_room_max_age_min', root);
/** The line readers print, from the world ledger alone. */
export function liveBodyRoomLine(nowMs: number, root?: string): string {
  const { resourceFacts } = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  return bodyRoomLine(bodyTotals(resourceFacts({ fresh: true }).hosts, nowMs, bodyRoomMaxAgeMin(root)));
}

/** GUARDIAN's pulse: ask placement about every host and write the answers into the host rows of the world ledger. */
export function recordBodyRooms(stateRoot: string, now: Date, world?: { readonly deps: ConductorDeps; readonly hosts: readonly HostFact[]; readonly ledger: string }): number {
  const g = require('./graph-nodes.js') as typeof import('./graph-nodes.js');
  const { fleetRoomReader } = require('../gate-desk/placement.js') as typeof import('../gate-desk/placement.js');
  const hosts = (world?.hosts ?? (require('../resource-facts/index.js') as typeof import('../resource-facts/index.js')).resourceFacts({ fresh: true, now }).hosts)
    .filter(f => !f.hq && (f.state ?? 'active') === 'active');
  let d = world?.deps;
  if (!d) {
    const live = g.liveDeps({ runId: 'guardian-body-room', input: { vars: { stateRoot } } } as unknown as Parameters<typeof g.liveDeps>[0]);
    // One admission snapshot answers for every host; asking leaves no placement event behind.
    const read = fleetRoomReader(+now, stateRoot, undefined, { event() {} }, true);
    d = { ...live, now, ports: { ...live.ports, resourceRoom: read } };
  }
  const path = `${d.dir}/ledger.json`;
  if (existsSync(path)) JSON.parse(readFileSync(path, 'utf8'));   // an unreadable ledger must fail here, not read as «nothing runs»
  const l = g.readLedger(d), held = g.heldHosts(d, l);
  const rows = new Map(hosts.map(f => [f.host, hostBodyRoom(d!, l, f, held)]));
  const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const w = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
  let n = 0;
  r.recordWorldEventsWith(world?.ledger ?? r.resourceLedgerPath(), events => {
    const actors = w.foldWorld(events, now).actors;
    const out = [...rows].flatMap(([host, bodyRoom]) => {
      const own = actors.filter(a => (a.kind === 'host' || a.kind === 'vm') && (a.host === host || a.id === `host:${host}` || a.id === `vm:${host}`));
      const a = own.find(x => x.kind === 'host') ?? own[0];
      return a ? [{ event: 'world-actor' as const, at: now.toISOString(), by: 'loop:guardian/body-room', actor: { id: a.id, kind: a.kind, mode: 'owner' as const, host, meta: { bodyRoom } } }] : [];
    });
    n = out.length;
    return out;
  });
  return n;
}
