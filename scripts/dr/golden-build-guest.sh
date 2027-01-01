#!/bin/bash
# cell: DR-GOLDEN-IMAGE · expires 2026-12-31 · owner: GUARDIAN(작성 OP DR 손 가) · runs ON the builder VM as root.
# Input: /tmp/src.tar.zst (git archive at rail sha) · optional /tmp/repo.bundle (origin/main) · $1 = rail sha
# Steps: ① fix home UID drift (image user uid ≠ guest-agent uid) ② system node (policy version · sha256 · apt deps) ③ eln install from
#        source at rail sha ④ repo mirror from bundle ⑤ gate mirror ⑥ systemd linger · no secrets written. Prints «STEP name sec rc».
set -u
U=${GOLDEN_USER:-example_user}; H=/home/$U; SHA=${1:?rail sha}; HQD=${GOLDEN_HQ_DIR:?GOLDEN_HQ_DIR (HQ dir name under home · from resource facts)}
# A required step that fails prints «BUILD-FAIL <step>» and the script exits non-zero (the bake refuses to image it).
FAILED=''
st(){ echo "STEP $1 $(( $(date +%s) - $2 )) $3"; }
need(){ st "$1" "$2" "$3"; [ "$3" = 0 ] || { echo "BUILD-FAIL $1 rc=$3"; FAILED="$FAILED $1"; }; }
t=$(date +%s); uid=$(id -u $U); gid=$(id -g $U)
if [ "$(stat -c %u $H)" != "$uid" ]; then chown -R $uid:$gid $H; fi; need uid-fix $t $?
loginctl enable-linger $U; st linger $t $?
# The cloud HQ runs the daily bake itself (hq-golden-daily trigger) → the image needs gcloud (12-13: the 12-01 image had none).
t=$(date +%s); command -v gcloud >/dev/null 2>&1 || snap install google-cloud-cli --classic >/dev/null 2>&1 || { apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq google-cloud-cli >/dev/null 2>&1; }; command -v gcloud >/dev/null 2>&1; st gcloud $t $?
# DR-GOLDEN-PERSIST-REHEARSAL-FIXES ②: the system node the codex app-server runs on (12-13: /usr/bin/node v18 → app-server exit 1).
# Version · platform · sha256 · apt deps come from the bake (policy golden_roles[hq].node). The download must match the pinned sha256.
t=$(date +%s); NV=${GOLDEN_NODE_VERSION:?GOLDEN_NODE_VERSION (policy)}; NP=${GOLDEN_NODE_PLATFORM:?GOLDEN_NODE_PLATFORM}; NS=${GOLDEN_NODE_SHA256:?GOLDEN_NODE_SHA256}
aok=0; for p in ${GOLDEN_APT//,/ }; do dpkg -s "$p" >/dev/null 2>&1 || { apt-get update -qq >/dev/null 2>&1; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$p" >/dev/null 2>&1; }; dpkg -s "$p" >/dev/null 2>&1 || { echo "APT-MISSING $p"; aok=1; }; done; need apt-deps $t $aok
t=$(date +%s); ND=/usr/local/lib/nodejs/node-$NV-$NP; NT=/tmp/node-$NV-$NP.tar.xz
if [ "$(/usr/local/bin/node --version 2>/dev/null)" != "$NV" ]; then
  curl -fsSL "https://nodejs.org/dist/$NV/node-$NV-$NP.tar.xz" -o $NT && echo "$NS  $NT" | sha256sum -c --quiet - && mkdir -p $ND && tar -xJf $NT -C $ND --strip-components=1 \
    && for b in node npm npx corepack; do [ -e $ND/bin/$b ] && ln -sfn $ND/bin/$b /usr/local/bin/$b; done; rm -f $NT
fi
[ "$(env -i PATH=/usr/local/bin:/usr/bin:/bin node --version 2>/dev/null)" = "$NV" ]; need system-node $t $?
t=$(date +%s); S=$H/source/elanous; R=$H/$HQD/repo.git; rm -rf $S $R; mkdir -p $H/source $H/$HQD; chown $uid:$gid $H/source $H/$HQD
if [ -s /tmp/repo.bundle ]; then
  sudo -u $U -H git init --bare --quiet $R && sudo -u $U -H git -C $R fetch --quiet /tmp/repo.bundle 'refs/remotes/origin/main:refs/heads/main' $(git bundle list-heads /tmp/repo.bundle 2>/dev/null | grep -q ' refs/golden/build$' && echo refs/golden/build:refs/golden/build) \
   && sudo -u $U -H git -C $R remote add origin https://github.com/joosung80/elanous-agent.git \
   && sudo -u $U -H git clone --quiet $R $S && { ! sudo -u $U -H git -C $R rev-parse --verify --quiet refs/golden/build >/dev/null || sudo -u $U -H git -C $S fetch --quiet $R refs/golden/build; } && sudo -u $U -H git -C $S checkout --quiet --detach $SHA && sudo -u $U -H git -C $S remote set-url origin https://github.com/joosung80/elanous-agent.git \
   && { sudo -u $U -H git -C $R update-ref -d refs/golden/build 2>/dev/null; true; }
  need repo-mirror+checkout $t $?
else
  tar -I zstd -xf /tmp/src.tar.zst -C $H/source && chown -R $uid:$gid $H/source; need src-extract $t $?
fi
t=$(date +%s)
sudo -u $U -H bash -lc "export PATH=\$HOME/.bun/bin:/usr/local/bin:\$HOME/.local/bin:\$PATH; cd $S && want=\$(cat .bun-version 2>/dev/null); [ -z \"\$want\" ] || [ \"\$(bun --version)\" = \"\$want\" ] || curl -fsSL https://bun.sh/install | bash -s \"bun-v\$want\" >/tmp/g-bunup.log 2>&1; bun install --frozen-lockfile >/tmp/g-install.log 2>&1 && { [ ! -d apps/pwa ] || (cd apps/pwa && bun install --frozen-lockfile >>/tmp/g-install.log 2>&1); } && bun bin/elanous.mjs nexus build >/tmp/g-nexusbuild.log 2>&1 && ELANOUS_ACTOR=GUARDIAN ELANOUS_TRACK=GUARDIAN ELANOUS_INSTALL_INTERACTIVE=1 ELANOUS_INSTALL_ANSWER=y ELANOUS_INSTALL_SETUP_EXEC=/usr/bin/true \$HOME/.local/bin/eln self-update --from $S --dev >/tmp/g-selfupdate.log 2>&1"; need eln-install $t $?
[ -f $S/package.json ] || { echo "BUILD-FAIL source-missing"; FAILED="$FAILED source-missing"; }
# FIXED-VM-GOLDEN-ELS-SERVER: the four aws4 hand fixes ride in the image and run on first boot
# (tailnet IP is filled then). A golden without the script is not baked.
t=$(date +%s)
PREP=/usr/local/bin/golden-els-hand-prep.sh
if [ -s /tmp/golden-els-hand-prep.sh ]; then
  install -o root -g root -m 755 /tmp/golden-els-hand-prep.sh "$PREP"
	  UNITD=/etc/systemd/system/golden-els-hand-prep.service
	  # GOLDEN_SSH_HOSTS is the bake's registry list (role:hq). Quoted so a space-separated list stays one value.
	  cat > "$UNITD" <<-EOF
	[Unit]
	Description=fixed-VM golden els hand prep (first boot)
	After=network-online.target
	Wants=network-online.target

	[Service]
	Type=oneshot
	Environment=GOLDEN_SSH_HOSTS=${GOLDEN_SSH_HOSTS:-}
	ExecStart=/usr/local/bin/golden-els-hand-prep.sh
	RemainAfterExit=yes

	[Install]
	WantedBy=multi-user.target
	EOF
  systemctl enable golden-els-hand-prep.service >/dev/null 2>&1 || true
fi
[ -s "$PREP" ] && grep -q 'side serve --http' "$PREP" && grep -q 'accept-dns' "$PREP" && grep -q 'do-allow.json' "$PREP" && grep -q '50-elanous-hq.conf' "$PREP"
need els-hand-prep $t $?

# G4: DR tools at the same path as on the HQ (sanitize keeps exactly this dir and scans it). Missing tools = failed build.
t=$(date +%s); DT=$H/$HQD/seat-state/OP/dr-1213/tools
[ -s /tmp/dr-tools.tar ] && rm -rf $DT && mkdir -p $DT && tar -xf /tmp/dr-tools.tar -C $DT && chmod 755 $DT/*.sh && chown -R $uid:$gid $H/$HQD/seat-state \
  && { ok=1; for f in ${GOLDEN_DR_TOOLS:?GOLDEN_DR_TOOLS = tool list from the bake}; do [ -s $DT/$f ] || { echo "DR-TOOL-MISSING $f"; ok=0; }; done; [ $ok = 1 ]; }; need dr-tools $t $?
t=$(date +%s)
[ -s /tmp/hq-cloud-startup.sh ] && install -o root -g root -m 755 /tmp/hq-cloud-startup.sh /usr/local/bin/hq-cloud-startup.sh
need hq-cloud-startup $t $?
# The HQ image must carry the repo mirror: no bundle (or a mirror without main) is a failed build, not a fallback.
[ -s /tmp/repo.bundle ] && sudo -u $U -H git -C $R rev-parse --verify --quiet main >/dev/null || { echo "BUILD-FAIL repo-mirror-missing"; FAILED="$FAILED repo-mirror-missing"; }
# ⑤a the HQ land checkout ${hq.root}/latest (#46036 host-path token · review loop trainRepo · ARG build-pin) — a detached worktree
# of the HQ mirror at the build sha with the GitHub origin (12-13 cloud HQ: «Land train checkout is missing or has no GitHub origin»).
t=$(date +%s); LT=$H/$HQD/latest
if [ -d $R ]; then rm -rf $LT; sudo -u $U -H git -C $R worktree prune; sudo -u $U -H git -C $R worktree add --quiet --detach $LT $SHA; fi
[ -d $LT ] && [ "$(sudo -u $U -H git -C $LT rev-parse HEAD 2>/dev/null)" = "$SHA" ] && sudo -u $U -H git -C $LT remote get-url origin | grep -q '^https://github.com/'; need land-checkout $t $?
# ⑤ gate mirror (worker role · the gate-remote default path from the bake): a bare mirror of the HQ repo the gate desk pushes PR heads into
# (12-13 w1: «push to a host without a mirror» — the desk could not run pregates on the new worker until it existed).
t=$(date +%s); GM=${GOLDEN_GATE_MIRROR:?GOLDEN_GATE_MIRROR (gate-remote default)}; GM=${GM/#\~/$H}
if [ -d $R ] && [ ! -d $GM ]; then sudo -u $U -H mkdir -p "$(dirname $GM)" && sudo -u $U -H git clone --quiet --bare $R $GM && sudo -u $U -H git -C $GM remote set-url origin https://github.com/joosung80/elanous-agent.git
elif [ -d $R ] && [ -d $GM ]; then sudo -u $U -H git -C $GM fetch --quiet --update-shallow $R '+refs/heads/main:refs/heads/main' || echo "GATE-MIRROR fetch failed"; fi   # next bakes refresh the existing mirror
# the mirror's main must be the HQ mirror's main (a failed refresh is a failed build, not a stale mirror · #46091 review r2)
[ -d $GM ] && [ -n "$(sudo -u $U -H git -C $R rev-parse --verify --quiet main)" ] && [ "$(sudo -u $U -H git -C $GM rev-parse --verify --quiet main)" = "$(sudo -u $U -H git -C $R rev-parse --verify --quiet main)" ]; need gate-mirror $t $?
sudo -u $U -H bash -lc 'export PATH=$HOME/.bun/bin:/usr/local/bin:$HOME/.local/bin:$PATH; echo "ELN $(eln --version 2>&1 | head -1)"; echo "BUN $(bun --version)"; echo "NODE $(env -i PATH=/usr/local/bin:/usr/bin:/bin node --version 2>/dev/null)"'
tail -3 /tmp/g-selfupdate.log 2>/dev/null | sed 's/^/SELFUPDATE /'
[ -z "$FAILED" ] || exit 1
echo "BUILD-OK"
