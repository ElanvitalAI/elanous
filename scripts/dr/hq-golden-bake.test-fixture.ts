// DR-GOLDEN-IMAGE · DR-GOLDEN-DAILY-REVIVE — the fake gcloud and DR tool list shared by hq-golden-bake.test.ts and the scene
// supervisors/GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF (no cloud call · every gcloud call is logged to $FAKE_LOG).
import { serverBunPolicy } from '../../src/kit/server-bun/index.js';

export const DR_TOOLS = ['dr-promote.sh', 'dr-restore.sh', 'cred-restore.sh', 'cred-smoke.sh', 'hq-cloud-services.sh', 'edge-retarget.sh', 'roster-reconcile.sh', 'cred-enum.py'];

export const WORKER_OUTPUT = `echo "epoch=$(date +%s)
head_epoch=$(date +%s)
tailnet=ok
bun=${serverBunPolicy().version}
server_bun=${serverBunPolicy().version}
tool_typst=ok
tool_pwsh=ok
node=v26.0
git=git
repo=source
native=ok
disk_free_kb=80000000
mem_total_kb=32000000
git_name=elanous-capsule
git_email=capsule@elanous.invalid
work_tree=true
origin_url=https://example.invalid/repo.git
mirror_clean=ok
source_managed=ok
source_whole=ok
history_whole=ok
gh=ok
codex=ok
eln_version=0.4.14
gate_mirror=ok
gate_mirror_main=${'a'.repeat(40)}
gate_mirror_main_epoch=$(date +%s)
gate_mirror_now=$(date +%s)
pty_spawn=ok
gate_runtime=\${FAKE_GUARD:-ok}
worker_layout=ok
logins=LOGINS none"`;

export const FAKE_GCLOUD = `#!/bin/bash
echo "$*" >> "$FAKE_LOG"
args=" $* "
[ "\${FAKE_AUTH_FAIL:-0}" = 1 ] && { echo "Reauthentication failed" >&2; exit 1; }
if [ -n "$FAKE_WARM" ]; then
  case "$args" in
    *" instances describe $DR_HQ_VM "*status*) echo "\${FAKE_STATE:-TERMINATED}"; exit 0 ;;
    *" instances describe $DR_HQ_VM "*disks*) cat "$FAKE_WARM"; exit $? ;;
    *" instances create $DR_HQ_VM-stage-"*) echo "$args" | sed -E 's/.* --image ([^ ]+) .*/\\1/' > "$FAKE_WARM.image" ;;
    *" disks describe $DR_HQ_VM-stage-"*) cat "$FAKE_WARM.image"; exit $? ;;
    *" instances detach-disk $DR_HQ_VM "*) : > "$FAKE_WARM" ;;
    *" instances attach-disk $DR_HQ_VM "*)
      [[ "$args" == *--boot* ]] || exit 1
      [[ "$FAULT" = attach && "$args" == *-stage-* ]] && exit 1
      echo "$args" | sed -E 's/.* --disk=([^ ]+) .*/\\1/' > "$FAKE_WARM" ;;
    *" images create "*) [ "$FAULT" = image ] && exit 1 ;;
    *" compute ssh "*cred-restore.sh*"--only ssh,eln-vault"*) [ "$FAULT" = restore ] && exit 1 ;;
    *" compute ssh "*'tailscale up --auth-key=file:'*) [ "$FAULT" = join ] && exit 1 ;;
    *" compute ssh "*DR_STARTUP_PROBE=1*)
      DR_STARTUP_USER=$(id -un) DR_STARTUP_STATE="$FAKE_WARM.state" DR_STARTUP_ROLE=hq-cloud-hq DR_STARTUP_PROBE=1 \\
        DR_STARTUP_HQ_DIR=test DR_DREAM=observer DR_STARTUP_SSH="$DR_DIR/tools/poll" bash "$FAKE_STARTUP"
      exit $? ;;
  esac
fi
case "$args" in
  *" images describe-from-family "*) echo "elanous-hq-golden-20261212-0510" ;;
  *" images list "*) printf '%s\\n' \${FAKE_IMAGES:-} ;;
  *" images describe "*) echo 61000000000 ;;
  *" disks list "*) [ "\${FAKE_DISKS_FAIL:-0}" = 1 ] && { echo "Reauthentication failed" >&2; exit 1; }; printf '%s\\n' \${FAKE_USED:-} ;;
  *" compute scp "*) case "$args" in *repo.bundle*) [ "\${FAKE_SCP_BUNDLE_FAIL:-0}" = 1 ] && exit 1 ;; esac ;;
  *" disks describe "*) echo "\${FAKE_PREV_IMG:-}" ;;
  *" instances delete "*) [ "\${FAKE_DELETE_FAIL:-0}" = 1 ] && exit 1 ;;
  *" instances add-metadata "*) [ "\${FAKE_ADDMETA_FAIL:-0}" = 1 ] && exit 1 ;;
  *" instances set-service-account "*) [ "\${FAKE_SETSA_FAIL:-0}" = 1 ] && exit 1 ;;
  *" instances describe "*)
    [ "\${FAKE_DESCRIBE_ERR:-0}" = 1 ] && { echo "Reauthentication failed" >&2; exit 1; }
    case "$args" in *serviceAccounts*) echo "\${FAKE_VM_SA:-hq-dr-restore@example-project.iam.gserviceaccount.com}"; exit 0 ;; esac
    vm=$(echo "$args" | sed -E 's/.* instances describe ([^ ]+) .*/\\1/')
    grep -q "instances create $vm " "$FAKE_LOG" && ! grep -q "instances delete $vm " "$FAKE_LOG" && { echo "$vm"; exit 0; }
    echo "ERROR: The resource 'projects/p/zones/z/instances/$vm' was not found" >&2; exit 1 ;;
  *" compute ssh "*)
    case "$args" in
      *worker-readiness*) ${WORKER_OUTPUT} ;;
      *SSH-OK*) echo SSH-OK ;;
      *chown*) [ "\${FAKE_UID_FAIL:-0}" = 1 ] && exit 1 ;;
      *golden-build-guest.sh*) if [ "\${FAKE_BUILD_FAIL:-0}" = 1 ]; then echo "BUILD-FAIL eln-install rc=1"; echo "ELN 0.4.14-dev.0 261213_0510 \${FAKE_SHA}"; exit 1; fi; if [ "\${FAKE_ELS_PREP_MISSING:-0}" = 1 ]; then echo "STEP eln-install 200 0"; echo "ELN 0.4.14-dev.0 261213_0510 \${FAKE_SHA}"; echo "NODE v26.15.0"; echo BUILD-OK; exit 0; fi; echo "STEP els-hand-prep 1 0"; echo "STEP eln-install 200 0"; echo "ELN 0.4.14-dev.0 261213_0510 \${FAKE_SHA}"; echo "NODE v26.15.0"; echo BUILD-OK ;;
      *"hq standby-units --install"*) echo "\${FAKE_UNITS:-units 4/4}" ;;
      *golden-sanitize-live.sh*) if ! echo "$args" | grep -q 'GOLDEN_HQ_DIR=[A-Za-z0-9]'; then echo "GOLDEN_HQ_DIR: unset"; elif [ "\${FAKE_SECRET:-0}" = 1 ]; then echo "SECRET-LEFT:"; echo "/home/u/.codex/auth.json"; else echo "SECRET-LEFT none"; echo "LAYOUT ok"; fi ;;
      */usr/local/bin/hq-cloud-startup.sh*) [ "\${FAKE_G4_STARTUP_MISSING:-0}" = 1 ] && exit 127; [ "\${FAKE_G4_TOOLS_MISSING:-0}" = 1 ] || echo TOOLS-OK; echo '[hq-cloud-startup] {"outcome":"noop-no-decision"}' ;;
      *eln\\ --version*|*"eln --version"*)
        [ "\${FAKE_ELN_MISSING:-0}" = 1 ] && { echo "bash: line 1: eln: command not found"; exit 127; }
        case "$args" in *boottest*) [ "\${FAKE_BOOT_BAD:-0}" = 1 ] && { echo "0.4.13 old 000000000000"; exit 0; } ;; esac
        echo "0.4.14-dev.0 261213_0510 \${FAKE_SHA}" ;;
    esac ;;
esac
exit 0
`;

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function workerFixture(root: string) {
  for (const f of ['OP/tools/hq-find-guard/bin/bun', 'K-EAST/tools/heavy-slot.py', 'K-EAST/tools/heavy-slot-review-cap.txt']) {
    const file = join(root, f);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, f.endsWith('.txt') ? '2\n' : '#!/bin/sh\nexit 0\n');
  }
  writeFileSync(join(root, 'bin', 'eln'), `#!/bin/bash
if [ "$1" = --version ]; then echo "0.4.14 local $FAKE_SHA"; exit 0; fi
echo "export $4='fixture-key'"
`, { mode: 0o755 });
}
