import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, watch } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../src/instance/resolve.js';

export interface RepairPrLandedEvent {
  schema: 1;
  prNumber: number;
  repairRunId: string;
  head: string;
  mergeSha: string;
  base: string;
  mergedAt: string;
}

export class RepairLandingRecoveryExhaustedError extends Error {
  constructor(message: string) { super(message); this.name = 'RepairLandingRecoveryExhaustedError'; }
}

export class RepairLandingHeadMismatchError extends Error {
  constructor(message: string) { super(message); this.name = 'RepairLandingHeadMismatchError'; }
}

function eventPath(prNumber: number, root = effectiveInstanceRoot()): string {
  return join(root, 'release', 'repair-pr-landings', `${prNumber}.json`);
}

function validateEvent(value: unknown, expectedPr?: number): RepairPrLandedEvent | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const event = value as Partial<RepairPrLandedEvent>;
  if (event.schema !== 1 || !Number.isSafeInteger(event.prNumber) || event.prNumber! < 1 ||
    (expectedPr !== undefined && event.prNumber !== expectedPr) || typeof event.repairRunId !== 'string' || !event.repairRunId.trim() ||
    typeof event.base !== 'string' || !event.base.trim() ||
    typeof event.head !== 'string' || !/^[0-9a-f]{40}$/i.test(event.head) ||
    typeof event.mergeSha !== 'string' || !/^[0-9a-f]{40}$/i.test(event.mergeSha) ||
    typeof event.mergedAt !== 'string' || !Number.isFinite(Date.parse(event.mergedAt))) return undefined;
  return event as RepairPrLandedEvent;
}

function readEvent(prNumber: number, root: string): RepairPrLandedEvent | undefined {
  try { return validateEvent(JSON.parse(readFileSync(eventPath(prNumber, root), 'utf8')), prNumber); }
  catch { return undefined; }
}

/** Called only after `pr land` confirms a merge. Rename publishes one complete event atomically. */
export function publishRepairPrLanded(event: RepairPrLandedEvent, root = effectiveInstanceRoot()): void {
  if (!validateEvent(event, event.prNumber)) throw new Error('invalid release repair PR landing event');
  const path = eventPath(event.prNumber, root);
  mkdirSync(join(root, 'release', 'repair-pr-landings'), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(event)}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

/** Event subscription used by the active repair node; checks before and after watcher setup to close the race. */
export async function waitForRepairPrLanded(prNumber: number, options: {
  repairRunId?: string;
  root?: string;
  signal?: AbortSignal;
  watchDirectory?: (directory: string, onEvent: () => void) => () => void;
  /** Re-query the authoritative PR state when the durable event is missing. `undefined` means it is not merged yet. */
  recover?: () => Promise<RepairPrLandedEvent | undefined>;
  expectedHead?: string;
  recoveryIntervalMs?: number;
  maxRecoveryFailures?: number;
} = {}): Promise<RepairPrLandedEvent> {
  if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error('repair PR number must be positive');
  const root = options.root ?? effectiveInstanceRoot();
  const directory = join(root, 'release', 'repair-pr-landings');
  const matches = (event: RepairPrLandedEvent | undefined) => {
    if (!event || (options.repairRunId !== undefined && event.repairRunId !== options.repairRunId) || event.base !== 'main') return undefined;
    if (options.expectedHead !== undefined && event.head !== options.expectedHead) {
      throw new RepairLandingHeadMismatchError(`repair PR #${prNumber} landed head ${event.head} differs from inspected head ${options.expectedHead}`);
    }
    return event;
  };
  const existing = matches(readEvent(prNumber, root));
  if (existing) return existing;
  if (options.signal?.aborted) throw new Error('repair PR landing wait aborted');
  const recoveryIntervalMs = options.recoveryIntervalMs ?? 30_000;
  const maxRecoveryFailures = options.maxRecoveryFailures ?? 3;
  if (options.recover && (!Number.isSafeInteger(recoveryIntervalMs) || recoveryIntervalMs < 1 ||
    !Number.isSafeInteger(maxRecoveryFailures) || maxRecoveryFailures < 1)) {
    throw new Error('repair PR landing recovery limits must be positive integers');
  }
  return new Promise<RepairPrLandedEvent>((resolve, reject) => {
    let closeWatcher: (() => void) | undefined;
    let recoveryTimer: ReturnType<typeof setInterval> | undefined;
    let watchSetupError: Error | undefined;
    let recoveryInFlight = false;
    let consecutiveRecoveryFailures = 0;
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      closeWatcher?.();
      if (recoveryTimer) clearInterval(recoveryTimer);
      options.signal?.removeEventListener('abort', aborted);
    };
    const check = () => {
      const event = matches(readEvent(prNumber, root));
      if (!event) return;
      cleanup();
      resolve(event);
    };
    const aborted = () => { cleanup(); reject(new Error('repair PR landing wait aborted')); };
    const startWatcher = () => {
      if (closed || closeWatcher) return;
      try {
        mkdirSync(directory, { recursive: true });
        if (options.watchDirectory) closeWatcher = options.watchDirectory(directory, check);
        else {
          const watcher = watch(directory, (_kind, filename) => {
            if (filename === null || filename.toString() === `${prNumber}.json`) check();
          });
          closeWatcher = () => watcher.close();
        }
        watchSetupError = undefined;
        check();
      } catch (error) {
        watchSetupError = error instanceof Error ? error : new Error(String(error));
      }
    };
    const recover = async () => {
      if (!options.recover || closed || recoveryInFlight) return;
      recoveryInFlight = true;
      try {
        startWatcher();
        if (closed) return;
        const event = await options.recover();
        if (closed) return;
        if (!event) {
          if (watchSetupError) throw watchSetupError;
          consecutiveRecoveryFailures = 0;
        } else {
          if (event.prNumber !== prNumber || (options.repairRunId !== undefined && event.repairRunId !== options.repairRunId)) {
            throw new Error('recovered repair PR landing event identity mismatch');
          }
          if (event.base !== 'main') throw new Error('recovered repair PR landing event base mismatch');
          if (options.expectedHead !== undefined && event.head !== options.expectedHead) {
            throw new RepairLandingHeadMismatchError(`recovered repair PR head ${event.head} differs from inspected head ${options.expectedHead}`);
          }
          publishRepairPrLanded(event, root);
          consecutiveRecoveryFailures = 0;
          check();
        }
      } catch (error) {
        if (closed) return;
        if (error instanceof RepairLandingHeadMismatchError) {
          cleanup();
          reject(error);
          return;
        }
        consecutiveRecoveryFailures++;
        if (consecutiveRecoveryFailures >= maxRecoveryFailures) {
          cleanup();
          reject(new RepairLandingRecoveryExhaustedError(`repair PR #${prNumber} (run ${options.repairRunId ?? 'unspecified'}) landing recovery exhausted after ${consecutiveRecoveryFailures} attempts: ${String(error).slice(0, 240)}`));
        }
      } finally { recoveryInFlight = false; }
    };
    options.signal?.addEventListener('abort', aborted, { once: true });
    startWatcher();
    check();
    if (watchSetupError && !options.recover) {
      cleanup();
      reject(watchSetupError);
    } else if (options.recover && !closed) {
      recoveryTimer = setInterval(() => { void recover(); }, recoveryIntervalMs);
      void recover();
    }
  });
}

// ── WIP1-RELEASE-MERGED-LAND-REPAIR: close LAND-REPAIR-N in one reconcile / land-graph tick ──

export interface RepairPrStatus {
  readonly state: string;
  readonly mergedAt?: string | null;
}

export interface OpenRepairCell {
  readonly id: string;
  readonly status: string;
  readonly evidence?: string;
}

export interface ReconcileRepairCellOutcome {
  readonly id: string;
  readonly pr: number;
  readonly state: 'done' | 'open' | 'closed' | 'unknown' | 'close-failed';
  readonly action: 'closed' | 'would-close' | 'unchanged' | 'close-failed';
  readonly why: string;
}

export interface ReconcileMergedRepairCellsDeps {
  /** Read the active board's version and cells · null = no active board. */
  board(): { readonly version: string; readonly items: readonly OpenRepairCell[] } | null;
  /** Read PR status (e.g. from `d.prNow(pr)` or `gh pr view`) · null = unknown. */
  prStatus(pr: number): Promise<RepairPrStatus | null> | RepairPrStatus | null;
  /** Transition `LAND-REPAIR-N` to `done` on the board ledger. */
  markDone(version: string, id: string, evidence: string, why: string): void;
}

export interface ReconcileMergedRepairCellsResult {
  readonly version?: string;
  readonly closed: readonly ReconcileRepairCellOutcome[];
  readonly outcomes: readonly ReconcileRepairCellOutcome[];
  readonly error?: string;
}

const REPAIR_CELL_RE = /^LAND-REPAIR-(\d+)(?:-\d+)?$/iu;
const EVIDENCE_PR_RE = /^pr:(\d+)\s*$/gmu;

/** Extract PR number `N` from a repair cell identifier (`LAND-REPAIR-N` or `LAND-REPAIR-N-k`). */
export function parseRepairPrNumber(cellId: string): number | null {
  const m = REPAIR_CELL_RE.exec(cellId.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Extract structured `pr:<N>` evidence references from a cell's evidence text. */
export function evidencePrNumbers(evidence: string | undefined): number[] {
  const out: number[] = [];
  for (const m of (evidence ?? '').matchAll(EVIDENCE_PR_RE)) {
    const n = Number.parseInt(m[1]!, 10);
    if (Number.isSafeInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * Return the merged PR number for a cell that should release WIP-1 / be skipped by `work next`,
 * or null if the cell still represents unmerged work.
 */
export function cellMergedPrNumber(
  cell: { readonly id: string; readonly evidence?: string },
  prMerged: (pr: number) => boolean,
  openPrNumbers?: ReadonlySet<number>,
): number | null {
  const repairPr = parseRepairPrNumber(cell.id);
  if (repairPr !== null) {
    try { if (prMerged(repairPr)) return repairPr; } catch { /* fail open */ }
  }
  const cited = evidencePrNumbers(cell.evidence);
  if (cited.length === 0) return null;
  if (openPrNumbers && cited.some((pr) => openPrNumbers.has(pr) && !prMerged(pr))) return null;
  for (const pr of cited) {
    try { if (prMerged(pr)) return pr; } catch { /* fail open */ }
  }
  return null;
}

function appendMergedEvidence(existing: string | undefined, pr: number): string {
  const lines = (existing ?? '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  const prLine = `pr:${pr}`;
  const mergedLine = `merged:#${pr}`;
  if (!lines.some((l) => l.trim() === prLine)) lines.push(prLine);
  if (!lines.some((l) => l.trim() === mergedLine)) lines.push(mergedLine);
  return lines.join('\n');
}

/**
 * Reconcile open (`yellow` / `red`) `LAND-REPAIR-N` cells against PR statuses in a single tick.
 * Any `LAND-REPAIR-N` whose PR `#N` reports `MERGED` transitions to `done` (in `live` mode) and
 * is returned with `state: 'done'`.
 */
export async function reconcileMergedLandRepairCells(
  deps: ReconcileMergedRepairCellsDeps,
  opts: { readonly live?: boolean; readonly startAfterPr?: number } = {},
): Promise<ReconcileMergedRepairCellsResult> {
  const live = opts.live !== false;
  let board: { readonly version: string; readonly items: readonly OpenRepairCell[] } | null;
  try {
    board = deps.board();
  } catch (err) {
    return { closed: [], outcomes: [], error: `board unreadable: ${String(err)}` };
  }
  if (!board) return { closed: [], outcomes: [], error: 'no current board' };

  const statusCache = new Map<number, RepairPrStatus | null>();
  const readPr = async (pr: number): Promise<RepairPrStatus | null> => {
    if (statusCache.has(pr)) return statusCache.get(pr) ?? null;
    let status: RepairPrStatus | null = null;
    try {
      status = await deps.prStatus(pr);
    } catch {
      status = null;
    }
    statusCache.set(pr, status);
    return status;
  };

  const outcomes: ReconcileRepairCellOutcome[] = [];
  const closed: ReconcileRepairCellOutcome[] = [];

  const pending = board.items.filter(item => (item.status === 'yellow' || item.status === 'red') && parseRepairPrNumber(item.id) !== null);
  const after = opts.startAfterPr;
  const cursorIndex = after === undefined ? -1 : pending.findIndex(item => parseRepairPrNumber(item.id) === after);
  // The last examined cell may have been closed and removed from the board. Continue
  // at the next greater PR instead of restarting at the front of a stable open list.
  const nextIndex = after === undefined || cursorIndex >= 0 ? -1 : pending.reduce((best, item, index) => {
    const number = parseRepairPrNumber(item.id)!;
    const previous = best < 0 ? Infinity : parseRepairPrNumber(pending[best]!.id)!;
    return number > after && number < previous ? index : best;
  }, -1);
  const pivot = cursorIndex >= 0 ? (cursorIndex + 1) % pending.length : Math.max(0, nextIndex);
  const ordered = pivot > 0 ? [...pending.slice(pivot), ...pending.slice(0, pivot)] : pending;
  for (const item of ordered) {
    const pr = parseRepairPrNumber(item.id)!;
    const status = await readPr(pr);
    const prState = status?.state?.trim().toUpperCase() ?? '';
    if (prState === 'MERGED') {
      const nextEvidence = appendMergedEvidence(item.evidence, pr);
      const why = `PR #${pr} is MERGED`;
      if (!live) {
        const outcome: ReconcileRepairCellOutcome = { id: item.id, pr, state: 'done', action: 'would-close', why };
        outcomes.push(outcome);
        closed.push(outcome);
        continue;
      }
      try {
        deps.markDone(board.version, item.id, nextEvidence, `PR #${pr} merged — closed by land-graph reconcile`);
        const outcome: ReconcileRepairCellOutcome = { id: item.id, pr, state: 'done', action: 'closed', why };
        outcomes.push(outcome);
        closed.push(outcome);
      } catch (err) {
        outcomes.push({ id: item.id, pr, state: 'close-failed', action: 'close-failed', why: String(err) });
      }
      continue;
    }
    if (prState === 'CLOSED') {
      outcomes.push({ id: item.id, pr, state: 'closed', action: 'unchanged', why: `PR #${pr} is CLOSED` });
    } else if (prState === 'OPEN') {
      outcomes.push({ id: item.id, pr, state: 'open', action: 'unchanged', why: `PR #${pr} is OPEN` });
    } else {
      outcomes.push({ id: item.id, pr, state: 'unknown', action: 'unchanged', why: `PR #${pr} status unknown` });
    }
  }

  return { version: board.version, closed, outcomes };
}
