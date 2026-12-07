import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { FleetCleanup } from './fleet.js';
import { elanWorkdirCleanupVerdict, writeElanAutopsyMarker, type ElanWorkdirContract } from './workdir-contract.js';

export interface CapsuleWorktreeCleanup {
  readonly repo: string;
  readonly worktree: string;
  readonly salvageDir: string;
  /** Immutable launch commit. For a PR repair, this is the original PR head. */
  readonly baseSha: string;
  readonly workdir: ElanWorkdirContract;
  readonly ended: 'done' | 'stopped' | 'failed';
  readonly endState: string | undefined;
  readonly endReason: string | undefined;
}

export function salvageAndRemoveCapsuleWorktree(
  c: CapsuleWorktreeCleanup,
  git: (cwd: string, args: readonly string[]) => string,
  now: () => Date,
): FleetCleanup {
  const salvaged: string[] = [];
  const left: { path: string; reason: string }[] = [];
  try {
    // Use the launch SHA even if the capsule switched branches or remote refs moved.
    const range = `${c.baseSha}..HEAD`;
    const ahead = git(c.worktree, ['rev-list', '--parents', range]).trim().split('\n').filter(Boolean);
    if (ahead.length > 0) {
      mkdirSync(c.salvageDir, { recursive: true });
      if (ahead.some(commit => commit.split(' ').length > 2)) {
        // Fetch HEAD from this bundle into a checkout containing the launch commit.
        // Unlike format-patch, the bundle retains the merge tree and both parents.
        const bundle = join(c.salvageDir, 'commits.bundle');
        git(c.worktree, ['bundle', 'create', bundle, 'HEAD', `^${c.baseSha}`]);
        salvaged.push(bundle);
      } else {
        const files = git(c.worktree, ['format-patch', '-o', c.salvageDir, range]).trim();
        salvaged.push(...files.split('\n').filter(Boolean));
      }
    }
    if (git(c.worktree, ['status', '--porcelain']).trim()) {
      git(c.worktree, ['add', '-A']);
      mkdirSync(c.salvageDir, { recursive: true });
      const diffPath = join(c.salvageDir, 'uncommitted.diff');
      writeFileSync(diffPath, git(c.worktree, ['diff', '--cached', '--binary', 'HEAD']));
      salvaged.push(diffPath);
    }
  } catch (error) {
    // nothing could be saved — the worktree stays (never delete work that was not salvaged)
    left.push({ path: c.worktree, reason: `salvage failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` });
    return { salvaged, removed: [], left };
  }
  // a capsule that failed by itself keeps its worktree for autopsy (the salvage above is made either way)
  if (elanWorkdirCleanupVerdict(c.workdir, c.ended) === 'keep') {
    const reason = `kept for autopsy (${c.endState ?? 'no end'}: ${(c.endReason ?? '').slice(0, 120)}) · swept after ${c.workdir.cleanup.autopsyMaxAgeH}h`;
    try {
      writeElanAutopsyMarker(c.salvageDir, { worktree: c.worktree, repo: c.repo, keptAt: now().toISOString(), reason, maxAgeH: c.workdir.cleanup.autopsyMaxAgeH });
      return { salvaged, removed: [], left, kept: [{ path: c.worktree, reason }] };
    } catch { /* no marker = nobody would sweep it — remove as usual */ }
  }
  try {
    git(c.repo, ['worktree', 'remove', '--force', c.worktree]);
    return { salvaged, removed: [c.worktree], left };
  } catch (error) {
    left.push({ path: c.worktree, reason: `worktree remove failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` });
    return { salvaged, removed: [], left };
  }
}

/** CAPSULE-RULES-GATE-BEFORE-PR: the first checkout that is on a branch whose remote head equals the checkout's HEAD — the PR head
 *  the child pushed (git only · a detached checkout or an unpushed head is not it) · null = none. */
export function prBranchCheckout(checkouts: readonly string[], remote: string, git: (cwd: string, args: readonly string[]) => string): { checkout: string; branch: string } | null {
  for (const c of checkouts) {
    try {
      const branch = git(c, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
      if (!branch || branch === 'HEAD') continue;
      const head = git(c, ['rev-parse', 'HEAD']).trim();
      const remoteHead = git(c, ['ls-remote', remote, `refs/heads/${branch}`]).trim().split(/\s+/)[0] ?? '';
      if (head && remoteHead === head) return { checkout: c, branch };
    } catch { /* not a checkout · no remote — the next one */ }
  }
  return null;
}

/** The capsule worktree's nested harness worktrees (`<worktree>.worktrees/*` · self implement makes its own branch checkout there). */
export function nestedWorktrees(worktree: string): string[] {
  const dir = `${worktree}.worktrees`;
  try { return readdirSync(dir).map(n => join(dir, n)); } catch { return []; }
}

/** Every checkout self implement made for this capsule: `<worktree>.worktrees/*` ⊕ the registered worktrees whose path holds
 *  `<capsule dir name>.worktrees/` (the harness parents them under its own worktree root — live 12-04 gcp4:
 *  `~/.elanous/worktrees/capsule-<hash>/<id>.worktrees/self-impl-…`, not next to the capsule). */
export function capsuleCheckouts(worktree: string, git: (cwd: string, args: readonly string[]) => string): string[] {
  const marker = `/${basename(worktree)}.worktrees/`;
  let registered: string[] = [];
  try {
    registered = git(worktree, ['worktree', 'list', '--porcelain']).split('\n')
      .filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length)).filter((p) => p.includes(marker));
  } catch { /* the directory scan below still answers */ }
  return [...new Set([...nestedWorktrees(worktree), ...registered])];
}

/** Copy every `artifacts/` tree the body wrote (envelopes ⊕ their files) into the body's artifacts dir · returns the copied roots. */
export function handbackArtifacts(checkouts: readonly string[], into: string): string[] {
  const copied: string[] = [];
  for (const c of checkouts) {
    const src = join(c, 'artifacts');
    if (!existsSync(src) || src === into) continue;
    mkdirSync(into, { recursive: true });
    cpSync(src, into, { recursive: true, force: false, errorOnExist: false });
    copied.push(src);
  }
  return copied;
}
