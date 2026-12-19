// RELEASE-ROLLOVER-AT-CUT — cut-time automatic rollover of remaining yellow cells into the next board,
// plus one-shot reconciliation of yellow cells stranded in older already-cut boards.
// All writes run through feature-store.rolloverMoveYellow (single SQLite BEGIN IMMEDIATE transaction):
//   - source rollover-eligible yellow remaining = 0 after cut
//   - target preserves identical cell ID, evidence, and effective writer
//   - re-injecting the same cut event or running concurrently produces 0 duplicates
//   - read failure / write failure fail closed with explicit error and preserved source rows.
import { CliUserError } from '../cli/cli-user-error.js';
import { debug } from '../debug/log.js';
import { listChecklist, type Checklist, type ChecklistItem } from './checklist.js';
import { assignedVersions, rolloverMoveYellow, type RolloverMoveResult } from './feature-store.js';

function versionOrder(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export interface PreservedCellSummary {
  readonly id: string;
  readonly evidence: string | null;
  readonly writer: string | null;
}

export interface CutRolloverReceipt {
  readonly ok: true;
  readonly from: string;
  readonly to: string;
  readonly cutEventId: string;
  readonly moved: readonly string[];
  readonly merged: readonly string[];
  /** Compatibility alias for merged. */
  readonly skippedAlreadyInTarget: readonly string[];
  readonly remainingEligibleInSource: number;
  readonly preserved: readonly PreservedCellSummary[];
  readonly at: string;
}

export interface CutRolloverFailure {
  readonly ok: false;
  readonly stage: 'read' | 'write';
  readonly from: string;
  readonly to: string;
  readonly cutEventId: string;
  readonly error: string;
  readonly unmoved: readonly string[];
  readonly at: string;
}

export type CutRolloverOutcome = CutRolloverReceipt | CutRolloverFailure;

export interface CutRolloverDeps {
  readonly readChecklist?: (version: string) => Checklist;
  readonly moveYellow?: (from: string, to: string, by: string, reason: string) => RolloverMoveResult;
  readonly now?: () => Date;
}

/** A yellow cell without a signed known-issue verdict is eligible for rollover out of a cut board. */
export function isRolloverEligible(item: Pick<ChecklistItem, 'status' | 'disposition'>): boolean {
  return item.status === 'yellow' && item.disposition !== 'known-issue';
}

/**
 * Execute cut-time rollover from `from` to `to` (must satisfy to > from).
 * Returns a structured receipt on success or throws/returns structured failure (when failSafe is true).
 */
export function rolloverAtCutBoard(input: {
  readonly from: string;
  readonly to: string;
  readonly by?: string;
  readonly cutEventId?: string;
  readonly deps?: CutRolloverDeps;
}): CutRolloverReceipt {
  const outcome = tryRolloverAtCutBoard(input);
  if (!outcome.ok) throw new CliUserError(`컷 이월 실패(${outcome.stage}): ${outcome.error}`);
  return outcome;
}

/** Fail-closed variant that returns a structured CutRolloverFailure instead of throwing on read/write I/O errors. */
export function tryRolloverAtCutBoard(input: {
  readonly from: string;
  readonly to: string;
  readonly by?: string;
  readonly cutEventId?: string;
  readonly deps?: CutRolloverDeps;
}): CutRolloverOutcome {
  if (versionOrder(input.to, input.from) <= 0) {
    throw new CliUserError('이월 대상은 이후 판이어야 한다');
  }
  const by = input.by ?? process.env.ELANOUS_TRACK ?? 'release-graph';
  const at = (input.deps?.now?.() ?? new Date()).toISOString();
  const cutEventId = input.cutEventId ?? `cut:${input.from}->${input.to}`;
  const readChecklist = input.deps?.readChecklist ?? listChecklist;
  const moveYellow = input.deps?.moveYellow ?? ((from, to, actor, reason) => rolloverMoveYellow(from, to, actor, reason));

  let eligibleIds: string[] = [];
  try {
    const source = readChecklist(input.from);
    eligibleIds = source.items.filter(isRolloverEligible).map((item) => item.id);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    debug.log('release.rollover', 'cut-rollover-read-failed', { from: input.from, to: input.to, cutEventId, error: message }, { level: 'error' });
    return { ok: false, stage: 'read', from: input.from, to: input.to, cutEventId, error: message, unmoved: [], at };
  }

  if (!eligibleIds.length) {
    return {
      ok: true, from: input.from, to: input.to, cutEventId,
      moved: [], merged: [], skippedAlreadyInTarget: [], remainingEligibleInSource: 0, preserved: [], at,
    };
  }

  try {
    const res = moveYellow(input.from, input.to, by, `cut-rollover:${cutEventId}`);
    return {
      ok: true,
      from: res.from,
      to: res.to,
      cutEventId,
      moved: res.moved,
      merged: res.skippedAlreadyInTarget,
      skippedAlreadyInTarget: res.skippedAlreadyInTarget,
      remainingEligibleInSource: res.remainingEligibleInSource,
      preserved: res.preserved,
      at,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    debug.log('release.rollover', 'cut-rollover-write-failed', { from: input.from, to: input.to, cutEventId, unmoved: eligibleIds, error: message }, { level: 'error' });
    return { ok: false, stage: 'write', from: input.from, to: input.to, cutEventId, error: message, unmoved: eligibleIds, at };
  }
}

export interface StrandedBoardSnapshot {
  readonly version: string;
  readonly eligibleIds: readonly string[];
}

export interface StrandedReconcileReceipt {
  readonly ok: boolean;
  readonly targetVersion: string;
  readonly dryRun: boolean;
  readonly before: readonly StrandedBoardSnapshot[];
  readonly after: readonly StrandedBoardSnapshot[];
  readonly moved: readonly { readonly from: string; readonly id: string; readonly evidence: string | null }[];
  readonly skippedDuplicates: readonly { readonly from: string; readonly id: string }[];
  readonly failures: readonly CutRolloverFailure[];
  readonly at: string;
}

/**
 * One-shot reconciliation of yellow cells stranded in older already-cut boards (< currentVersion).
 * Records full before/after lists and is idempotent across repeated invocations (0 duplicates).
 */
export function reconcileStrandedBoards(input: {
  readonly currentVersion: string;
  readonly versions?: readonly string[];
  readonly by?: string;
  readonly dryRun?: boolean;
  readonly deps?: CutRolloverDeps & { readonly listVersions?: () => string[] };
}): StrandedReconcileReceipt {
  const readChecklist = input.deps?.readChecklist ?? listChecklist;
  const listVersions = input.deps?.listVersions ?? (() => assignedVersions());
  const at = (input.deps?.now?.() ?? new Date()).toISOString();
  const dryRun = input.dryRun === true;
  const by = input.by ?? process.env.ELANOUS_TRACK ?? 'release-rollover-reconcile';

  const candidates = [...new Set(input.versions ?? listVersions())]
    .filter((version) => versionOrder(version, input.currentVersion) < 0)
    .sort((a, b) => versionOrder(a, b));

  const before: StrandedBoardSnapshot[] = [];
  const moved: Array<{ readonly from: string; readonly id: string; readonly evidence: string | null }> = [];
  const skippedDuplicates: Array<{ readonly from: string; readonly id: string }> = [];
  const failures: CutRolloverFailure[] = [];

  for (const oldVersion of candidates) {
    let eligibleIds: string[] = [];
    try {
      eligibleIds = readChecklist(oldVersion).items.filter(isRolloverEligible).map((item) => item.id);
    } catch (error) {
      failures.push({
        ok: false, stage: 'read', from: oldVersion, to: input.currentVersion,
        cutEventId: `reconcile:${oldVersion}->${input.currentVersion}`,
        error: error instanceof Error ? error.message : String(error), unmoved: [], at,
      });
      continue;
    }
    before.push({ version: oldVersion, eligibleIds });
    if (!eligibleIds.length || dryRun) continue;

    const outcome = tryRolloverAtCutBoard({
      from: oldVersion,
      to: input.currentVersion,
      by,
      cutEventId: `reconcile:${oldVersion}->${input.currentVersion}`,
      deps: input.deps,
    });
    if (!outcome.ok) {
      failures.push(outcome);
      continue;
    }
    for (const item of outcome.preserved) moved.push({ from: oldVersion, id: item.id, evidence: item.evidence });
    for (const id of outcome.skippedAlreadyInTarget) skippedDuplicates.push({ from: oldVersion, id });
  }

  const after: StrandedBoardSnapshot[] = [];
  for (const snap of before) {
    try {
      const remaining = readChecklist(snap.version).items.filter(isRolloverEligible).map((item) => item.id);
      after.push({ version: snap.version, eligibleIds: remaining });
    } catch {
      after.push({ version: snap.version, eligibleIds: snap.eligibleIds });
    }
  }

  return { ok: failures.length === 0, targetVersion: input.currentVersion, dryRun, before, after, moved, skippedDuplicates, failures, at };
}
