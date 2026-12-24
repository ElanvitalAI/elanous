// Shared by both remote body doors. The wrapper itself stays outside the scope so it can record an exit even when a body is killed.
// It never enables lingering, and it never keeps a body from starting: a server where the limit cannot be set runs the body as before and says so.
import { loadFleetBatchPolicy } from '../../worker/fleet-batch-capacity.js';

export const BODY_KILLED = 'ELN_BODY_RESOURCE_LIMIT_OR_SIGKILL';

export function bodyScopeFunction(): string {
  const { bodyServerRoomMb: room, bodyServerTasksMax: tasks } = loadFleetBatchPolicy();
  if (!room || !tasks) throw new Error('worker-fleet policy: body server limits are required');
  return `eln_body_slice() {
  [ "$(uname -s)" = Linux ] && [ -n "\${XDG_RUNTIME_DIR:=/run/user/$(id -u)}" ] && export XDG_RUNTIME_DIR
  [ "$(uname -s)" = Linux ] && systemctl --user show-environment >/dev/null 2>&1 && [ "$(loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null)" = yes ] || return 1
  total=$(awk '/^MemTotal:/ {print $2 * 1024; exit}' /proc/meminfo)
  limit=$(awk -v total="$total" 'BEGIN {printf "%.0f", total - ${room} * 1048576}')
  [ "$limit" -gt 0 ] || return 1
  (
    flock -w 20 9 || exit 1
    systemctl --user start eln-bodies.slice || exit 1
    now="$(systemctl --user show eln-bodies.slice -p MemoryMax --value) $(systemctl --user show eln-bodies.slice -p MemorySwapMax --value) $(systemctl --user show eln-bodies.slice -p TasksMax --value)"
    [ "$now" = "$limit 0 ${tasks}" ] || systemctl --user set-property --runtime eln-bodies.slice "MemoryMax=$limit" MemorySwapMax=0 TasksMax=${tasks} || exit 1
  ) 9>"$XDG_RUNTIME_DIR/eln-bodies.lock" >/dev/null 2>&1 || return 1
  eln_body_box true >/dev/null 2>&1
}
eln_body_box() { systemd-run --user --scope --quiet --slice=eln-bodies.slice --property=OOMPolicy=continue -- "$@"; }
# How often the kernel ended a process for this limit, or a new process was refused by it.
eln_body_hits() { awk -v key="$2" '$1==key {print $2; exit}' "\${ELN_CGROUP_ROOT:-/sys/fs/cgroup}$(systemctl --user show eln-bodies.slice -p ControlGroup --value 2>/dev/null)/$1" 2>/dev/null || :; }
eln_body_start() {
  if ! eln_body_slice; then
    echo 'server has no body limit' >&2
    "$@"
    return $?
  fi
  oom=$(eln_body_hits memory.events oom_kill); full=$(eln_body_hits pids.events max)
  eln_body_box "$@"
  rc=$?
  if [ "$rc" -eq 137 ]; then
    if [ "$(eln_body_hits memory.events oom_kill)" != "$oom" ]; then echo "${BODY_KILLED}: ended: the bodies of this server used up their memory ($((limit / 1073741824)) GB)" >&2
    elif [ "$(eln_body_hits pids.events max)" != "$full" ]; then echo "${BODY_KILLED}: ended: the bodies of this server used up their processes (${tasks})" >&2
    else echo "${BODY_KILLED}: ended from outside: the limit of the bodies was not reached" >&2; fi
  fi
  return "$rc"
}`;
}
