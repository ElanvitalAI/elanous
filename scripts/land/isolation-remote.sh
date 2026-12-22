#!/usr/bin/env bash
# Shipped by src/land-graph/land-checks-remote.ts and run via `ssh <host> bash -s -- <pr> <head40> <main40> <bundle|->` (LAND-CHECKS-REMOTE-BY-CAPACITY).
set -u
pr=${1:-} head=${2:-} main=${3:-} bundle=${4:-}
repo=
root="$HOME/.cache/op-land-isolation"
run_dir= merged_wt= main_wt=
result=unmeasured reason=unexpected_error warn=
finish() {
  trap - EXIT
  if [[ -n "$merged_wt" ]]; then git -C "$repo" worktree remove --force "$merged_wt" >/dev/null 2>&1 || true; fi
  if [[ -n "$main_wt" ]]; then git -C "$repo" worktree remove --force "$main_wt" >/dev/null 2>&1 || true; fi
  if [[ -n "$run_dir" ]]; then rm -rf -- "$run_dir"; fi
  if [[ -n "$bundle" && -f "$bundle" ]]; then rm -f -- "$bundle"; fi
  printf 'ISOLATION_PREFLIGHT result=%s main=%s head=%s' "$result" "$main" "$head"
  [[ -z "$repo" ]] || printf ' src=%s' "$repo"
  [[ -z "$warn" ]] || printf ' warn=%s' "$warn"
  [[ -z "$reason" ]] || printf ' reason=%s' "$reason"
  printf '\n'
  case "$result" in passed) exit 0;; failed) exit 1;; conflict) exit 3;; *) exit 2;; esac
}
trap finish EXIT
trap 'reason=interrupted; exit 2' INT TERM HUP

if [[ $# -ne 4 || ! "$pr" =~ ^[0-9]+$ || ! "$head" =~ ^[0-9a-fA-F]{40}$ || ! "$main" =~ ^[0-9a-fA-F]{40}$ ]]; then
  reason=invalid_arguments; exit 2
fi
if [[ -n "${ELN_LAND_SRC_DIRS:-}" ]]; then
  IFS=: read -r -a candidates <<< "$ELN_LAND_SRC_DIRS"
  for candidate in "${candidates[@]}"; do
    [[ -n "$candidate" && -d "$HOME/$candidate" ]] && { repo="$HOME/$candidate"; break; }
  done
fi
if [[ -z "$repo" ]]; then reason="no-source-tree:${ELN_LAND_SRC_DIRS:-}"; exit 2; fi
# mirror-fresh (12-04 07:5x · gcp3/gcp4 mirror had no sync job, main 2 days old): when origin is a local mirror, pull main into it
# from the mirror's own upstream first, so the host judges on today's main (the bundle also carries main · belt and braces).
mir=$(git -C "$repo" remote get-url origin 2>/dev/null); [ -d "$mir" ] && timeout 120 git -C "$mir" fetch -q origin "+refs/heads/main:refs/heads/main" >&2 || true
git -C "$repo" fetch -q origin main >&2 || true
# On a partial clone `git cat-file -e` of a commit that is not here walks every pack (12-22 msb1: 6+ min of a full core for each PR,
# eight at once). This answers at once and never fetches.
has_commit(){ [ "$(git -C "$repo" rev-list --missing=print --no-walk "$1" 2>/dev/null)" = "$(printf %s "$1" | tr A-F a-f)" ]; } # git answers in lower case
# The bundle carries the PR head AND the land's main (a host's origin can be a lagging mirror) — import it before judging.
# unbundle only adds the objects. A fetch then checks them against every pack of a partial clone (12-22 msb1: 5+ min each, 0 s here).
if [[ -f "$bundle" ]]; then git -C "$repo" bundle unbundle "$bundle" >/dev/null 2>&1 || true; fi
if [[ -f "$bundle" ]] && ! { has_commit "$main" && has_commit "$head"; }; then git -C "$repo" fetch -q "$bundle" "+refs/land-checks/*:refs/land-checks/*" >&2 || git -C "$repo" fetch -q "$bundle" >&2 || true; fi
if ! has_commit "$main"; then reason=main_missing; exit 2; fi
if ! has_commit "$head"; then
  if ! git -C "$repo" fetch origin "refs/pull/$pr/head" >&2; then reason=head_fetch_failed; exit 2; fi
fi
if ! has_commit "$head"; then reason=head_missing; exit 2; fi
mkdir -p "$root" || { reason=cache_unavailable; exit 2; }
run_dir=$(mktemp -d "$root/run.XXXXXXXX") || { reason=cache_unavailable; exit 2; }
if git -C "$repo" merge-tree --write-tree "$main" "$head" >"$run_dir/tree" 2>"$run_dir/merge-error"; then
  IFS= read -r tree <"$run_dir/tree"
else
  merge_rc=$?
  if [[ $merge_rc -eq 1 ]]; then result=conflict; reason=merge_conflict; else reason=merge_tree_failed; fi
  exit 2
fi
commit=$(printf 'isolation preflight merge\n' | git -C "$repo" -c user.name='Isolation Preflight' -c user.email='isolation-preflight@localhost' commit-tree "$tree" -p "$main" -p "$head") || { reason=commit_tree_failed; exit 2; }
merged_wt="$run_dir/merged"
if ! git -C "$repo" worktree add --detach "$merged_wt" "$commit" >&2; then reason=worktree_failed; exit 2; fi
prepare_deps() {
  local wt=$1 revision=$2
  if [[ -d "$repo/node_modules" ]] && git -C "$repo" diff --quiet "$main" "$revision" -- package.json bun.lock && git -C "$repo" diff --quiet "$main" -- package.json bun.lock; then
    ln -s "$repo/node_modules" "$wt/node_modules" || return 1
  else
    (cd "$wt" && bun install --frozen-lockfile >&2) || return 1
  fi
}
prepare_deps "$merged_wt" "$commit" || { reason=dependency_install_failed; exit 2; }
(cd "$merged_wt" && bun run scripts/ci-isolation-hardcode-gate.ts) >"$run_dir/merged.log" 2>&1
merged_rc=$?
if [[ $merged_rc -eq 0 ]]; then result=passed; reason=; exit 0; fi
if [[ $merged_rc -ne 1 ]]; then reason=merged_gate_error; exit 2; fi
awk '/^  src\/.*→/ {print}' "$run_dir/merged.log" | LC_ALL=C sort -u >"$run_dir/merged.violations"
if [[ ! -s "$run_dir/merged.violations" ]]; then reason=merged_violations_missing; exit 2; fi
main_wt="$run_dir/main"
if ! git -C "$repo" worktree add --detach "$main_wt" "$main" >&2; then reason=main_worktree_failed; exit 2; fi
prepare_deps "$main_wt" "$main" || { reason=main_dependency_install_failed; exit 2; }
(cd "$main_wt" && bun run scripts/ci-isolation-hardcode-gate.ts) >"$run_dir/main.log" 2>&1
main_rc=$?
if [[ $main_rc -ne 0 && $main_rc -ne 1 ]]; then reason=main_gate_error; exit 2; fi
awk '/^  src\/.*→/ {print}' "$run_dir/main.log" | LC_ALL=C sort -u >"$run_dir/main.violations"
if [[ $main_rc -eq 1 && ! -s "$run_dir/main.violations" ]]; then reason=main_violations_missing; exit 2; fi
if [[ $main_rc -eq 0 ]]; then : >"$run_dir/main.violations"; fi
LC_ALL=C comm -23 "$run_dir/merged.violations" "$run_dir/main.violations" >"$run_dir/new.violations"
if [[ -s "$run_dir/new.violations" ]]; then
  awk 'NR <= 6 {print "ISO_ERR " $0}' "$run_dir/new.violations"
  result=failed; reason=new_violations; exit 1
fi
result=passed; reason=; warn=unchanged_main_violations
exit 0
