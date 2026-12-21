#!/bin/bash
# cell: DR-GOLDEN-DAILY-REVIVE (0.4.19 · P0) · owner(A): GUARDIAN · called by hq-cloud-up.sh as its tailnet join hook: hq-cloud-tailnet-join.sh <vm>
# S: the daily golden bake re-provisions the warm standby hq-cloud from a SANITIZED image (no ssh key · no vault · no tailnet node).
# C: hq-cloud-up.sh called this hook «if present» and none was in scripts/dr — the refreshed standby came up off the tailnet and
#    without the ssh key to dream, so the unattended move (startup-script pulls the newest decision from dream) could never start.
# Q: after a re-provision, does the standby rejoin the tailnet and reach dream's decisions — measured, never assumed?
# A: on the VM: ① cred-restore.sh (baked tool · identity = GSM via the VM's own hq-dr-restore SA) restores only `ssh` ⊕ `eln-vault`
#    (never owner OAuth copies: --skip-owner) ② `tailscale up` with the vault's reusable TAILSCALE_AUTHKEY (a 0600 temp file, removed
#    at once · the key never reaches argv or output) ③ the decision pull check: ssh to dream ⊕ its decisions dir readable — the same
#    path hq-cloud-startup.sh pulls from. Any step failing = rc≠0 (hq-cloud-up: «join-failed», not ready).
# Last line JSON {"vm","joined","pull","step","note"} · never prints a secret.
# Context (exported by hq-cloud-up.sh): DR_JOIN_PROJECT · DR_JOIN_ZONE · DR_JOIN_USER · DR_JOIN_HQD · DR_JOIN_ACCOUNT · DR_JOIN_IMP · DR_DREAM
set -u
NAME=${1:?vm name}
PROJECT=${DR_JOIN_PROJECT:?}; ZONE=${DR_JOIN_ZONE:?}; U=${DR_JOIN_USER:?}; HQD=${DR_JOIN_HQD:?}
DREAM=${DR_DREAM:-gcp-dream}
out(){ printf '{"vm":"%s","joined":%s,"pull":%s,"step":"%s","note":"%s"}\n' "$NAME" "$1" "$2" "$3" "$4"; }
gssh(){ gcloud ${DR_JOIN_ACCOUNT:+--account=$DR_JOIN_ACCOUNT} ${DR_JOIN_IMP:-} --project="$PROJECT" compute ssh "$NAME" --zone "$ZONE" --tunnel-through-iap --quiet --command "$*" >/dev/null 2>&1; }
HR=${DR_JOIN_HOME_ROOT:-/home}   # the guest's home root (tests point it at a fake guest)
TOOLS="$HR/$U/$HQD/seat-state/OP/dr-1213/tools"
# ① ssh key ⊕ vault from the credential bundle (as the HQ user · its own HOME)
gssh "sudo -u $U -H bash -lc 'bash $TOOLS/cred-restore.sh --home \$HOME --class cred --only ssh,eln-vault --identity gsm --source gcs --skip-owner >/dev/null 2>&1'" \
  || { out false false restore "cred-restore ssh,eln-vault failed"; exit 1; }
# ② tailnet: the reusable authkey from the restored vault, via a 0600 file (never argv) · removed whatever happens
gssh "sudo bash -c 'k=\$(mktemp) && chmod 600 \$k && python3 -c \"import json,sys; d=json.load(open(sys.argv[1])).get(\\\"secrets\\\",{}); v=d.get(\\\"TAILSCALE_AUTHKEY\\\"); v=v.get(\\\"value\\\") if isinstance(v,dict) else v; sys.stdout.write(v or \\\"\\\")\" $HR/$U/.elanous/secrets.json > \$k; [ -s \$k ] || { rm -f \$k; exit 12; }; tailscale up --auth-key=file:\$k --hostname=${DR_JOIN_TARGET:-$NAME}; rc=\$?; rm -f \$k; exit \$rc'" \
  || { out false false tailscale "tailscale up with the vault authkey failed (or no TAILSCALE_AUTHKEY in the vault)"; exit 1; }
# ③ the decision pull path of hq-cloud-startup.sh: ssh to dream as the HQ user ⊕ the decisions dir readable
gssh "sudo -u $U -H bash -c 'ssh -o BatchMode=yes -o ConnectTimeout=10 $DREAM \"d=\\\$HOME/.elanous-hq/dr/decisions; [ -d \\\"\\\$d\\\" ] && [ -r \\\"\\\$d\\\" ] && [ -x \\\"\\\$d\\\" ]\"'" \
  || { out true false pull "joined, but the decision pull path to $DREAM failed"; exit 1; }
out true true ok "tailnet joined · decision pull path to $DREAM ok"
