/**
 * SMART-MERGE-RESYNC-UNIFY (0.4.2 P1):
 * Worktree-level merge & conflict resolution through the single kit/smart-merge ladder
 * (rerere → structural → LLM → fail-closed guard/abort), replacing legacy `mergeMainWithLlmResolve`
 * call sites in `resync-shadow.ts` and `l8-merge-queue.ts`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, isAncestor, SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import { hasLadderConflictMarkers } from './conflict-markers.js';
import {
  forgetOwnResolutions,
  NO_RERERE_ARGS,
  RERERE_ARGS,
  runLadderSync,
  unmergedPaths,
  type FileConflict,
  type LlmResolve,
} from './conflict-ladder.js';
import { validSyntax } from './syntax-check.js';
import { exportListRefusal } from './export-list-refs.js';

export type WorktreeMergeStatus =
  | 'up-to-date'
  | 'merged'
  | 'deterministic-resolved'
  | 'llm-resolved'
  | 'conflict-unresolved'
  | 'error';

export interface WorktreeMergeOutcome {
  readonly status: WorktreeMergeStatus;
  readonly resolvedFiles: string[];
  readonly failedFile?: string;
  readonly reason?: string;
  readonly guardTripped?: boolean;
  readonly errorStep?: string;
  readonly errorDetail?: string;
}

export interface ResolveStoppedWorktreeOpts {
  readonly git?: GitRun;
  readonly llm?: LlmResolve;
  /** Optional deterministic per-file resolver run before structural/LLM (e.g. append-only release/next.md). */
  readonly preResolve?: (file: string) => { resolved: string } | { refuse: string } | undefined;
  readonly commitMessage?: string;
  readonly identityArgs?: readonly string[];
  /** Abort the in-progress merge when resolution fails (default true). */
  readonly abortOnFailure?: boolean;
}

export interface MergeWorktreeThroughKitOpts extends ResolveStoppedWorktreeOpts {
  readonly mergeArgs?: readonly string[];
}

const PROVIDER_FAILURE_RE = /^\s*\[LLM PROVIDER (?:BLOCKED|UNAVAILABLE|ERROR)\]/i;

/** Detect provider outage/block banners so callers classify them as guard-tripped rather than ordinary conflicts. */
export function isProviderFailureOutput(text: string): boolean {
  return PROVIDER_FAILURE_RE.test(text);
}

function abortMerge(git: GitRun): void {
  try { forgetOwnResolutions(git); } catch { /* best-effort */ }
  try { git(['merge', '--abort']); } catch { /* best-effort */ }
}

/**
 * Resolve conflicts on a worktree already stopped in an unmerged state using kit/smart-merge's ladder:
 * preResolve (optional deterministic hook) → structural (`runLadderSync`) → LLM (`opts.llm`) + marker/provider/syntax guards → commit.
 */
export async function resolveStoppedWorktree(
  worktreePath: string,
  opts: ResolveStoppedWorktreeOpts = {},
): Promise<WorktreeMergeOutcome> {
  const git = opts.git ?? gitAt(worktreePath);
  const abortOnFailure = opts.abortOnFailure ?? true;
  const resolvedFiles: string[] = [];
  let usedLlm = false;

  const failConflict = (failedFile: string | undefined, reason: string, guardTripped = false): WorktreeMergeOutcome => {
    if (abortOnFailure) abortMerge(git);
    return {
      status: 'conflict-unresolved',
      resolvedFiles: [],
      ...(failedFile ? { failedFile } : {}),
      reason,
      ...(guardTripped ? { guardTripped: true } : {}),
    };
  };

  // 1. Optional deterministic pre-resolver (e.g. append-only release/next.md before structural/LLM).
  if (opts.preResolve) {
    for (const file of unmergedPaths(git)) {
      const pre = opts.preResolve(file);
      if (!pre) continue;
      if ('refuse' in pre) return failConflict(file, pre.refuse);
      if (hasLadderConflictMarkers(pre.resolved)) return failConflict(file, 'conflict-markers-remain');
      writeFileSync(join(worktreePath, file), pre.resolved);
      const add = git(['add', '--', file]);
      if (add.status !== 0) {
        if (abortOnFailure) abortMerge(git);
        return { status: 'error', resolvedFiles: [], errorStep: 'add', errorDetail: add.stderr.trim() || `git add failed for ${file}` };
      }
      resolvedFiles.push(file);
    }
  }

  // 2. Structural ladder (append-union · inline-insert · import-union · JSON/YAML/registry structural).
  const structural = runLadderSync(git, worktreePath);
  for (const r of structural.resolved) resolvedFiles.push(r.path);
  let remaining: FileConflict[] = structural.remaining;

  // 3. LLM step on remaining text hunks with fail-closed guards (provider banner · markers · syntax).
  if (remaining.length > 0) {
    if (!opts.llm) {
      return failConflict(remaining[0]?.path, 'unresolved conflict without LLM resolver');
    }
    for (const f of remaining) {
      const text = f.text || (existsSync(join(worktreePath, f.path)) ? readFileSync(join(worktreePath, f.path), 'utf8') : '');
      if (!text.includes('<<<<<<<')) {
        return failConflict(f.path, 'unsupported non-text conflict');
      }
      let out: string;
      try {
        out = await opts.llm(f.path, text, worktreePath);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return failConflict(f.path, `conflict-resolver-interrupted: ${msg}`, isProviderFailureOutput(msg));
      }
      if (isProviderFailureOutput(out)) {
        return failConflict(f.path, 'provider-failure', true);
      }
      if (!out.trim() || hasLadderConflictMarkers(out)) {
        return failConflict(f.path, 'conflict-markers-remain');
      }
      if (!validSyntax(f.path, out)) {
        return failConflict(f.path, 'resolved file failed syntax validation');
      }
      writeFileSync(join(worktreePath, f.path), out);
      const add = git(['add', '--', f.path]);
      if (add.status !== 0) {
        if (abortOnFailure) abortMerge(git);
        return { status: 'error', resolvedFiles: [], errorStep: 'add', errorDetail: add.stderr.trim() || `git add failed for ${f.path}` };
      }
      resolvedFiles.push(f.path);
      usedLlm = true;
    }
    remaining = [];
  }

  // Verify no unmerged entries remain before committing.
  const leftover = unmergedPaths(git);
  if (leftover.length > 0) {
    return failConflict(leftover[0], 'unmerged paths remain after ladder');
  }

  const ours = git(['rev-parse', 'HEAD']);
  const main = git(['rev-parse', 'MERGE_HEAD']);
  const tree = git(['write-tree']);
  const base = git(['merge-base', 'HEAD', 'MERGE_HEAD']);
  if ([ours, main, tree, base].some(r => r.status !== 0)) return failConflict(undefined, 'Export-list inputs unreadable — nothing pushed', true);
  const card = exportListRefusal(git, base.stdout.trim(), ours.stdout.trim(), main.stdout.trim(), tree.stdout.trim());
  if (card) return failConflict(undefined, card, true);

  // Never poison shared rr-cache with unverified structural/LLM resolutions.
  forgetOwnResolutions(git);
  const identity = opts.identityArgs ?? SMART_MERGE_IDENTITY;
  const commitArgs = opts.commitMessage
    ? [...identity, ...NO_RERERE_ARGS, 'commit', '-m', opts.commitMessage]
    : [...identity, ...NO_RERERE_ARGS, 'commit', '--no-edit'];
  const commit = git(commitArgs);
  if (commit.status !== 0) {
    if (abortOnFailure) abortMerge(git);
    return { status: 'error', resolvedFiles: [], errorStep: 'commit', errorDetail: commit.stderr.trim() || 'git commit failed' };
  }

  return {
    status: usedLlm ? 'llm-resolved' : 'deterministic-resolved',
    resolvedFiles: [...new Set(resolvedFiles)],
  };
}

/**
 * Merge `targetRef` into `worktreePath` through kit/smart-merge (rerere → structural → LLM → guard/abort).
 */
export async function mergeWorktreeThroughKit(
  worktreePath: string,
  targetRef: string,
  opts: MergeWorktreeThroughKitOpts = {},
): Promise<WorktreeMergeOutcome> {
  const git = opts.git ?? gitAt(worktreePath);
  if (isAncestor(git, targetRef, 'HEAD')) {
    return { status: 'up-to-date', resolvedFiles: [] };
  }
  const ours = git(['rev-parse', 'HEAD']);
  const main = git(['rev-parse', targetRef]);
  const base = git(['merge-base', 'HEAD', targetRef]);
  if ([ours, main, base].some(r => r.status !== 0)) return { status: 'error', resolvedFiles: [], errorStep: 'export-list', errorDetail: 'Export-list inputs unreadable — nothing pushed' };
  const identity = opts.identityArgs ?? SMART_MERGE_IDENTITY;
  const extra = opts.mergeArgs ?? ['--no-edit'];
  const merge = git([...identity, ...RERERE_ARGS, 'merge', ...extra, targetRef]);
  if (merge.status === 0) {
    const card = exportListRefusal(git, base.stdout.trim(), ours.stdout.trim(), main.stdout.trim(), 'HEAD');
    if (card) return { status: 'conflict-unresolved', resolvedFiles: [], reason: card, guardTripped: true };
    return { status: 'merged', resolvedFiles: [] };
  }
  const unresolved = unmergedPaths(git);
  if (unresolved.length === 0) {
    return { status: 'error', resolvedFiles: [], errorStep: 'merge', errorDetail: merge.stderr.trim() || merge.stdout.trim() || `git merge exited ${merge.status}` };
  }
  return resolveStoppedWorktree(worktreePath, opts);
}
