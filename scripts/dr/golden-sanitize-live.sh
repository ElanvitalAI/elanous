#!/bin/bash
# cell: DR-GOLDEN-IMAGE · expires 2026-12-31 · owner GUARDIAN — sanitize the RUNNING builder VM (root) just before stop→image.
# The builder boots from an already-sanitized golden and the build writes no credentials; this removes what boot/build adds.
# Keeps: installed eln/bun/node · ~/<HQ dir>/repo.git (bare mirror · https origin without creds) · ~/<HQ dir>/latest (land checkout ·
# a git checkout of the repo like ~/source — its tracked files, e.g. catalog/signing/*-public.pem, are not credentials). Prints SECRET-LEFT none|list.
set -u; HQD=${GOLDEN_HQ_DIR:?GOLDEN_HQ_DIR}; n=0; rmx(){ for p in "$@"; do [ -e "$p" ] || [ -L "$p" ] || continue; rm -rf --one-file-system -- "$p" && n=$((n+1)); done; }
for h in /home/* /root; do
  [ -d $h ] || continue
  rmx $h/.codex/auth.json $h/.claude/.credentials.json $h/.claude.json $h/.grok $h/.gemini $h/.git-credentials $h/.config/git/credentials $h/.elanous-secrets $h/.config/gh $h/.config/gcloud \
      $h/.aws $h/.docker $h/.kube $h/.npmrc $h/.netrc $h/.config/age $h/.elanous $h/seat-state $h/source $h/worktrees \
      $h/.bash_history $h/.cache $h/.bun/install/cache $h/.npm/_cacache $h/.local/state
  [ -d $h/.ssh ] && { find $h/.ssh -mindepth 1 ! -name authorized_keys -exec rm -rf {} + 2>/dev/null; [ -f $h/.ssh/authorized_keys ] && : > $h/.ssh/authorized_keys; }
  [ -d $h/$HQD ] && find $h/$HQD -mindepth 1 -maxdepth 1 ! -name repo.git ! -name seat-state ! -name latest -exec rm -rf {} + 2>/dev/null
  # G4: of seat-state only the DR tools stay (OP/dr-1213/tools) — everything else under it is removed, and the tools are scanned below.
  if [ -d $h/$HQD/seat-state ]; then
    find $h/$HQD/seat-state -mindepth 1 -depth ! -path "$h/$HQD/seat-state/OP" ! -path "$h/$HQD/seat-state/OP/dr-1213" ! -path "$h/$HQD/seat-state/OP/dr-1213/tools" ! -path "$h/$HQD/seat-state/OP/dr-1213/tools/*" -exec rm -rf {} + 2>/dev/null
    if [ -d $h/$HQD/seat-state/OP/dr-1213/tools ]; then
      sc=$(bash ${GOLDEN_SECRET_SCAN:-/tmp/golden-secret-scan.sh} $h/$HQD/seat-state/OP/dr-1213/tools); scrc=$?; echo "$sc" | grep -E '^SECRET-(HIT|SCAN)' | sed 's/^/DRTOOLS /'
      [ $scrc = 0 ] || { echo "SECRET-LEFT DR tools scan rc=$scrc"; exit 3; }
    fi
  fi
  [ -f $h/$HQD/repo.git/config ] && grep -q '@github.com' $h/$HQD/repo.git/config && { echo "SECRET-LEFT repo.git origin carries creds"; exit 3; }
done
# DR-GOLDEN-PERSIST-REHEARSAL-FIXES: the HQ user's operating-house layout (no state · only the shape) — ~/.elanous is a symlink to the
# HQ state folder `hq promote` fills (src/hq/promote.ts target). With #46086 the units' --config-dir ~/.elanous-hqstate is then the
# operating house (12-13: a separate ~/.elanous made every HQ unit a test universe → test-fake-llm). Codex homes stay as empty
# 0700 directories (auth.json was removed above · placed at boot).
GU=${GOLDEN_USER:-example_user}; GH=/home/$GU; ST=${GOLDEN_HQ_STATE_DIR:-.elanous-hqstate}
if [ -d $GH ]; then
  guid=$(id -u $GU); ggid=$(id -g $GU)
  rm -rf --one-file-system -- $GH/$ST $GH/.elanous; mkdir -m 700 $GH/$ST && ln -s $ST $GH/.elanous && chown -h $guid:$ggid $GH/$ST $GH/.elanous
  for c in ${GOLDEN_CODEX_HOMES:-.codex}; do mkdir -p $GH/$c && chmod 700 $GH/$c && chown $guid:$ggid $GH/$c; done
  [ "$(readlink $GH/.elanous)" = "$ST" ] && [ -z "$(ls -A $GH/$ST)" ] && echo "LAYOUT ok ~/.elanous -> $ST (empty)" || { echo "SECRET-LEFT layout failed"; exit 5; }
fi
# Rebuild only the managed checkout and scanned tools after old source and seat state are gone.
if [ -n "${GOLDEN_WORKER_SETUP:-}" ]; then
  sudo -u "$GU" -H env GOLDEN_BUILDER=1 bash -s < "$GOLDEN_WORKER_SETUP" || { echo "BUILD-FAIL worker setup"; exit 3; }
  rm -f "$GOLDEN_WORKER_SETUP"
fi
rmx /var/lib/tailscale/tailscaled.state /var/lib/tailscale/files /tmp/src.tar.zst /tmp/repo.bundle /tmp/g-*.log
find /tmp /var/tmp -mindepth 1 -maxdepth 1 -mmin +0 ! -name 'systemd-*' -exec rm -rf {} + 2>/dev/null
rm -f /etc/ssh/ssh_host_*; : > /etc/machine-id; journalctl --rotate >/dev/null 2>&1; journalctl --vacuum-time=1s >/dev/null 2>&1
left=$(find /home /root -xdev \( -name auth.json -o -name '.credentials.json' -o -name '*.pem' -o -name 'id_ed25519' -o -name 'id_rsa' -o -name '.git-credentials' -o -name 'git-credentials' -o -name 'hosts.yml' \) 2>/dev/null | grep -v -E "/node_modules/|/share/elanous/.*/test|/source/|/$HQD/latest/" | head -20)
echo "SANITIZE removed=$n"; [ -n "$left" ] && { echo "SECRET-LEFT:"; echo "$left"; exit 4; } || echo "SECRET-LEFT none"
fstrim -v / 2>&1 | tail -1; sync
