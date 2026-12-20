// Judge workers return gate-remote receipts. Only the butler has the sign port.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { phasePolicies } from '../op-phase/live.js';
import { matchesHostTags, type RoomHost } from './index.js';

function judgeLimit(root: string, now: number) {
  const base = parse(readFileSync(join(import.meta.dir, '../../../graphs/loop-agents/judge-butler/agent.yaml'), 'utf8')).policies;
  const p = process.env.ELANOUS_PHASE_OFF === '1' ? base : phasePolicies('JUDGE-BUTLER', base, root, now);
  const cap = Number(p.scale_max_parallel);
  if (!Number.isSafeInteger(cap) || cap < 1 || !Number.isFinite(base.scale_per_host)) throw new Error('Invalid judge parallel limit');
  return { cap, perHost: Math.min(cap, Math.max(1, Math.floor(base.scale_per_host))) };
}

export function judgeFleet(root: string, now: number, room: (lane: string) => readonly RoomHost[], registry: ReadonlySet<string>) {
  const { cap, perHost } = judgeLimit(root, now);
  const bodies = new Map<string, RoomHost>();
  for (const lane of ['pregate', 'hand-placement']) {
    for (const h of room(lane)) {
      if (!registry.has(h.host) || h.hq || h.roles?.includes('hq') || !(h.free > 0)) continue;
      // A dual-role host has one flock pool. Its pregate admission takes precedence.
      if (!bodies.has(h.host)) bodies.set(h.host, { ...h, slotCap: Math.min(h.slotCap ?? h.free, perHost) });
    }
  }
  return { cap, bodies: [...bodies.values()] };
}

export function liveJudgeFleet(root: string, now: number) {
  const desk = require('./live.js') as typeof import('./live.js');
  const fleet = judgeFleet(root, now, lane => desk.liveRoom(lane, now, root), desk.deskRegistryHosts(now));
  const kind = desk.loadJobKinds().kinds.get('sim-scene')!;
  return { ...fleet, bodies: fleet.bodies.filter(h => matchesHostTags(kind, h.tags)) };
}

// The forecast subtracts unpaid room only. Subtracting the spots themselves would
// withdraw demand as soon as they booted, even while the queue was still full.
function judgeDemand(tick: unknown, now: number, cap: number, localRoom: number) {
  const t = tick as { at?: string; queue?: { lane: string; since: string }[] } | null;
  const age = now - Date.parse(t?.at ?? '');
  if (!Array.isArray(t?.queue) || !Number.isFinite(age) || age < 0) return;
  const evidence = t.queue.filter(row => row?.lane === 'evidence');
  const waits = evidence.map(row => (now - Date.parse(row.since)) / 60_000).filter(n => n >= 0).sort((a, b) => a - b);
  const queueDepth = evidence.length;
  const requestedCap = Math.min(cap, queueDepth);
  return { queueDepth, signalAgeMin: age / 60_000, oldestAgeMin: waits.at(-1) ?? null,
    waitP50Min: waits[Math.floor(waits.length / 2)] ?? null, localRoom, cap: requestedCap, requestedCap,
    blocked: requestedCap > localRoom ? 'host-room' : null, kpi: { waitPerSlot: queueDepth / cap } };
}

export function liveJudgeDemand(root: string, now: number) {
  try {
    const tick = JSON.parse(readFileSync(join(root, 'loop-agents/judge-butler/last-tick.json'), 'utf8'));
    const { cap, bodies } = liveJudgeFleet(root, now);
    const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const unpaid = new Set(rf.resourceFacts({ now: new Date(now) }).hosts.filter(h => h.paid === false).map(h => h.host));
    return judgeDemand(tick, now, cap, bodies.reduce((n, h) => n + (unpaid.has(h.host) ? Math.min(h.free, h.slotCap ?? h.free) : 0), 0));
  } catch { return undefined; }
}
