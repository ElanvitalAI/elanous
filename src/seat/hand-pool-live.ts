// FEDERATION HAND POOL — live wiring. No ledger of its own: seat registry ⊕ federation.yaml (hands · home), the release
// checklist (owner · status · claim history), main's landed PRs (git log), els panes (SEAT-STATE-ENUM state · since).
// Every source is fail-soft: an unreadable one contributes nothing, so the view degrades to «fewer facts», never a throw.

import { loadSeatAssignPolicy } from './seat-assign-policy.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { readHqMailStreamHeartbeats } from '../kit/remote-hand/hq-mail-stream.js';
import { spawnSync } from 'node:child_process';
import { buildHandPool, type HandPoolEntry, type PoolPane } from './hand-pool.js';

const LANDED_WINDOW = '48.hours';

/** `(#40072)` in main's subjects of the window → the landed PR numbers. */
export function landedPrsFromSubjects(subjects: string): Set<number> {
  const out = new Set<number>();
  for (const m of subjects.matchAll(/\(#(\d{3,6})\)/g)) out.add(Number(m[1]));
  return out;
}

/** A pane's seat: its own `seat` field, else the `/seats/<SEAT>` folder of its cwd (a remote els host lists its panes
 *  without a seat — REMOTE-HAND-TABS 11-29: the msb1 hand HAND-17 read as «no pane»). */
export function paneSeatOf(pane: { seat?: unknown; cwd?: unknown }): string | undefined {
  if (typeof pane.seat === 'string' && pane.seat) return pane.seat.toUpperCase();
  if (typeof pane.cwd !== 'string') return undefined;
  const m = /\/seats\/([A-Za-z][A-Za-z0-9_-]{0,63})\/?$/.exec(pane.cwd);
  return m ? m[1]!.toUpperCase() : undefined;
}

/** els panes → seat → {state, since}: the busiest pane wins when a seat has two. A pane still under a renamed seat's old
 *  name counts for the new name (HAND-NAME-GENERAL aliases · 11-29 16:2x: 14 renamed hands HAND-03~16 read as «no pane»
 *  while their TC-H-* tabs idled outside the pool). */
export function paneStatesOf(panes: readonly { seat?: unknown; cwd?: unknown; status?: unknown; host?: unknown; model?: unknown; lastEventAtMs?: unknown; stalled?: unknown }[],
  aliases: ReadonlyMap<string, string> = new Map()): Map<string, PoolPane> {
  const rank = (state: string): number => (state === 'EXITED' ? 0 : state === 'IDLE' ? 1 : 2);
  const out = new Map<string, PoolPane>();
  for (const pane of panes) {
    const raw = paneSeatOf(pane);
    if (!raw) continue;
    const status = pane.status as { state?: unknown; since?: unknown } | undefined;
    if (!status || typeof status.state !== 'string' || typeof status.since !== 'number') continue;
    const seat = aliases.get(raw) ?? raw;
    const prev = out.get(seat);
    // WORKER-UNIFY-V2 profile: the pane's host ⊕ observed model ⊕ last event ⊕ the origin's stall decision ride on the hand row.
    const facts = {
      ...(typeof pane.host === 'string' && pane.host ? { host: pane.host } : {}),
      ...(typeof (pane as { address?: unknown }).address === 'string' && (pane as { address: string }).address ? { address: (pane as { address: string }).address } : {}),
      ...(typeof pane.model === 'string' && pane.model ? { model: pane.model } : {}),
      ...(typeof pane.lastEventAtMs === 'number' && Number.isFinite(pane.lastEventAtMs) ? { lastEventAtMs: pane.lastEventAtMs } : {}),
      ...(typeof pane.stalled === 'boolean' ? { stalled: pane.stalled } : {}),
    };
    if (!prev || rank(status.state) > rank(prev.state)) out.set(seat, { state: status.state, since: status.since, ...facts });
  }
  return out;
}

/** The seat registry's alias map (old name → general name) · unreadable = none. */
function liveAliases(stateRoot: string): ReadonlyMap<string, string> {
  try {
    const reg = require('../loops/seat-registry.js') as typeof import('../loops/seat-registry.js');
    return reg.registryAliasMap(reg.seatRegistryPath(stateRoot));
  } catch { return new Map(); }
}

function idleCloseHours(): number | undefined {
  try {
    const { getUserConfig } = require('../user-config/reader.js') as typeof import('../user-config/reader.js');
    const value = (getUserConfig().raw?.federation as { handPool?: { idleCloseHours?: unknown } } | undefined)?.handPool?.idleCloseHours;
    return typeof value === 'number' && value > 0 ? value : undefined;
  } catch { return undefined; }
}

export async function liveHandPool(input: { panes?: readonly { seat?: unknown; cwd?: unknown; status?: unknown; host?: unknown; model?: unknown; lastEventAtMs?: unknown; stalled?: unknown }[] | null; now?: number; cwd?: string; home?: string; stateRoot?: string;
  /** FED-SNAPSHOT-SINGLE-FLIGHT light path: the landed PRs from a local source — given, no `git log` runs. */
  landedPrs?: ReadonlySet<number> } = {}): Promise<HandPoolEntry[]> {
  const now = input.now ?? Date.now();
  const { declaredFederationSeats, isDeclaredDynamicHandSeat } = require('../msg/seat-mail-trust.js') as typeof import('../msg/seat-mail-trust.js');
  const { loadFederationLadder } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
  const { resolveSeatStateRoot } = require('../loops/msg-wake.js') as typeof import('../loops/msg-wake.js');
  const stateRoot = input.stateRoot ?? resolveSeatStateRoot();
  const lookupDeps = {
    stateRoot,
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(input.home ? { home: input.home } : {}),
  };
  const seats = new Set<string>((() => { try { return declaredFederationSeats(lookupDeps); } catch { return new Set<string>(); } })());
  const ladder = loadFederationLadder({ ...(input.cwd ? { cwd: input.cwd } : {}), ...(input.home ? { home: input.home } : {}) });
  let cells: Parameters<typeof buildHandPool>[0]['cells'] = [];
  let history: Parameters<typeof buildHandPool>[0]['history'] = [];
  try {
    const { listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
    // WORK-NEXT-AFTER-CUT — the board hands work on (claims after a cut land on the next scheduled board).
    const { workingBoardVersion } = require('../release-loop/working-version.js') as typeof import('../release-loop/working-version.js');
    const list = listChecklist(workingBoardVersion());
    cells = list.items;
    history = list.history;
  } catch { /* no checklist → no cells */ }
  let landedPrs = new Set<number>(input.landedPrs ?? []);
  if (!input.landedPrs) {
    const git = spawnSync('git', ['log', 'origin/main', `--since=${LANDED_WINDOW}`, '--format=%s'], { cwd: input.cwd ?? process.cwd(), encoding: 'utf8', timeout: 10_000 });
    if (git.status === 0) landedPrs = landedPrsFromSubjects(git.stdout);
  }
  // OWNER-IDLE-WAKE: an unreadable pane list (null) is «unknown», not «no panes» — the ledgers alone decide then.
  let panes: readonly { seat?: unknown; cwd?: unknown; status?: unknown; host?: unknown; model?: unknown; lastEventAtMs?: unknown; stalled?: unknown }[] | null | undefined = input.panes;
  if (panes === undefined) { // null = the caller already asked and could not read it: a second read would wait for the same host again
    try { panes = await (require('../els/federation-client.js') as typeof import('../els/federation-client.js')).federationPanesForPool(); } catch { panes = null; }
  }
  const hours = idleCloseHours();
  const aliases = liveAliases(stateRoot);
  const paneStates = panes ? paneStatesOf(panes, aliases) : undefined;
  // FED-DYNAMIC-HANDS-SEAT-LOOKUP: live panes matching `dynamic.hands.match` join the pool even before the next export.
  if (paneStates) {
    for (const seat of paneStates.keys()) {
      if (!seats.has(seat) && isDeclaredDynamicHandSeat(seat, lookupDeps)) seats.add(seat);
    }
  }
  let writerWindowMs: number | undefined;
  try { writerWindowMs = loadSeatAssignPolicy().wip1.activeWindowMs; } catch { /* no WIP policy → use the remaining pool facts */ }
  // SEAT-POOL-IDLE-IGNORES-WIP — seats holding an active work lease are working, whatever their pane says.
  let wipLeaseSeats: ReadonlySet<string> | undefined;
  try {
    const leaseMod = require('../nexus/cell-writer-lease.js') as typeof import('../nexus/cell-writer-lease.js');
    wipLeaseSeats = leaseMod.activeWipSeats(leaseMod.fileLeaseStore(leaseMod.cellWriterLeasePath(effectiveInstanceRoot())).read(), now, leaseMod.writerLeaseSilenceMin());
  } catch { /* no readable lease ledger → the remaining pool facts decide */ }
  const rawHeartbeats = readHqMailStreamHeartbeats(effectiveInstanceRoot(), now);
  const streamHeartbeats = new Map(rawHeartbeats);
  for (const [seat, at] of rawHeartbeats) {
    const current = aliases.get(seat);
    if (current) streamHeartbeats.set(current, Math.max(at, streamHeartbeats.get(current) ?? at));
  }
  const pool = buildHandPool({ now, seats, streamHeartbeats, ladder, cells, history, landedPrs, aliases, ...(wipLeaseSeats ? { wipLeaseSeats } : {}),
    ...(writerWindowMs !== undefined ? { writerWindowMs } : {}), ...(paneStates ? { panes: paneStates } : {}), ...(hours ? { idleCloseHours: hours } : {}) });
  // SEAT-AREA-GUARD — a seat whose role says pool: false (graphs/policies/seat-roles.yaml) is not a hand, whatever its depth.
  // Pool seats with areas (MK · UX) stay; which cells fit them is the area rule at every pairing site (kit/seat-area).
  try {
    const sa = require('../kit/seat-area/index.js') as typeof import('../kit/seat-area/index.js');
    const { policy } = sa.liveSeatRoles();
    return pool.filter((h) => sa.isPoolSeat(h.seat, policy));
  } catch { return pool; }
}
