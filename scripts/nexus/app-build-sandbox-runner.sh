#!/usr/bin/env bash
# APP-DEPLOY-BUILD-SANDBOX-RUNNER — dedicated unprivileged account + Bubblewrap namespace build runner.
# Allows writes ONLY inside the canonical appRoot; isolates environment, network, and processes.
# Fail-closed: never falls back to unsandboxed execution when bwrap or the target account is unavailable.
set -euo pipefail
umask 077

die() {
  printf 'app-build-sandbox-runner: %s\n' "$*" >&2
  exit 2
}

usage() {
  printf 'usage: %s --app-root <dir> [--user <unprivileged-user>] [--bwrap <path>] -- <command> [args...]\n' "$0" >&2
  exit 2
}

raw_app_root=""
sandbox_user="${APP_BUILD_SANDBOX_USER:-elanous-appbuild}"
bwrap_bin=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --app-root)
      [ "$#" -ge 2 ] || die "--app-root requires a directory path"
      raw_app_root="$2"
      shift 2
      ;;
    --user)
      [ "$#" -ge 2 ] || die "--user requires an unprivileged username"
      sandbox_user="$2"
      shift 2
      ;;
    --bwrap)
      [ "$#" -ge 2 ] || die "--bwrap requires an executable path"
      bwrap_bin="$2"
      shift 2
      ;;
    --)
      shift
      break
      ;;
    -h|--help)
      usage
      ;;
    *)
      die "unknown option: $1"
      ;;
  esac
done

[ "$#" -ge 1 ] || die "missing build command after --"
[ -n "$raw_app_root" ] || die "--app-root is required"

# Reject root, numeric UID 0, or malformed usernames.
if [ -z "$sandbox_user" ] || [ "$sandbox_user" = "root" ] || [ "$sandbox_user" = "0" ]; then
  die "refusing privileged or empty sandbox user: ${sandbox_user}"
fi
if ! printf '%s\n' "$sandbox_user" | grep -Eq '^[a-z_][a-z0-9_-]{0,31}$'; then
  die "invalid unprivileged sandbox user name: ${sandbox_user}"
fi

# Reject symlinks and non-directories before canonicalizing appRoot.
[ ! -L "$raw_app_root" ] || die "refusing symlink appRoot: ${raw_app_root}"
[ -d "$raw_app_root" ] || die "appRoot does not exist or is not a directory: ${raw_app_root}"

app_root="$(cd -P -- "$raw_app_root" && pwd -P)"
[ -n "$app_root" ] || die "failed to canonicalize appRoot"

case "$app_root" in
  /|/bin|/sbin|/usr|/usr/*|/etc|/etc/*|/var|/lib|/lib64|/root|/root/*|/home|/Users|/System|/System/*)
    die "refusing system path as appRoot: ${app_root}"
    ;;
esac

if [ -n "${HOME:-}" ]; then
  canonical_home="$(cd -P -- "$HOME" 2>/dev/null && pwd -P || true)"
  if [ -n "$canonical_home" ] && [ "$app_root" = "$canonical_home" ]; then
    die "refusing user HOME directory as appRoot: ${app_root}"
  fi
fi

# Resolve Bubblewrap binary fail-closed (never fall back to unsandboxed execution).
if [ -z "$bwrap_bin" ]; then
  if [ -x /usr/bin/bwrap ] && [ ! -L /usr/bin/bwrap ]; then
    bwrap_bin="/usr/bin/bwrap"
  elif [ -x /usr/local/bin/bwrap ] && [ ! -L /usr/local/bin/bwrap ]; then
    bwrap_bin="/usr/local/bin/bwrap"
  else
    die "bubblewrap (bwrap) not found at /usr/bin/bwrap or /usr/local/bin/bwrap; refusing unsandboxed build"
  fi
else
  case "$bwrap_bin" in
    /*) ;;
    *) die "--bwrap must be an absolute path: ${bwrap_bin}" ;;
  esac
  [ ! -L "$bwrap_bin" ] || die "refusing symlink bwrap binary: ${bwrap_bin}"
  [ -f "$bwrap_bin" ] && [ -x "$bwrap_bin" ] || die "bwrap binary is not executable: ${bwrap_bin}"
fi

# Prepare isolated HOME and TMPDIR strictly inside appRoot (APP-BUILD-SANDBOX-TMPDIR-CANONICAL).
sandbox_home="${app_root}/.sandbox-home"
sandbox_tmp="${app_root}/.sandbox-tmp"
mkdir -p -m 700 -- "$sandbox_home" "$sandbox_tmp"

bwrap_cmd=(
  "$bwrap_bin"
  --clearenv
  --setenv PATH /usr/local/bin:/usr/bin:/bin
  --setenv HOME "$sandbox_home"
  --setenv TMPDIR "$sandbox_tmp"
  --setenv CI 1
  --setenv NEXT_TELEMETRY_DISABLED 1
  --setenv NODE_ENV production
  --ro-bind / /
  --dev /dev
  --proc /proc
  --tmpfs /tmp
  --bind "$app_root" "$app_root"
  --chdir "$app_root"
  --unshare-net
  --unshare-pid
  --unshare-ipc
  --unshare-uts
  --new-session
  --die-with-parent
  --cap-drop ALL
  --
  "$@"
)

current_uid="$(id -u)"
current_user="$(id -un)"

if [ "$current_uid" -eq 0 ]; then
  if command -v runuser >/dev/null 2>&1; then
    exec runuser -u "$sandbox_user" -- "${bwrap_cmd[@]}"
  elif command -v setpriv >/dev/null 2>&1; then
    target_uid="$(id -u "$sandbox_user" 2>/dev/null || true)"
    target_gid="$(id -g "$sandbox_user" 2>/dev/null || true)"
    [ -n "$target_uid" ] && [ -n "$target_gid" ] || die "unprivileged user not found: ${sandbox_user}"
    [ "$target_uid" -ne 0 ] || die "refusing uid 0 for sandbox user: ${sandbox_user}"
    exec setpriv --reuid="$target_uid" --regid="$target_gid" --clear-groups --no-new-privs -- "${bwrap_cmd[@]}"
  else
    die "running as root but neither runuser nor setpriv is available to drop privileges to ${sandbox_user}"
  fi
fi

if [ "$current_user" != "$sandbox_user" ]; then
  die "current unprivileged user (${current_user}) does not match required sandbox user (${sandbox_user}); run as ${sandbox_user} or drop privileges from root"
fi

exec "${bwrap_cmd[@]}"
