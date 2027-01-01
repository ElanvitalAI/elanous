#!/bin/bash
# cell: DR-GOLDEN-IMAGE G4 (0.4.14 · P0) · owner(A): GUARDIAN · 작성 OP DR 손 12-13 · expires: 2027-01-15
# hq-cloud-startup.sh — GCE metadata `startup-script` of the cloud HQ VM (runs as root on every boot · INTERFACES §3a).
# Scene ② unattended: gcp-dream starts the stopped `hq-cloud` → this script pulls the newest decision file from dream
#   and runs `dr-promote.sh --decision <file> --apply` once, as a user unit of the HQ user.
# It acts only when ALL hold: role attribute = hq-cloud-hq ∧ approval.state ∈ {yes,auto} ∧ scenario = B_CLOUD ∧ target = $(hostname)
#   ∧ the decision id was not run on this VM before. Anything else is a no-op (exit 0): a planned move or a boot test is harmless.
# A failure (pull · launch) is reported as a failure: status JSON line in $STATE/startup-last.json + journal, exit 1. Never prints secrets.
# Labels are not readable from the metadata server, so hq-cloud-up.sh mirrors the role label into the `elanous-role` attribute.
set -u
MD=http://metadata.google.internal/computeMetadata/v1/instance/attributes
md(){ curl -fsS -m 5 -H 'Metadata-Flavor: Google' "$MD/$1" 2>/dev/null; }
U=${DR_STARTUP_USER:-$(md elanous-user)}; U=${U:-example_user}
HQD=${DR_STARTUP_HQ_DIR:-$(md elanous-hq-dir)}; HQD=${HQD:-elanous-hq}
H=${DR_STARTUP_HOME:-/home/$U}
ROLE=${DR_STARTUP_ROLE-$(md elanous-role)}
HOST=${DR_STARTUP_HOST:-$(hostname -s)}
TOOLS=${DR_STARTUP_TOOLS:-$H/$HQD/seat-state/OP/dr-1213/tools}
STATE=${DR_STARTUP_STATE:-$H/.elanous-hq/dr/startup}
DECDIR=${DR_STARTUP_DECDIR:-$H/$HQD/seat-state/OP/dr-1213/decisions}
DREAM=${DR_DREAM:-$(md dr-dream)}; DREAM=${DREAM:-gcp-dream}
mkdir -p "$STATE" 2>/dev/null
out(){ # out <outcome> <rc> <note> [decision]
  local line; line=$(printf '{"at":"%s","host":"%s","role":"%s","outcome":"%s","decision":"%s","note":"%s"}' "$(TZ=Asia/Seoul date +%FT%T)" "$HOST" "${ROLE:-}" "$1" "${4:-}" "$3")
  echo "$line" > "$STATE/startup-last.json"; echo "$line" >> "$STATE/startup.jsonl"; echo "[hq-cloud-startup] $line"; exit "$2"; }
[ "$ROLE" = hq-cloud-hq ] || out noop-role 0 "role attribute is not hq-cloud-hq"
# run as the HQ user (root at boot → runuser; already that user → direct).
asuser(){ if [ "$(id -un)" = "$U" ]; then "$@"; else runuser -u "$U" -- "$@"; fi; }
# pull: newest DEC file on dream (dream cannot ssh out — the executor pulls · INTERFACES §3). DR_STARTUP_PULL overrides (tests).
# An unreadable decisions dir or a failed listing on dream is a failed pull (rc 3), never «no decision».
pull(){ if [ -n "${DR_STARTUP_PULL:-}" ]; then bash -c "$DR_STARTUP_PULL"; else
  asuser ${DR_STARTUP_SSH:-ssh} -o BatchMode=yes -o ConnectTimeout=10 "$DREAM" 'd=$HOME/.elanous-hq/dr/decisions; [ -d "$d" ] && [ -r "$d" ] && [ -x "$d" ] || exit 3; l=$(cd "$d" && ls -1t) || exit 3; f=$(printf "%s\n" "$l" | grep -E "^DEC-[0-9]+-[0-9]+\.json$" | head -1); [ -n "$f" ] || exit 0; [ -r "$d/$f" ] || exit 3; [ -s "$d/$f" ] || exit 4; cat "$d/$f" && printf "%s" " "'; fi; }
DEC=$(pull); prc=$?
[ $prc != 4 ] || out decision-unreadable 1 "newest decision file is empty"
[ $prc = 0 ] || out pull-failed 1 "decision pull from $DREAM failed rc=$prc"
[ "${DR_STARTUP_PROBE:-}" != 1 ] || [ -n "$DEC" ] || out pull-ok 0 "decision directory readable"
[ -n "$DEC" ] || out noop-no-decision 0 "no decision file on $DREAM"
v=$(printf '%s' "$DEC" | python3 -c 'import json,sys
try: d=json.load(sys.stdin)
except Exception: print("BAD"); sys.exit(0)
a=d.get("approval") or {}
print("\t".join(str(x if x is not None else "") for x in (d.get("decision_id"),d.get("scenario"),a.get("state"),d.get("target"))))') || v=BAD
[ "$v" != BAD ] || out decision-unreadable 1 "decision file is not valid JSON"
IFS=$'\t' read -r ID SC AP TG <<<"$v"
case "$ID" in DEC-[0-9]*-[0-9]*) ;; *) out decision-unreadable 1 "decision_id missing or malformed" ;; esac
[ "${DR_STARTUP_PROBE:-}" != 1 ] || out pull-ok 0 "decision readable"
[ "$SC" = B_CLOUD ] || out noop-scenario 0 "scenario=$SC (not B_CLOUD)" "$ID"
case "$AP" in yes|auto) ;; *) out noop-approval 0 "approval.state=$AP" "$ID" ;; esac
[ "$TG" = "$HOST" ] || out noop-target 0 "target=$TG ≠ host=$HOST" "$ID"
[ ! -e "$STATE/done-$ID" ] || out noop-already-run 0 "decision already launched on this VM" "$ID"
[ -x "$TOOLS/dr-promote.sh" ] || out tools-missing 1 "dr-promote.sh missing in the image ($TOOLS)" "$ID"
uid=$(id -u "$U" 2>/dev/null) || out launch-failed 1 "user $U missing" "$ID"
F=$DECDIR/$ID.json
mkdir -p "$DECDIR" || out decision-write-failed 1 "mkdir $DECDIR failed" "$ID"
printf '%s\n' "$DEC" > "$F" || out decision-write-failed 1 "write $F failed" "$ID"
# at boot this runs as root and hands the file to the HQ user; run as that user already, there is nothing to hand over.
if [ "$(id -u)" = 0 ]; then chown -R "$uid" "$DECDIR" || out decision-write-failed 1 "chown $DECDIR failed" "$ID"; fi
# run once as a user unit (linger is on for the HQ user) and WAIT for dr-promote's result: only a successful promote writes the
# done marker; a failed promote is recorded (exit 1) and the next boot retries it. DR_STARTUP_RUN overrides the whole launch (tests).
if [ -n "${DR_STARTUP_RUN:-}" ]; then DR_ID=$ID DR_DEC_FILE=$F bash -c "$DR_STARTUP_RUN"; lrc=$?
else
  asuser env XDG_RUNTIME_DIR=/run/user/$uid ${DR_STARTUP_SYSTEMD_RUN:-systemd-run} --user --wait --collect --unit "dr-promote-$ID" \
    --setenv=DR_APPLY_CONFIRM=TRANSFER "$TOOLS/dr-promote.sh" --decision "$F" --apply; lrc=$?
fi
[ $lrc = 0 ] || out promote-failed 1 "dr-promote user unit dr-promote-$ID rc=$lrc (next boot retries)" "$ID"
: > "$STATE/done-$ID" || out state-write-failed 1 "done marker not written" "$ID"
out promoted 0 "dr-promote --apply finished ok in user unit dr-promote-$ID" "$ID"
