/**
 * kit/smart-merge — the one shared module for «what a PR changes» and «bring a PR onto main» (CEO 11-27 · SMART-MERGE-ONE 11-29).
 * Public door = ./api.ts (refresh · refreshSync · resolve · guard · deletionLines · isCase · caseFor · SmartMergeResult).
 * Callers: land graph finisher (REFRESH · STACK rebuild · LLM capsule), review delta (range-diff), land-graph receipts
 * (patch-id reuse), review carry / virtual-rebase proofs (patch-id parse), `eln land smart-merge`, the train-manager triage.
 */
export { refresh, refreshSync, resolve, guard, deletionLines, handBusy, isCase, caseFor, loadSmartMergePolicy, type SmartMergeResult, type SmartMergeRequest, type SmartMergePolicy } from './api.js';
export { mergeAppendOnly, parseMergeTreeConflictPaths } from './append-merge.js';
export { mergeTree } from './merge-tree.js';
export { hasConflictMarkers, hasLadderConflictMarkers } from './conflict-markers.js';
export { patchIdFromOutput, stablePatchId, prDelta, deltaBetween, deltaSince, SHA40, type PrDelta, type DeltaSince } from './delta.js';
export { revertGuard, removedLines, type RevertGuardResult, type ForeignRemoval } from './revert-guard.js';
export { RERERE_ARGS, parseDiff3, resolveHunkStructurally, resolveFileStructurally, importUnion, runLadderSync, runLadderLlm, conflictCard, type LlmResolve, type FileConflict, type Hunk } from './conflict-ladder.js';
export { smartRefresh, smartRefreshSync, pickParent, acquirePrLock, type SmartRefreshInput, type SmartRefreshResult } from './smart-refresh.js';
export { defaultSmartMergeLlm } from './llm.js';
export {
  isProviderFailureOutput,
  mergeWorktreeThroughKit,
  resolveStoppedWorktree,
  type MergeWorktreeThroughKitOpts,
  type ResolveStoppedWorktreeOpts,
  type WorktreeMergeOutcome,
  type WorktreeMergeStatus,
} from './worktree-merge.js';
export { detectStaleBaseRevert, type StaleRevertResult } from '../../land-guard/stale-base-revert.js';
