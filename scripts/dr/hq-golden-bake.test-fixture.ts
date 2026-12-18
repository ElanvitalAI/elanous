// DR-GOLDEN-IMAGE · DR-GOLDEN-DAILY-REVIVE — the fake gcloud and DR tool list shared by hq-golden-bake.test.ts and the scene
// supervisors/GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF (no cloud call · every gcloud call is logged to $FAKE_LOG).
export const DR_TOOLS = ['dr-promote.sh', 'dr-restore.sh', 'cred-restore.sh', 'cred-smoke.sh', 'hq-cloud-services.sh', 'edge-retarget.sh', 'roster-reconcile.sh', 'cred-enum.py'];

export const FAKE_GCLOUD = `#!/bin/bash
echo "$*" >> "$FAKE_LOG"
args=" $* "
[ "\${FAKE_AUTH_FAIL:-0}" = 1 ] && { echo "Reauthentication failed" >&2; exit 1; }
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
    case "$args" in *serviceAccounts*) echo "\${FAKE_VM_SA:-hq-dr-restore@pearlplaygroud.iam.gserviceaccount.com}"; exit 0 ;; esac
    vm=$(echo "$args" | sed -E 's/.* instances describe ([^ ]+) .*/\\1/')
    grep -q "instances create $vm " "$FAKE_LOG" && ! grep -q "instances delete $vm " "$FAKE_LOG" && { echo "$vm"; exit 0; }
    echo "ERROR: The resource 'projects/p/zones/z/instances/$vm' was not found" >&2; exit 1 ;;
  *" compute ssh "*)
    case "$args" in
      *SSH-OK*) echo SSH-OK ;;
      *chown*) [ "\${FAKE_UID_FAIL:-0}" = 1 ] && exit 1 ;;
      *golden-build-guest.sh*) if [ "\${FAKE_BUILD_FAIL:-0}" = 1 ]; then echo "BUILD-FAIL eln-install rc=1"; echo "ELN 0.4.14-dev.0 261213_0510 \${FAKE_SHA}"; exit 1; fi; echo "STEP eln-install 200 0"; echo "ELN 0.4.14-dev.0 261213_0510 \${FAKE_SHA}"; echo "NODE v26.15.0"; echo BUILD-OK ;;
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
