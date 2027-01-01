#!/bin/bash
# The PostgreSQL image for database tests on a new worker (TESTS-BRING-THEIR-POSTGRES). It goes through the private bucket like the source does
# (SPOT-SOURCE-FROM-BUCKET): HQ puts it there once per digest, and a worker takes it at boot, before its firewall closes the bucket.
#   spot-test-database.sh put  <bucket> <region>                → downloads the images named in graphs/policies/test-database.yaml and uploads what is missing
#   spot-test-database.sh boot <bucket> <region> <signed for s> → the boot lines; none when the bucket has no such image
# Whatever goes wrong at boot is written down and the worker starts all the same: its database tests then say «not measured here».
# The URLs are secrets: never print them elsewhere.
set -u -o pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
die() { echo "test database image: $*" >&2; exit 1; }
mode=${1:?mode}; bucket=${2:?bucket}; region=${3:?region}
[[ $bucket =~ ^[a-z0-9.-]+$ && $region =~ ^[a-z0-9-]+$ ]] || die "bad arguments"
# «x64 docker.io/library/postgres@sha256:…», one line per CPU kind
images=$(sed -nE 's#^  (x64|arm64): ([a-z0-9./-]+@sha256:[0-9a-f]{64})$#\1 \2#p' "$HERE/../../graphs/policies/test-database.yaml")
[[ -n $images ]] || die "test-database.yaml names no image"
rows=$(timeout 45 aws s3api list-objects-v2 --bucket "$bucket" --prefix spot-source/test-database- --region "$region" --query 'Contents[].[Key]' --output text 2>/dev/null) || die "the bucket could not be read"
# The object name holds the digest of the image and ends in the hash of the file.
object() { grep -E "^spot-source/test-database-$1-[0-9a-f]{64}[.]tar$" <<<"$rows" | head -1; }

case $mode in
put)
  work=$(mktemp -d) || die "no temp folder"; trap 'rm -rf "$work"' EXIT
  while read -r arch image; do
    digest=${image##*:}
    [[ -z $(object "$digest") ]] || { echo "$arch is there"; continue; }
    timeout 300 crane pull --format=oci "$image" "$work/$arch" || die "$arch could not be downloaded"
    tar -C "$work/$arch" -cf "$work/$arch.tar" . || die "$arch could not be packed"
    sum=$(shasum -a 256 "$work/$arch.tar" | cut -d' ' -f1)
    timeout 300 aws s3 cp "$work/$arch.tar" "s3://$bucket/spot-source/test-database-$digest-$sum.tar" --region "$region" --only-show-errors --sse AES256 >&2 || die "$arch could not be uploaded"
    echo "$arch uploaded"
  done <<<"$images" ;;

boot)
  signS=${4:?seconds}; [[ $signS =~ ^[0-9]+$ ]] || die "bad arguments"
  cases=''
  while read -r arch image; do
    digest=${image##*:}; key=$(object "$digest"); [[ -n $key ]] || continue
    url=$(timeout 30 aws s3 presign "s3://$bucket/$key" --expires-in "$signS" --region "$region" 2>/dev/null) || die "presign failed"
    sum=${key##*-}; box=x86_64; [[ $arch != arm64 ]] || box=aarch64
    cases+=$(printf '  %s) TU=%q; TS=%s; TD=sha256:%s ;;' "$box" "$url" "${sum%.tar}" "$digest")$'\n'
  done <<<"$images"
  [[ -n $cases ]] || exit 0
  # The markers let the actuator leave the whole piece out when the boot script gets too long.
  printf '# BEGIN test-database\nTDB=/var/lib/elanous-test-database; TST="$HD/.elanous/spot/test-database"; TU= TS= TD=; install -d -m 700 "$TDB"\ncase "$(uname -m)" in\n%sesac\n' "$cases"
  cat <<'BOOT'
(
why=
if [ -z "$TU" ]; then why="there is no image for $(uname -m)"
elif ! curl -fsS --retry 1 --retry-all-errors --connect-timeout 10 --max-time 40 "$TU" -o "$TDB/image.tar" 2>/dev/null; then why="the bucket did not give it whole"
elif ! echo "$TS  $TDB/image.tar" | sha256sum -c --status; then why="its hash is wrong"
elif ! timeout 45 docker load -i "$TDB/image.tar" >/dev/null 2>&1; then why="docker did not take it"
elif [ "$(docker image inspect --format '{{.Id}}' "$TD" 2>/dev/null)" != "$TD" ]; then why="docker names another digest"; fi
rm -rf "$TDB"; if [ -n "$why" ]; then echo "failed $why"; else echo "ready $TD"; fi > "$TST"; chown "$U:$U" "$TST"
) & TDB_JOB=$!
# END test-database
BOOT
  ;;
*) die "unknown mode" ;;
esac
