// WORKER-UNIFY-STALL-DOOR-ONE (WORKER-UNIFY §2-7 · #42891 연계) — a stalled worker of any kind is recovered through the ONE
// stop door: the id space `worker:<registry id>` (agent/stop-request.ts) routes to {@link workerStopDoor}. The door asks the
// HOLDERS of this process — the unified registry (live stop handles it registered: shell · CLI tab · child harness) and the
// agent bridge (subagents it spawned) — and only the holder of the worker's live handle stops it (the row → failed ⊕ one
// completion ⊕ one stop-ledger row). A row registered by another process is refused not-owner: never reported stopped while
// its process runs on. {@link sweepStalledWorkers} is the automatic caller — every process that holds workers sweeps its own
// (els serve reap tick · the agent bridge's process via {@link startStallSweep}).
//
// 세 얼굴 —
//  · 관측: the stop-ledger row (who · target · reason «stalled: no beat for Nm» · outcome) ⊕ debug `worker.stall-door`.
//  · 판단 근거: graphs/policies/worker-fleet.yaml `stall_door` — reap_kinds (kinds that beat) · reap_after_min · sweep_every_sec.
//    A worker that never beat is never auto-reaped (a quiet long shell command is work, not a stall).
//  · 수복과 인계: the holder's stop handle ends the runtime · the completion reaches the owner on the one completion path.
import { existsSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { judgeStop } from '../agent/stop-door.js';
import { requestStop, type StopDoor, type StopRequestResult } from '../agent/stop-request.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { WorkerKind } from '../nexus/worker-registry/types.js';
import { workerProfilePolicyPath } from './profile.js';

export interface StallDoorPolicy {
  readonly reapKinds: readonly WorkerKind[];
  readonly reapAfterMin: number;
  readonly sweepEverySec: number;
}

/** One process-local holder of live worker handles. */
export interface StallHolder {
  owns(id: string): boolean;
  stop(id: string, reason: string): boolean;
}

/** The holders this process registered for the plain `worker:` door (els serve's own registry · any process that holds live
 *  handles without an agent bridge). The default door asks these ⊕ the active bridge (agent/stop-request.ts). */
const processHolders = new Set<{ readonly holder: StallHolder; readonly store: Pick<WorkerRegistryStore, 'getWorker'> }>();
export function holdWorkersInProcess(holder: StallHolder, store: Pick<WorkerRegistryStore, 'getWorker'>): { release(): void } {
  const entry = { holder, store };
  processHolders.add(entry);
  return { release: () => { processHolders.delete(entry); } };
}
export function processWorkerHolders(): readonly { readonly holder: StallHolder; readonly store: Pick<WorkerRegistryStore, 'getWorker'> }[] {
  return [...processHolders];
}

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Parse `stall_door:` of worker-fleet.yaml. Invalid or absent = null (no sweep — never a guessed threshold). */
export function parseStallDoorPolicy(text: string): StallDoorPolicy | null {
  const doc = parseYaml(text) as { stall_door?: { reap_kinds?: unknown; reap_after_min?: unknown; sweep_every_sec?: unknown } } | null;
  const block = doc?.stall_door;
  if (!block || !Array.isArray(block.reap_kinds) || !block.reap_kinds.every((k) => typeof k === 'string' && k)) return null;
  if (!positive(block.reap_after_min) || !positive(block.sweep_every_sec)) return null;
  return { reapKinds: block.reap_kinds as WorkerKind[], reapAfterMin: block.reap_after_min, sweepEverySec: block.sweep_every_sec };
}

export function loadStallDoorPolicy(path = workerProfilePolicyPath()): StallDoorPolicy | null {
  try { return existsSync(path) ? parseStallDoorPolicy(readFileSync(path, 'utf8')) : null; } catch { return null; }
}

const TERMINAL = new Set(['done', 'failed']);

/** The `worker:` door of this process — the holder of the live handle stops it; a row no holder owns is not-owner. */
export function workerStopDoor(holders: readonly StallHolder[], store: Pick<WorkerRegistryStore, 'getWorker'> & Partial<Pick<WorkerRegistryStore, 'settling'>>, opts: { readonly sweep?: boolean } = {}): StopDoor {
  return (id, req) => {
    const row = store.getWorker(id);
    // An owned row is compared with the requester (judgeStop · fail-closed: no requester → requester-unknown). Only the
    // automatic sweep (opts.sweep · its own process's holders, after a conditional stall claim) skips the owner comparison.
    const owned = !opts.sweep && row?.owner ? { owner: row.owner, ...(req.requester !== undefined ? { requester: req.requester } : {}) } : {};
    const verdict = judgeStop({ kind: 'worker', id, exists: Boolean(row), ended: row ? TERMINAL.has(row.actualState) : false, reason: req.reason, ...owned });
    // Not in a list that was begun anew a short while ago: it may run, so this is no «there is none».
    if (verdict.refused === 'not-found' && store.settling?.()) return { ...verdict, refused: 'cannot-tell' };
    if (!verdict.stopped) return verdict;
    const holder = holders.find((h) => h.owns(id));
    if (!holder) return { ...verdict, stopped: false, refused: 'not-owner' };
    try {
      return holder.stop(id, req.reason) ? verdict : { ...verdict, stopped: false, failed: 'signal-failed' };
    } catch {
      return { ...verdict, stopped: false, failed: 'signal-failed' };
    }
  };
}

export interface StallSweepResult {
  readonly reaped: readonly StopRequestResult[];
  /** Working past reap_after_min but not auto-reaped (kind without beats · never beat · held by another process). */
  readonly quiet: readonly string[];
}

/** One sweep: every working row of a beating kind, with a beat, held here, silent past reap_after_min → the `worker:` door. */
export async function sweepStalledWorkers(input: {
  readonly holders: readonly StallHolder[];
  readonly store: Pick<WorkerRegistryStore, 'getWorker' | 'listWorkers' | 'hasEvent' | 'claimStalled' | 'releaseStalled'>;
  readonly policy: StallDoorPolicy;
  readonly nowMs: number;
  readonly who: string;
  readonly ledgerPath?: string;
}): Promise<StallSweepResult> {
  const { policy, nowMs } = input;
  const limitMs = policy.reapAfterMin * 60_000;
  const stale = (id: string): boolean => {
    const row = input.store.getWorker(id);
    return Boolean(row && (row.actualState === 'working' || row.actualState === 'stalled') && Number.isFinite(Date.parse(row.updatedAt)) && nowMs - Date.parse(row.updatedAt) > limitMs);
  };
  const old = input.store.listWorkers().filter((row) => stale(row.id));
  const door = workerStopDoor(input.holders, input.store, { sweep: true });
  const reaped: StopRequestResult[] = [];
  const quiet: string[] = [];
  for (const row of old) {
    if (!policy.reapKinds.includes(row.kind) || !input.store.hasEvent(row.id, 'tool') || !input.holders.some((h) => h.owns(row.id))) { quiet.push(row.id); continue; }
    // The decision is one conditional write (working ∧ no beat since the cutoff → stalled): a beat from any process that
    // lands first — also one that arrived while an earlier stop of this sweep was in progress — keeps the worker running.
    if (!input.store.claimStalled(row.id, new Date(nowMs - limitMs).toISOString())) continue;
    const silentMin = Math.floor((nowMs - Date.parse(row.updatedAt)) / 60_000);
    const result = await requestStop({ who: input.who, target: `worker:${row.id}`, reason: `stalled: no beat for ${silentMin}m (reap_after_min ${policy.reapAfterMin})` },
      { worker: door }, { ...(input.ledgerPath ? { ledgerPath: input.ledgerPath } : {}), now: () => new Date(nowMs) });
    // A stop that did not land (signal failed · holder gone) hands the claim back: the row reads working and the next sweep retries.
    if (!result.outcome.stopped) { try { input.store.releaseStalled(row.id); } catch { /* the row stays stalled — visible on the badge */ } }
    reaped.push(result);
  }
  if (old.length) {
    try { debug.log('worker.stall-door', 'swept', { reaped: reaped.map((r) => r.row.target), quiet: quiet.length }); } catch { /* fail-open */ }
  }
  return { reaped, quiet };
}

/** Run the sweep every `sweep_every_sec` in this process (unref'd · one sweep at a time). Invalid policy = a warning, no sweep. */
/** STALL-DOOR-CROSS-PROCESS-2 — the process that owns the live handle acks pending remote stops. */
export async function ackPendingRemoteStops(input: {
  readonly holders: readonly StallHolder[];
  readonly store: Pick<WorkerRegistryStore, 'getWorker' | 'pendingRemoteStops' | 'ackRemoteStop'>;
  readonly ledgerPath?: string;
}): Promise<readonly StopRequestResult[]> {
  let pendingRows: readonly { readonly workerId: string; readonly who: string; readonly reason: string }[];
  try {
    pendingRows = input.store.pendingRemoteStops();
  } catch (error) {
    try { debug.log('worker.stall-door', 'remote-stop-read-failed', { error: String(error).slice(0, 160) }, { level: 'warn' }); } catch { /* fail-open */ }
    return [];
  }
  const acked: StopRequestResult[] = [];
  for (const pending of pendingRows) {
    const row = input.store.getWorker(pending.workerId);
    const ownedHere = input.holders.some((holder) => holder.owns(pending.workerId));
    const alreadyEnded = Boolean(row && TERMINAL.has(row.actualState));
    if (!ownedHere && !alreadyEnded) continue;
    const result = await requestStop(
      { who: pending.who, target: `worker:${pending.workerId}`, reason: pending.reason },
      { worker: workerStopDoor(input.holders, input.store, { sweep: true }) },
      { ...(input.ledgerPath ? { ledgerPath: input.ledgerPath } : {}) },
    );
    if (result.outcome.stopped || result.outcome.alreadyEnded) {
      try {
        if (input.store.ackRemoteStop(pending.workerId)) acked.push(result);
      } catch (error) {
        try { debug.log('worker.stall-door', 'remote-stop-ack-failed', { workerId: pending.workerId, error: String(error).slice(0, 160) }, { level: 'warn' }); } catch { /* fail-open */ }
      }
    }
  }
  return acked;
}

export function startStallSweep(input: { readonly store: Pick<WorkerRegistryStore, 'getWorker' | 'listWorkers' | 'hasEvent' | 'claimStalled' | 'releaseStalled' | 'pendingRemoteStops' | 'ackRemoteStop'>; readonly holders: readonly StallHolder[]; readonly who: string; readonly now?: () => number }): { stop(): void } {
  const policy = loadStallDoorPolicy();
  if (!policy) {
    try { debug.log('worker.stall-door', 'policy-missing', { who: input.who, why: 'worker-fleet.yaml stall_door missing or invalid — stalled workers are not auto-recovered' }, { level: 'warn' }); } catch { /* fail-open */ }
    return { stop() {} };
  }
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void ackPendingRemoteStops({ holders: input.holders, store: input.store })
      .then(() => sweepStalledWorkers({ holders: input.holders, store: input.store, policy, nowMs: input.now ? input.now() : Date.now(), who: input.who }))
      .catch((error: unknown) => { try { debug.log('worker.stall-door', 'sweep-failed', { who: input.who, error: String(error).slice(0, 160) }, { level: 'warn' }); } catch { /* fail-open */ } })
      .finally(() => { busy = false; });
  }, policy.sweepEverySec * 1000);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
