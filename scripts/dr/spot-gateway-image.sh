#!/bin/bash
# Gateway builder only. Construct a fresh worker home from a local bundle.
# Usage: bake NEW_HOME BASE.bundle USER_DATA ENV_FILE | refresh CHECKOUT INCREMENT.bundle SHA SHA256
set -euo pipefail
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 GIT_ALLOW_PROTOCOL=file
audit() {
    bash "$(dirname "$0")/golden-secret-scan.sh" "$@"
    if grep -Eiq 'credential|extraheader|https?://[^ /]+@|GITHUB_TOKEN|GH_TOKEN|TAILSCALE_AUTHKEY|OPENROUTER_API_KEY|BRAIN_RELAY_TOKEN|tailscale up|authorized_keys|tskey-|[e]bt_[a-z0-9_-]{20,}|est_[a-z0-9_-]{20,}|github_pat_' "$@"; then
      echo 'Gateway image refused: credential material' >&2; exit 4
    else
      test "$?" = 1
    fi
}
case "$1" in
  audit) shift; audit "$@" ;;
  daily)
    # HQ only. Publish an incremental bundle against the active golden's main.
    repo=$2; base=$3; ref=refs/remotes/origin/main
    [[ $base =~ ^[0-9a-f]{40}$ ]]
    head=$(git -C "$repo" rev-parse "$ref")
    [ "$base" != "$head" ] || exit 0
    git -C "$repo" merge-base --is-ancestor "$base" "$head"
    bucket=${ELANOUS_SPOT_GCS_BUCKET:?Missing private spot bucket}
    [[ $bucket =~ ^gs://[a-z0-9.-]+$ ]]
    # A public bucket must never receive a repository bundle.
    test "$(gcloud storage buckets describe "$bucket" --format='value(public_access_prevention)')" = enforced
    dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
    git -C "$repo" bundle create "$dir/main.bundle" "$ref" "^$base"
    object="$bucket/spot-cells/$base/$head.bundle"
    gcloud storage cp --quiet "$dir/main.bundle" "$object"
    printf '%s %s %s\n' "$head" "$(sha256sum "$dir/main.bundle" | cut -d' ' -f1)" "$object"
    ;;
  bake)
    home=$2; bundle=$3; userdata=$4; environment=$5
    # Never copy the source VM's home, git configuration, secret store or credential helpers.
    mkdir -m 700 -- "$home"
    # Fleet dispatch and the builder share the host layout. Keep the refresh interface stable.
    cache=$(cd "$(dirname "$0")/../.." && bun -e 'import {hostPath} from "./src/worker/host-layout.ts"; console.log(hostPath("cache", {id:"spot-golden"}))')
    [[ $cache == "~/"* && $cache != *..* ]]
    mkdir -p "$home/${cache:2}"
    ln -s "${cache:2}" "$home/source"
    git init -q -b main "$home/source"
    git -C "$home/source" fetch -q --no-tags "$bundle" refs/remotes/origin/main:refs/remotes/origin/main
    git -C "$home/source" checkout -q --detach refs/remotes/origin/main
    git -C "$home/source" config remote.origin.pushurl disabled://gateway
    # Scan image configuration, user-data and the environment. Tracked source includes synthetic keys.
    audit "$home/source/.git/config" "$userdata" "$environment"
    mkdir -p "$home/.local/share/elanous" && cp "$(dirname "$0")/spot-golden-prewarm.sh" "$home/.local/share/elanous/prewarm.sh" && chmod 755 "$home/.local/share/elanous/prewarm.sh"  # BSD install has no -D
    bash "$home/.local/share/elanous/prewarm.sh" prepare "$home"
    bash "$home/.local/share/elanous/prewarm.sh" verify "$home"
    # Offline runtime restore recipe accompanies the bootstrap source and policy.
    install -d -m 700 "$home/.local/share/elanous/spot-heal"
    install -m 755 "$(command -v bun)" "$home/.local/share/elanous/spot-heal/bun"
    git -C "$home/source" rev-parse HEAD
    ;;
  refresh)
    [[ $4 =~ ^[0-9a-f]{40}$ && $5 =~ ^[0-9a-f]{64}$ ]]
    test "$(sha256sum "$3" | cut -d' ' -f1)" = "$5"
    git -C "$2" bundle verify "$3" >/dev/null
    git -C "$2" fetch -q --no-tags "$3" refs/remotes/origin/main
    test "$(git -C "$2" rev-parse FETCH_HEAD)" = "$4"
    # Invalidate first: an interrupted refresh must never retain a ready receipt.
    rm -f "$2/.git/spot-prewarm"
    git -C "$2" checkout -q --detach "$4"
    home=$(cd "$2/.." && pwd)
    bash "$home/.local/share/elanous/prewarm.sh" prepare "$home"
    bash "$home/.local/share/elanous/prewarm.sh" verify "$home"
    ;;
  *) exit 2 ;;
esac
