#!/bin/sh
# eln-offload-shim — HEAVY-OFFLOAD (0.4.8 P0 · graphs/policies/heavy-offload.yaml · 내부 문서 `GATE-INTAKE` §11).
# `eln offload shims install` copies this file as each shimmed tool (bun · bunx · tsc) into the HQ shim dir, first on PATH.
#   · on the HQ, a heavy call (class rules = the generated shim-rules.sh next to this file) → `eln offload run --class <c>` — the desk runs it on a
#     remote host at a snapshot of this worktree and hands back the same stdout · stderr · exit code.
#   · everything else (light call · off the HQ · rules missing · inside an offload) → the real tool at once, untouched.
#   · never loops: the real tool = the first on PATH that is not an offload shim · an offload's own children carry
#     ELANOUS_OFFLOAD_CHILD=1 · `eln offload run` is started by the real bun (absolute path in the rules).
#   · fail-open: eln cannot start (126/127) → the real tool runs.
#   · rollback: take the shim dir off PATH (or delete its shim-rules.sh) — nothing else changes.
tool=$(basename "$0")
self_dir=$(cd "$(dirname "$0")" 2>/dev/null && pwd -P)
real=''
old_ifs=$IFS; IFS=:
for d in $PATH; do
  [ -n "$d" ] || continue
  [ -x "$d/$tool" ] && [ ! -d "$d/$tool" ] || continue
  dd=$(cd "$d" 2>/dev/null && pwd -P) || continue
  [ "$dd" = "$self_dir" ] && continue
  head -c 256 "$d/$tool" 2>/dev/null | grep -q 'eln-offload-shim' && continue
  real="$d/$tool"; break
done
IFS=$old_ifs
if [ -z "$real" ]; then echo "eln-offload-shim: real $tool not found on PATH" >&2; exit 127; fi
[ -n "${ELANOUS_OFFLOAD_CHILD:-}" ] && exec "$real" "$@"
rules="$self_dir/shim-rules.sh"
[ -r "$rules" ] || exec "$real" "$@"
. "$rules" 2>/dev/null || exec "$real" "$@"
[ "${OFFLOAD_ENABLED:-0}" = 1 ] || exec "$real" "$@"
eval "role=\${$OFFLOAD_ROLE_ENV:-}"
if [ -n "$role" ]; then
  [ "$role" = hq ] || exec "$real" "$@"
else
  case " $OFFLOAD_HQ_HOSTS " in *" ${OFFLOAD_SELF:-} "*) ;; *) exec "$real" "$@";; esac
fi
cls=$(offload_class "$tool" "$*") || exec "$real" "$@"
[ -n "$cls" ] || exec "$real" "$@"
eval "ELN_OFFLOAD_SHIM_ACTIVE=1 $OFFLOAD_ELN offload run --class \"\$cls\" --tool-path \"\$real\" -- \"\$tool\" \"\$@\""
rc=$?
if [ "$rc" -eq 126 ] || [ "$rc" -eq 127 ]; then
  echo "eln-offload-shim: eln did not start (rc $rc) — running $tool here" >&2
  ELANOUS_OFFLOAD_CHILD=1 exec "$real" "$@"
fi
exit "$rc"
