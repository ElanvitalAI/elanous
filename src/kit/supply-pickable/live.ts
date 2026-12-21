// SUPPLY-KPI-PICKABLE-PER-IDLE live — the situation board's supply reading (kit/liaison live writes it into situation.json · BRD's
// rights turn reads `pickablePerIdle` · `eln fed kpi` prints the saved line). Sources (local files only — no board walk here):
//   pickable  the fleet conductor read node's `supply` on <stateRoot>/loop-agents/fleet-conductor/candidates.json (its own admission ⊕
//             busy check · every tick) — unread / stale / a board it could not read → UNMEASURED
//   idle      <stateRoot>/idle-hands/last.json measures.idleHands (IDLE-HANDS-MEASURE) ⊕ the same candidates.json capacity.room
// Freshness is BRD's policy (graphs/loop-agents/brd/agent.yaml pickable_source_fresh_min) · the floor is throughput-targets.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { idleBodies, pickablePerIdle, type IdleBodies } from './index.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const readJson = (p: string): any => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

export interface SupplyPickablePolicy { readonly floor: number | null; readonly freshMin: number | null }
/** BRD's freshness (agent.yaml policies.pickable_source_fresh_min) ⊕ the floor (throughput-targets pickable_per_idle) · unreadable = null. */
export function supplyPickablePolicy(repoRoot = REPO_ROOT): SupplyPickablePolicy {
  try {
    const ay = require('../../loop-agent/v3/agent-yaml.js') as typeof import('../../loop-agent/v3/agent-yaml.js');
    const p = ay.lintAgentDir(join(repoRoot, 'graphs/loop-agents/brd')).compiled?.policies ?? {};
    const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
    return { floor: num(p.pickable_per_idle_min) ?? ay.standingThroughputTarget('pickable_per_idle'), freshMin: num(p.pickable_source_fresh_min) };
  } catch { return { floor: null, freshMin: null }; }
}

/** a reading is fresh when its age is within freshMin — a time in the future beyond one minute of clock skew is not fresh (r1f s2) */
const SKEW_MS = 60_000; // not-policy: clock-skew tolerance between hosts writing these files
export const fresh = (at: unknown, nowMs: number, freshMin: number | null): boolean => {
  if (freshMin === null || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return false;
  const age = nowMs - Date.parse(at);
  return age >= -SKEW_MS && age <= freshMin * 60_000;
};

export interface SupplyPickableReading {
  readonly pickablePerIdle: number | null; readonly pickableGoals: number | null; readonly idleBodies: IdleBodies | null;
  readonly pickableWhy: Readonly<Record<string, number>> | null; readonly pickableFloor: number | null; readonly why?: string;
}
/** One reading from the conductor's own output · any unread / stale side = null (UNMEASURED), never 0. */
export function liveSupplyPickable(stateRoot: string, nowMs: number, pol: SupplyPickablePolicy = supplyPickablePolicy()): SupplyPickableReading {
  const cand = readJson(join(stateRoot, 'loop-agents', 'fleet-conductor', 'candidates.json'));
  const candFresh = !!cand && fresh(cand.at, nowMs, pol.freshMin);
  const ih = readJson(join(stateRoot, 'idle-hands', 'last.json'));
  const hands = ih && fresh(ih.at, nowMs, pol.freshMin) && typeof ih.measures?.idleHands === 'number' ? ih.measures.idleHands as number : null;
  const room = candFresh && typeof cand.capacity?.room === 'number' ? cand.capacity.room as number : null;
  const idle = idleBodies(hands, room);
  const s = candFresh ? cand.supply : null;
  const pickable = s && s.read === true && typeof s.pickable === 'number' && fresh(s.at, nowMs, pol.freshMin) ? s.pickable as number : null;
  const why = !cand ? 'fleet conductor candidates.json unread' : !candFresh ? 'fleet conductor candidates.json stale'
    : !s ? 'fleet conductor has written no supply reading' : pickable === null ? (s.unread === 'ledger-unreadable' ? 'fleet conductor ledger unreadable' : s.unread === 'ledger-absent' ? 'fleet conductor ledger not written yet' : 'fleet conductor could not read every board') : undefined;
  return { pickablePerIdle: pickablePerIdle(pickable, idle.idle), pickableGoals: pickable, idleBodies: idle, pickableWhy: s && typeof s.why === 'object' ? s.why : null, pickableFloor: pol.floor, ...(why ? { why } : {}) };
}
