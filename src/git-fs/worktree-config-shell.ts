// FLEET-SPOT-WORKTREE-BARE (12-21 07:2x KST): the fleet mission launch and the capsule pre-push setup turned on
// `extensions.worktreeConfig` in the shared config of a bare HQ repo (`~/elanous-hq/repo.git`) while `core.bare=true` was still
// there. With the extension on, git reads that shared `core.bare` in every linked worktree, so each spot's fleet checkout
// (`~/fleet-repo`, a worktree of repo.git) became «bare»: 70+ missions in 3 h ended «fatal: this operation must be run in a work
// tree · fleet checkout: ~/fleet-repo could not move to origin/main». Same fault as HQ-WORKTREE-CONFIG (10-07), which
// src/harness/harness-worktree-add.ts moveMainTreeOnlyConfig fixes for TypeScript callers. This is the shell twin for launch scripts.

/** Shell lines that move a shared `core.bare=true` / `core.worktree` into the main tree's `config.worktree` and then turn on
 *  `extensions.worktreeConfig`. `gitC` is the `-C <dir>` part (already quoted for the shell) or '' for the current directory.
 *  Runs every time (also when the extension is already on), so a repo broken earlier is repaired by the next launch. */
export function enableWorktreeConfigShellLines(gitC: string): string[] {
  const g = gitC ? `git ${gitC}` : 'git';
  return [
    // Bodies that start together write this one file, and git gives up at once when another holds its lock: a write waits up to 10 s.
    // Status 5 = nothing left to unset, because a neighbour already moved the key.
    '__wtset() { __wtn=0; while :; do git config "$@" 2>/dev/null && return 0; [ $? -eq 5 ] && return 0; __wtn=$((__wtn + 1)); [ "$__wtn" -ge 100 ] && { git config "$@"; return; }; sleep 0.1; done; }',
    `__wtc=$(${g} rev-parse --path-format=absolute --git-common-dir) || exit 1`,
    'if [ "$(git config --file "$__wtc/config" --type=bool --get core.bare 2>/dev/null)" = true ]; then',
    '  git config --file "$__wtc/config.worktree" --get core.bare >/dev/null 2>&1 || __wtset --file "$__wtc/config.worktree" core.bare true || exit 1',
    '  __wtset --file "$__wtc/config" --unset-all core.bare || exit 1',
    'fi',
    '__wtw=$(git config --file "$__wtc/config" --get core.worktree 2>/dev/null) || __wtw=',
    'if [ -n "$__wtw" ]; then',
    '  git config --file "$__wtc/config.worktree" --get core.worktree >/dev/null 2>&1 || __wtset --file "$__wtc/config.worktree" core.worktree "$__wtw" || exit 1',
    '  __wtset --file "$__wtc/config" --unset-all core.worktree || exit 1',
    'fi',
    '[ "$(git config --file "$__wtc/config" --type=bool --get extensions.worktreeConfig 2>/dev/null)" = true ] || __wtset --file "$__wtc/config" extensions.worktreeConfig true || exit 1',
  ];
}
