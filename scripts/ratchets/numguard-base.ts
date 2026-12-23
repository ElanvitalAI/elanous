import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** merge-base when it differs from HEAD, else HEAD itself (a clean tree measures an empty diff). */
function numericGuardBase(mergeBase: string, head: string): string {
  return mergeBase === head ? head : mergeBase;
}

/**
 * The commit a NUMGUARD diff is measured against.
 * 출처: HAND-17 FU-RECOVERY-17D16CAE714F41C97272-261 — a remoteless isolated worktree
 * makes `git merge-base HEAD origin/main` fail. The old code left base '' and threw
 * «base equals HEAD», killing the whole rules-contract run. With no remote base the
 * local HEAD is the base (the diff is empty, which is the clean-tree intent).
 */
export function gateDiffBaseFor(repo: string): string {
  const pinned = process.env.ELANOUS_GATE_BASE_SHA?.trim();
  const mergeBase = pinned
    ? Bun.spawnSync(['git', 'merge-base', '--is-ancestor', pinned, 'HEAD'], { cwd: repo, stdout: 'pipe', stderr: 'pipe' })
    : Bun.spawnSync(['git', 'merge-base', 'HEAD', 'origin/main'], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
  const headResult = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
  const head = headResult.exitCode === 0 ? new TextDecoder().decode(headResult.stdout).trim() : '';
  const discoveredBase = !pinned
    ? (mergeBase.exitCode === 0 ? new TextDecoder().decode(mergeBase.stdout).trim() : head)
    : '';
  const base = pinned && mergeBase.exitCode === 0
    ? numericGuardBase(pinned, head)
    : discoveredBase ? numericGuardBase(discoveredBase, head) : '';
  if (!base) throw new Error('NUMGUARD diff unavailable: base equals HEAD; pin the pre-merge PR base with ELANOUS_GATE_BASE_SHA');
  return base;
}

/**
 * Tracked paths that still exist on disk.
 * 출처: HAND-17 FU-RECOVERY-17D16CAE714F41C97272-261 — `git ls-files` lists a sparse or
 * deleted path and the old scan called readFileSync on it, so one missing file killed
 * the whole exception ledger. Missing paths are skipped.
 */
export function exceptionPathsPresentFor(repo: string): string[] {
  const tracked = Bun.spawnSync(['git', 'ls-files', '--', '.'], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
  if (tracked.exitCode !== 0) throw new Error(`NUMGUARD tracked scan unavailable: ${new TextDecoder().decode(tracked.stderr)}`);
  return new TextDecoder().decode(tracked.stdout).split('\n').filter((path) => path !== '' && existsSync(join(repo, path)));
}
