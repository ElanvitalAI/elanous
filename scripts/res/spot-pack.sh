#!/bin/bash
# One pack for a new worker (SPOT-CATCHUP-FROM-BUNDLE): the installed version, its web build and the modules of the source checkout, made once
# on a server and taken out of the private bucket at boot. 12-23: every spot built all of it by itself, 4 min 45 s each.
#   spot-pack.sh offer <bucket> <region> <commit> <signed for s>  → [{"box":"aarch64-2.39","url","sha256"}] · one per kind of machine
#   spot-pack.sh boot  <user data file> <commit> <source checkout> → the boot lines for that offer (stdin) · fetch before the firewall closes the bucket
#   spot-pack.sh make  <host> <bucket> <region> <commit> <source checkout> <signed for s> <keep days> → {"pack","bytes"}
#   spot-pack.sh ensure <bucket> <region> <commit> <source checkout> <signed for s> <keep days> <host…> → one pack for every kind among the hosts
# A host written «reserved:<name>» gets no other work. It makes a pack only when no page is built or tested on it, one at a time (12-29: the last
# arm server was reserved, and for 19 hours no arm pack was made and nobody saw it).
# The box of a pack is the CPU kind and the libc version: compiled modules run on that kind only. HQ makes no pack and carries none.
# A pack holds no login and no key: files named like one, and text that looks like one outside the committed source, refuse it.
# The URLs are secrets: never print them elsewhere.
set -u -o pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
die() { echo "spot pack: $*" >&2; exit 1; }
s3() { timeout 60 aws s3 "$@" --region "$region" --only-show-errors; }
kinds() { list | sed -nE 's#^([0-9][^[:space:]]*)[[:space:]]+spot-source/pack-([a-z0-9_]+-[0-9.]+)-([0-9a-f]{40})-.*#kind \2 \1 \3#p' | sort -k3,3 | awk '{r[$2]=$0} END {for (k in r) print r[k]}'; }   # the newest pack of each kind of machine
list() { timeout 45 aws s3api list-objects-v2 --bucket "$bucket" --prefix spot-source/pack- --region "$region" --query 'Contents[].[LastModified,Key]' --output text 2>/dev/null; }
rsh() { local t=$1; shift; timeout "$t" ssh -o BatchMode=yes -o ConnectTimeout=10 "$@"; }
want_ok() { [[ $bucket =~ ^[a-z0-9.-]+$ && $region =~ ^[a-z0-9-]+$ && $want =~ ^[0-9a-f]{40}$ ]] || die "bad arguments"; }
mode=${1:?mode}; shift

case $mode in
offer)
  bucket=$1 region=$2 want=$3 signS=$4; want_ok
  rows=$(list) || die "the bucket could not be read"
  seen=' '
  sort -r <<<"$rows" | while read -r _ k; do
    [[ $k =~ ^spot-source/pack-([a-z0-9_]+-[0-9.]+)-$want-([a-f0-9]{64})[.]tar[.]zst$ && $seen != *" ${BASH_REMATCH[1]} "* ]] || continue
    box=${BASH_REMATCH[1]} sum=${BASH_REMATCH[2]}; seen+="$box "
    url=$(timeout 30 aws s3 presign "s3://$bucket/$k" --expires-in "$signS" --region "$region" 2>/dev/null) || exit 1
    jq -nc --arg b "$box" --arg u "$url" --arg s "$sum" '{box:$b,url:$u,sha256:$s}'
  done | jq -sc . ;;

boot)
  # Two pieces of the boot script. Whatever goes wrong here is written down and the worker is prepared the old way.
  want=$2 src=$3; offer=$(cat)
  [[ $want =~ ^[0-9a-f]{40}$ && $src =~ ^[A-Za-z0-9._/-]+$ && $src != *..* ]] || die "bad arguments"
  if [[ $1 == fetch ]]; then
    printf 'PACK=/var/lib/elanous-pack; PST="$HD/.elanous/spot/pack"; PU= PS=; box="$(uname -m)-$(getconf GNU_LIBC_VERSION | cut -d" " -f2)"\ninstall -d -m 755 -o "$U" -g "$U" "$PACK"; echo running > "$PST"; chown "$U:$U" "$PST"\ncase "$box" in\n'
    jq -r '.[] | [.box, .url, .sha256] | @tsv' <<<"$offer" | while IFS=$'\t' read -r b u sum; do printf '  %q) PU=%q; PS=%q ;;\n' "$b" "$u" "$sum"; done
    cat <<'BOOT'
esac
(
why=
if [ -z "$PU" ]; then why="there is no pack for $box yet"
elif ! command -v zstd >/dev/null; then why="zstd is not on this machine"
elif ! curl -fsS --retry 2 --retry-all-errors --connect-timeout 10 --max-time 120 "$PU" -o "$PACK/pack" 2>/dev/null; then why="the bucket did not give it whole"
elif ! echo "$PS  $PACK/pack" | sha256sum -c --status; then why="its hash is wrong"; fi
[ -z "$why" ] || { rm -f "$PACK/pack"; echo "failed $why" > "$PST"; }
) & PACK_JOB=$!
BOOT
  else
    printf 'cat > "$PACK/take" <<'"'TAKE'"'\n'; cat "$HERE/spot-pack-take.sh"; printf 'TAKE\n'
    printf 'if [ -s "$PACK/pack" ]; then chown "$U:$U" "$PACK"/*; systemd-run --quiet --unit elanous-spot-pack --uid="$U" --setenv=HOME="$HD" bash "$PACK/take" "$PACK/pack" %s %s || echo "failed it could not be started" > "$PST"; fi\n' "$want" "$src"
  fi ;;

make)
  host=$1 bucket=$2 region=$3 want=$4 src=$5 signS=$6 keepD=$7; want_ok
  spare=; [[ $host != reserved:* ]] || { spare=reserved; host=${host#reserved:}; }
  [[ $src =~ ^[A-Za-z0-9._/-]+$ && $src != *..* && $signS$keepD =~ ^[0-9]+$ ]] || die "bad arguments"
  box=$(rsh 20 "$host" 'echo "$(uname -m)-$(getconf GNU_LIBC_VERSION | cut -d" " -f2)"') && [[ $box =~ ^[a-z0-9_]+-[0-9.]+$ ]] || die "$host does not say what machine it is"
  rows=$(list) || die "the bucket could not be read"
  grep -q "spot-source/pack-$box-$want-" <<<"$rows" && { jq -nc --arg b "$box" '{pack:"already",box:$b}'; exit; }
  # One maker for each pack. A lock older than the whole run belongs to a process that is gone.
  lock=${TMPDIR:-/tmp}/elanous-spot-pack.$box-$want.lock; find "$lock" -maxdepth 0 -mmin +20 -exec rmdir {} \; 2>/dev/null
  mkdir "$lock" 2>/dev/null || { jq -nc --arg b "$box" '{pack:"being made",box:$b}'; exit; }
  trap 'rmdir "$lock" 2>/dev/null' EXIT
  # The kinds of secret are the golden image's own list.
  pats=$(sed -n "s/^  '[a-z-]*:\(.*\)'\$/\1/p" "$HERE/../dr/golden-secret-scan.sh"); [[ $(wc -l <<<"$pats") -ge 5 ]] || die "the list of secret kinds could not be read"
  out=$(rsh 600 "$host" "bash -s -- $want $src $spare" < <(printf 'read -r -d "" pats <<'"'PATS'"'\n%s\nPATS\n' "$pats"; cat "$HERE/spot-pack-make.sh")) \
    || die "$host: $(sed -n 's/^why //p' <<<"$out" | tail -1 | grep . || echo "no answer in time")"
  read -r _ sum bytes < <(grep '^made ' <<<"$out"); [[ $sum =~ ^[a-f0-9]{64}$ && $bytes =~ ^[0-9]+$ ]] || die "$host gave no pack"
  key=spot-source/pack-$box-$want-$sum.tar.zst
  # The server gets one address that takes this one object, and no login. It travels on stdin.
  url=$(aws configure export-credentials --format process 2>/dev/null | KEY=$key BUCKET=$bucket REGION=$region SIGN=$signS bun -e '
    const c = JSON.parse(await Bun.stdin.text()), e = process.env;
    console.log(new Bun.S3Client({ accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken, region: e.REGION, bucket: e.BUCKET })
      .presign(e.KEY, { method: "PUT", expiresIn: Number(e.SIGN) }));' 2>/dev/null) && [[ $url == https://* ]] || die "no upload address"
  rsh 600 "$host" 'read -r u; f=$HOME/.elanous/spot-pack.tar.zst; printf "url = \"%s\"\n" "$u" | curl -fsS --max-time 540 -T "$f" -K - >/dev/null; rc=$?; rm -f "$f"; exit $rc' <<<"$url" >&2 || die "$host could not upload it"
  have=$(timeout 30 aws s3api head-object --bucket "$bucket" --key "$key" --region "$region" --query ContentLength --output text 2>/dev/null)
  [[ $have == "$bytes" ]] || { s3 rm "s3://$bucket/$key" >&2; die "the bucket holds ${have:-nothing} of $bytes bytes"; }
  cut=$(( $(date +%s) - keepD * 86400 )); cut=$(date -u -r "$cut" +%Y-%m-%dT%H:%M:%S 2>/dev/null || date -u -d "@$cut" +%Y-%m-%dT%H:%M:%S)
  while read -r at old; do [[ $old != spot-source/pack-* || $at > $cut ]] || s3 rm "s3://$bucket/$old" >&2; done <<<"$rows"
  jq -nc --arg b "$box" --argjson n "$bytes" '{pack:"made",box:$b,bytes:$n}' ;;

ensure)
  args=("${@:1:6}") bucket=$1 region=$2 want=$3; shift 6; done=' ' kinds= missing= spare= late=; kinds
  for host in "$@"; do
    box=$(rsh 20 "${host#reserved:}" 'echo "$(uname -m)-$(getconf GNU_LIBC_VERSION | cut -d" " -f2)"' 2>/dev/null) || { [[ $host == reserved:* ]] && late+=" ${host#reserved:}" || missing=1; echo "$host does not answer"; continue; }
    [[ $done != *" $box "* ]] || continue
    said=$(bash "$0" make "$host" "${args[@]}" 2>&1) && [[ $said != *"being made"* ]] && done+="$box "
    if [[ $host == reserved:* ]]; then spare+=" $box"; else kinds+=" $box"; fi
    printf '%s %s\n' "$host" "$(tail -n 1 <<<"$said" | cut -c1-300)"
  done
  for box in $kinds; do [[ $done == *" $box "* ]] || missing=1; done
  for box in $spare; do [[ $done == *" $box "* ]] || late+=" $box"; done
  # A reserved server that is busy holds nobody up: the other kinds have theirs, and it is asked again.
  kinds; [[ -z $late ]] || echo "later$late"
  [[ -n $missing || $done == ' ' ]] || echo "all $want" ;;
*) die "unknown mode: $mode" ;;
esac
