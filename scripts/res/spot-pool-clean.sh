#!/usr/bin/env bash
# SPOT-WARM-POOL-LEND-CLEAN-RETURN · runs ON the spot (sent over ssh stdin) · spot-pool-clean.sh <instance id> <first|stop|clean> [seal]
#   first  remember this fresh home, its processes and its shared places (no job has run here yet). A second «first» is refused: what is
#          there by then may be a job's.
#   stop   end every process that was not there then
#   clean  put the home back to what was remembered and compare it by content, checkouts and git stores with their settings and hooks included
# What was remembered belongs to the same user as the job, so «first» answers with a seal of it, HQ keeps the seal, and «clean» compares.
# The last line is the answer: {"procs":N} or {"left":N,"keys":N,"seal":"…"}. A step that fails prints no answer, and HQ drops the spot.
# It deletes a home, so it does nothing unless this machine is the rented one HQ means.
set -uo pipefail; export LC_ALL=C
want=${1:?} mode=${2:?} sealed=${3:-}
{ [[ $(uname) == Linux && -d $HOME/.elanous/spot ]] && [[ $want == "$(cat /var/lib/cloud/data/instance-id 2>/dev/null)" || $want == "elanous-$(hostname)" ]]; } ||
  { echo "not the spot $want: nothing was touched" >&2; exit 3; }
base=/var/tmp/elanous-pool-base; me=$(id -u); app=.local/share/elanous; key=$HOME/.cache/elanous_brain_relay_token
# Not copied, because of their size or because HQ reaches the spot through them. They are only compared, and a change drops the spot.
# An install rewrites the store's small index files (*.npm), so those are copied and put back.
opt=(--include=/.bun/ --include=/.bun/install/ --include=/.bun/install/cache/ '--include=/.bun/install/cache/*.npm' '--exclude=/.bun/**')
for k in .npm $app/versions $app/bin .elanous/spot .ssh/authorized_keys; do opt+=("--exclude=/$k"); done

# By content: the product that runs, the watcher and the login keys. By name, size and time: the packages and the builds that do not run
# (reading those too took over a minute on a spot's disk).
exact() { (cd "$HOME" && set -- "$app/current/node_modules/elanous/" $app/bin .elanous/spot/spot-notice-watch.sh .ssh/authorized_keys
  { find "$@" -type l -printf '%p -> %l\n'; find "$@" -type f -print0 | xargs -0r sha256sum; } 2>/dev/null | sort); }
seal() { (cd "$base" && { find home exact caches cron boxes shared procs -printf '%p %y %m %l\n' | sort; find home exact caches cron boxes shared procs -type f -print0 | sort -z | xargs -0r sha256sum; } | sha256sum | cut -d' ' -f1); }
caches() { (cd "$HOME" && find .bun .npm $app/versions \( -type f -o -type l \) ! -regex '\.bun/install/cache/[^/]*\.npm' -printf '%U %y %s %T@ %p\0' 2>/dev/null | sort -z); }
cron() { crontab -l 2>/dev/null; }
boxes() { docker ps -aq --no-trunc 2>/dev/null | sort; }
# «<owner> <type> <size> <time> <path>» of everything in the places every user can write to, also inside another user's directory. A service's
# own private directory is left out. With sudo the closed directories are read too.
shared() {
  local as=; ! sudo -n true 2>/dev/null || as='sudo -n'
  { $as find /tmp /var/tmp /dev/shm -mindepth 1 \( -path "$base" -o -name 'systemd-private-*' -user 0 \) -prune -o -type d -printf '%U d 0 0 %p\0' -o -printf '%U %y %s %T@ %p\0'
    find "/run/user/$me" -mindepth 1 -maxdepth 1 ! -name 'systemd*' -printf '%U r 0 0 %p\0'; } 2>/dev/null | sort -z
}
paths() { sed -z 's/^[^ ]* [^ ]* [^ ]* [^ ]* //' | sort -z; }
# Only what this user owns and what was not there at first is deleted. The rest is compared.
drop_new() { comm -z -13 <(paths < "$base/shared") <(shared | grep -z "^$me " | paths) | xargs -0r rm -rf --; }
# The package store grows with every install. What a job added there is deleted; what it changed or removed drops the spot.
drop_added() { (cd "$HOME" && comm -z -13 <(paths < "$base/caches") <(caches | paths) | grep -z '^\.bun/\|^\.npm/' | xargs -0r rm -f --); }
now() { exact > "$1/exact"; caches > "$1/caches"; cron > "$1/cron"; boxes > "$1/boxes"; shared > "$1/shared"; [[ -s $1/exact ]]; }   # no build and no login key read = no answer

# Processes of this user that are neither remembered nor part of an ssh session (this one, and HQ's probes).
# A login leaves its user manager behind; it starts nothing of a job by itself.
strays() {
  ps -eo pid=,ppid=,uid=,args= | awk -v me="$me" -v list="$base/procs" '
    BEGIN { while ((getline l < list) > 0) known[l] = 1 }
    { pid = $1; up[pid] = $2; uid = $3; a = $0; sub(/^ *[0-9]+ +[0-9]+ +[0-9]+ /, "", a); arg[pid] = a; if (uid == me) mine[pid] = 1 }
    END { for (p in mine) { if (arg[p] in known || arg[p] ~ /systemd --user$|^\(sd-pam\)/) continue
      q = p; n = 0; ssh = 0; while (q > 1 && n++ < 64) { if (arg[q] ~ /^sshd/ || q == '$$') { ssh = 1; break } q = up[q] }
      if (!ssh) print p } }'
}
differ() { rsync -ani --checksum --delete "${opt[@]}" "$base/home/" "$HOME/" | awk '$1 !~ /^\.d/' | grep -c .; }

case $mode in
  first)
    mkdir -m 700 "$base" || exit 1   # there already: this spot had a job, or an unfinished start
    [[ ! -e $key ]] || { echo '{"left":0,"keys":1}'; exit 0; }
    ps -eo uid=,args= | awk -v me="$me" '$1 == me { sub(/^ *[0-9]+ /, ""); print }' | grep -v '^sshd\|^bash -s\|^ps -eo\|^awk ' | sort -u > "$base/procs"
    rsync -a "${opt[@]}" "$HOME/" "$base/home/" && now "$base" || exit 1
    : > "$base/done"; echo "{\"left\":0,\"keys\":0,\"seal\":\"$(seal)\"}" ;;
  stop)
    [[ -e $base/done ]] || exit 1
    for sig in TERM KILL; do
      p=$(strays); [[ -n $p ]] || break
      # shellcheck disable=SC2086
      kill -"$sig" $p 2>/dev/null
      for _ in 1 2 3 4 5; do [[ -n $(strays) ]] || break; sleep 0.25; done   # give a process time to end before escalating
    done
    echo "{\"procs\":$(strays | grep -c .)}" ;;
  clean)
    [[ -e $base/done ]] || exit 1
    [[ -n $sealed && $(seal) == "$sealed" ]] || { echo '{"left":1,"keys":0,"why":"what was remembered has changed"}'; exit 0; }
    drop_added
    n=$(mktemp -d -p "$base") || exit 1; trap 'rm -rf "$n"' EXIT
    [[ -z $(cron | cmp - "$base/cron" 2>&1) ]] || if [[ -s $base/cron ]]; then crontab "$base/cron"; else crontab -r; fi 2>/dev/null
    for _ in 1 2 3; do   # HQ's own probes may write while this runs
      rsync -a --checksum --delete --force "${opt[@]}" "$base/home/" "$HOME/" || true
      drop_new 2>/dev/null
      left=$(differ); [[ $left != 0 ]] || break
    done
    now "$n" || exit 1
    # What was in a shared place at first or belongs to another user, a container, a changed build, package cache, login key or timetable is never put right here: it counts.
    left=$((left + $(comm -z -3 "$base/shared" "$n/shared" | tr -cd '\0' | wc -c) + $(comm -13 "$base/boxes" "$n/boxes" | grep -c .)))
    for f in exact caches cron; do cmp -s "$base/$f" "$n/$f" || left=$((left + 1)); done
    keys=0; [[ ! -e $key ]] || keys=1
    echo "{\"left\":$left,\"keys\":$keys}" ;;
  *) exit 2 ;;
esac
