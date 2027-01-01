// SUBAGENT-WIP-INVISIBLE (0.4.4 · TC) — a worker waiting on its own live children is working, not idle.
//
// S: a hand's Agent spawns are registry rows (AGENT-AS-WORKER · role child · `parent` = the calling turn).
// C: 12-02 22:2x msb1 HAND-T7 — the parent hand waited on 3 background subagents; the idle knock read WIP 0 and claimed a
//    new P0 cell (MSB1-MAINT-1204-RECEIPTS) on top of them, and the parent lost the children's results and task ids.
// Q: from the registry alone, is this worker still waiting on children it spawned?
// A: this pure rule. A child row names its parent seat (`capabilities.parentSeat`, stamped at spawn by the seat's bridge) or
//    its parent id (`parent`). Live = working | needs-approval with a heartbeat fresher than profile.heartbeat_stale_min — a
//    child that stopped beating never holds its parent forever. The same rule feeds the profile (idle → working) and both
//    pull doors (`eln work next` · the TUI idle knock) → «continue · waiting on N subagents», never a new claim.
//
// 세 얼굴: 관측 = `eln work workers` (state working · waitingOn) ⊕ the work-next line · 판단 근거 = this rule ⊕
//          worker-fleet.yaml profile.heartbeat_stale_min · 수복과 인계 = an unreadable registry is «not waiting» (the pull
//          goes on as before) · `childIdsOf` lists every child id (ended too) so a restarted parent recovers its task ids.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RegistryFacts } from './profile.js';

const LIVE_CHILD_STATES: readonly string[] = ['working', 'needs-approval'];

export interface WaitingOnChildren {
  readonly waitingOn: number;
  readonly childIds: readonly string[];
}

const up = (s: string): string => s.trim().toUpperCase();

function parentSeatOf(row: Pick<RegistryFacts, 'capabilitiesJson'>): string | null {
  try {
    const c = JSON.parse(row.capabilitiesJson ?? '{}') as { parentSeat?: unknown };
    return typeof c.parentSeat === 'string' && c.parentSeat.trim() ? up(c.parentSeat) : null;
  } catch { return null; }
}

/** Is `row` a child of the worker known by `keys` (seat names · registry ids)? */
function isChildOf(row: RegistryFacts, keys: ReadonlySet<string>): boolean {
  if (keys.has(up(row.id))) return false;
  const seat = parentSeatOf(row);
  if (seat !== null && keys.has(seat)) return true;
  return row.parent !== null && keys.has(up(row.parent));
}

/** Every child id of the worker (live and ended) — the task ids a restarted parent reads back. */
export function childIdsOf(rows: readonly RegistryFacts[], keys: readonly string[]): string[] {
  const set = new Set(keys.map(up));
  return rows.filter((r) => isChildOf(r, set)).map((r) => r.id);
}

/** Pure: the worker's live children (non-terminal · heartbeat within `staleMin`). */
export function liveChildrenOf(rows: readonly RegistryFacts[], keys: readonly string[],
  opts: { readonly nowMs: number; readonly staleMin: number }): WaitingOnChildren {
  const set = new Set(keys.map(up));
  const staleMs = opts.staleMin * 60_000;
  const childIds = rows.filter((r) => {
    if (!isChildOf(r, set) || !LIVE_CHILD_STATES.includes(r.actualState)) return false;
    const at = Date.parse(r.updatedAt);
    return Number.isFinite(at) && opts.nowMs - at <= staleMs;
  }).map((r) => r.id);
  return { waitingOn: childIds.length, childIds };
}

export const waitingOnLine = (w: WaitingOnChildren): string =>
  `continue · waiting on ${w.waitingOn} subagent${w.waitingOn === 1 ? '' : 's'} (${w.childIds.join(', ')}) — `
  + 'read their results (AgentOutput) before you take a new cell';

/** This host's registry rows · null when unreadable (the caller treats it as «not waiting» · fail-open). */
export function readLocalRegistryRows(): RegistryFacts[] | 'cannot-tell' | null {
  try {
    const { WorkerRegistryStore } = require('../nexus/worker-registry/store.js') as typeof import('../nexus/worker-registry/store.js');
    const { nexusRootDir } = require('../nexus/paths.js') as typeof import('../nexus/paths.js');
    const path = join(nexusRootDir(), 'worker-registry.sqlite');
    if (!existsSync(path)) return [];
    const store = new WorkerRegistryStore(path);
    try { const rows = store.listWorkers(); return store.settling() ? 'cannot-tell' : rows; } finally { store.close(); }
  } catch { return null; }
}

/** Live: is `seat` waiting on live children in this host's registry? null = registry or policy unreadable. */
export function liveSeatWaitingOn(seat: string, nowMs = Date.now()): WaitingOnChildren | null {
  const rows = readLocalRegistryRows();
  if (rows === null) return null;
  // Emptied by a repair a short while ago: its children may run without being in the list. It waits instead of starting the work a second time.
  if (rows === 'cannot-tell') return { waitingOn: 1, childIds: ['cannot tell yet: the worker list was begun anew'] };
  const { loadWorkerProfilePolicy } = require('./profile.js') as typeof import('./profile.js');
  const policy = loadWorkerProfilePolicy();
  if (!policy) return null;
  return liveChildrenOf(rows, [seat], { nowMs, staleMin: policy.heartbeatStaleMin });
}
