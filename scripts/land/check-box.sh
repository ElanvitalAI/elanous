#!/bin/sh
# CHECK-MEMORY-BOX: check-box.sh <GB> <reserve GB> <command...> — one check cannot take a server down.
# 12-22 aws3: one test process held 20.8 GB of 63, its session peaked at 35.3 GB and the host stopped answering ssh.
# The check runs in its own memory scope. Over the limit the whole check ends at once and is «not measured» (exit 125 and the
# CHECK_BOX_MEMORY line), never red and never green. This shell stays outside the scope, so it is still there to say so. The size and the reserve come from land-checks-remote.yaml slots (ops-value).
# Everything a check starts goes through here: the gate desk (gate-desk/detached.ts), the land checks (land-checks-remote.ts), and
# anyone by hand. Admission (may it start, and where) is the reservation's job, not this file's.
gb=$1 reserve=$2; shift 2
root=${ELN_BOX_ROOT:-}                            # scenes only: a stand-in for / (proc, sys, var)
none() { printf '\nCHECK_BOX none: %s\n' "$1" >&2; }
[ -r "$root/proc/meminfo" ] || { none 'not a Linux host'; exec "$@"; }
total=$(awk '/^MemTotal:/{print int($2/1048576)}' "$root/proc/meminfo")
room=$((total - reserve)); [ "$room" -ge $((total / 2)) ] || room=$((total / 2))
[ "$gb" -le "$room" ] || gb=$room
XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}; export XDG_RUNTIME_DIR
# A detached check outlives its ssh session, so the user manager that holds the scope must too. This script never turns linger on: that is
# a server setting, made once on our own hosts (`loginctl enable-linger`) and by the spot start-up.
lingers() { [ -e "$root/var/lib/systemd/linger/$(id -un)" ]; }
first() { { echo 500 > "$root/proc/self/oom_score_adj"; } 2>/dev/null; }   # if the host itself runs out, a check goes before ssh does
# OOMPolicy=kill: the kernel ends every process of the scope together, so nothing runs on after a loss and prints a verdict.
box() { ( first; exec systemd-run --user --scope --quiet --unit="$unit" -p "MemoryMax=${gb}G" -p MemorySwapMax=0 -p OOMPolicy=kill -- "$@" ); }
unit=eln-check-$$-$(date +%s)
if ! lingers; then none 'linger is off on this host'; first; exec "$@"; fi
if ! (unit=$unit-try; box true) </dev/null >/dev/null 2>&1; then none 'no user scope on this host'; first; exec "$@"; fi
box "$@"; rc=$?
[ "$rc" -ge 128 ] || exit "$rc"
# Ended by a signal: was it the memory? systemd writes the reason a moment after the kernel acts. A scope that ended well is gone.
for _ in 1 2 3 4 5; do
  [ "$(systemctl --user show -p Result --value "$unit.scope" 2>/dev/null)" = oom-kill ] || { sleep 0.4; continue; }
  systemctl --user reset-failed "$unit.scope" 2>/dev/null
  printf '\nCHECK_BOX_MEMORY over %s GB\n' "$gb" >&2; exit 125
done
systemctl --user reset-failed "$unit.scope" 2>/dev/null
exit "$rc"
