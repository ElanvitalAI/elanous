import { join } from 'node:path';
import { readJudgeStage } from '../judge-queue/stage-owner.js';
// Judge workers return gate-remote receipts. Only the butler has the sign port.
import { opsNumber } from '../ops-values/reader.js';
import { judgeEvidenceDemand, judgeEvidenceStart } from '../stage-slots/judge-evidence.js';
import { hostCostClass } from '../resource-facts/cost-class.js';
import { resourceFacts } from '../resource-facts/index.js';
import { JUDGE_BODY_PURPOSES } from '../resource-facts/route.js';
import { matchesHostTags, type RoomHost } from './index.js';

export function judgeFleet(root: string, now: number, room: (lane: string) => readonly RoomHost[], registry: ReadonlySet<string>, raw = false) {
  const value = (key: string) => opsNumber('stage-slots.yaml#judge_evidence.' + key, root);
  const demand = judgeEvidenceDemand(root, now);
  const cap = demand?.cap ?? judgeEvidenceStart(root);
  const perHost = value('per_host');
  const costs = new Map(resourceFacts({ now: new Date(now) }).hosts.map(h => [h.host, hostCostClass(h)]));
  const bodies = new Map<string, RoomHost>();
  for (const lane of JUDGE_BODY_PURPOSES) {
    for (const h of room(lane)) {
      if (!registry.has(h.host) || h.hq || h.roles?.includes('hq') || !(h.free > 0)) continue;
      if (h.tags?.includes('role:mission-pad') || h.tags?.includes('role:judge-park')) continue;
      // A dual-role host has one flock pool. Its pregate admission takes precedence.
      if (!bodies.has(h.host)) bodies.set(h.host, { ...h, judgeRoute: lane, slotCap: Math.min(h.slotCap ?? h.free, perHost) });
    }
  }
  // REVIEW-LEAD-JUDGE-STAGE-OWNER: the stage owner's recorded decision sets the body limit; raw = the policy cap (demand forecast).
  const decision = raw ? null : readJudgeStage(join(root, 'loop-agents/judge-butler'), now)?.decision;
  const limit = demand?.cap === 0 ? 0 : decision ? decision.bodyLimit : cap;
  // Facts use test-run room independently; a recorded body limit cannot close that admission door.
  return { cap: demand?.queuedJobs ? Math.max(limit, judgeEvidenceStart(root)) : limit, factsCap: cap, bodies: limit === 0 ? [] : [...bodies.values()].sort((a, b) => (costs.get(a.host) ?? Infinity) - (costs.get(b.host) ?? Infinity)) };
}

export function liveJudgeFleet(root: string, now: number, raw = false) {
  const desk = require('./live.js') as typeof import('./live.js');
  const fleet = judgeFleet(root, now, lane => desk.liveRoom(lane, now, root), desk.deskRegistryHosts(now), raw);
  const kind = desk.loadJobKinds().kinds.get('sim-scene')!;
  return { ...fleet, bodies: fleet.bodies.filter(h => matchesHostTags(kind, h.tags)) };
}

// Paid bodies never subtract their own demand while the backlog still needs them.
export function liveJudgeDemand(root: string, now: number) {
  try {
    const demand = judgeEvidenceDemand(root, now);
    if (!demand) return undefined;
    const { bodies } = liveJudgeFleet(root, now, true);
    const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const unpaid = new Set(rf.resourceFacts({ now: new Date(now) }).hosts.filter(h => h.paid === false).map(h => h.host));
    const localRoom = bodies.reduce((n, h) => n + (unpaid.has(h.host) ? Math.min(h.free, h.slotCap ?? h.free) : 0), 0);
    return { ...demand, localRoom, blocked: demand.cap > localRoom ? 'host-room' : null };
  } catch { return undefined; }
}
