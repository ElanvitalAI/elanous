#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 3 || $# -gt 4 ]]; then
  echo "usage: $0 <seat> <cell> <branch> [base]" >&2
  exit 64
fi

seat=$1
cell=$2
branch=$3
base=${4:-origin/main}
[[ "$base" != origin/main ]] || base=refs/remotes/origin/main
[[ "$seat" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ && "$cell" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || {
  echo "seat and cell must be plain path components" >&2
  exit 64
}
repo=$(git rev-parse --show-toplevel)
# HAND-WORKSPACE (대표 12-02): the folder comes from the one kit — <root>/<SEAT>/worktrees/<cell>-<yyyymmdd> (graphs/policies/hand-workspace.yaml).
bun "$repo/bin/elanous.mjs" hand workspace ensure --seat "$seat" --kind harness >/dev/null || { echo "hand workspace refused for $seat" >&2; exit 75; }
tree=$(bun "$repo/bin/elanous.mjs" hand workspace path --seat "$seat" --id "$cell") || exit 64

if [[ -e "$tree" ]]; then
  echo "seat worktree path already exists: $tree" >&2
  exit 73
fi
base_sha=$(git -C "$repo" rev-parse --verify --end-of-options "${base}^{commit}")
git -C "$repo" worktree add -b "$branch" "$tree" "$base_sha"
ELANOUS_SEAT_WT_REPO="$repo" ELANOUS_SEAT_WT_TREE="$tree" bun -e '
  const { linkWorktreeDependencies } = await import(process.env.ELANOUS_SEAT_WT_REPO + "/src/git-fs/worktree.ts");
  const result = linkWorktreeDependencies(process.env.ELANOUS_SEAT_WT_REPO, process.env.ELANOUS_SEAT_WT_TREE);
  console.log(JSON.stringify(result));
'
echo "worktree: $tree"
