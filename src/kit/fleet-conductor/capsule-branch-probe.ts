/** Probe branch creation from a detached capsule worktree, without changing an existing ref.
 * `repo` is a shell expression produced by remoteHomePath, not untrusted input.
 * The unique worktree and ref are removed only by their creator; a failed cleanup is unknown.
 */
export function capsuleBranchProbeScript(repo: string): string {
  return `(
repo=${repo}
[ -d "$repo/.git" ] || [ -f "$repo/.git" ] || exit 1
base=$(git -C "$repo" rev-parse --verify 'HEAD^{commit}' 2>/dev/null) || exit 1
mkdir -p "$repo/.worktrees/capsule" || exit 1
tree=$(mktemp -d "$repo/.worktrees/capsule/.branch-probe-XXXXXXXXXX") || exit 1
branch="fleet/capsule-probe-$(basename "$tree" | cut -d- -f3)"
added=0
created=0
cleanup() {
  ok=1
  if [ "$created" = 1 ]; then git -C "$repo" update-ref -d "refs/heads/$branch" "$base" >/dev/null 2>&1 || ok=0; fi
  if [ "$added" = 1 ]; then git -C "$repo" worktree remove --force "$tree" >/dev/null 2>&1 || ok=0; else rmdir "$tree" 2>/dev/null || ok=0; fi
  [ "$ok" = 1 ]
}
trap 'cleanup >/dev/null 2>&1; exit 1' HUP INT TERM
git -C "$repo" worktree add --detach --no-checkout -q "$tree" "$base" >/dev/null 2>&1 || { cleanup; exit 1; }
added=1
if git -C "$tree" branch "$branch" "$base" >/dev/null 2>&1; then created=1; result=yes; else result=no; fi
cleanup || exit 1
printf '%s\\n' "$result"
)`;
}

/** A broken transport, timeout, partial output or cleanup error is not a refusal. */
export function capsuleBranchProbeAnswer(status: number | null, stdout: unknown): boolean | null {
  if (status !== 0 || typeof stdout !== 'string') return null;
  return stdout === 'yes\n' ? true : stdout === 'no\n' ? false : null;
}
