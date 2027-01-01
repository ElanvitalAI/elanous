#!/bin/bash
# cell: DR-GOLDEN-IMAGE G4 · expires 2027-01-15 · owner GUARDIAN — secrets-zero scan of files that ride inside the golden image.
# golden-secret-scan.sh <dir|file>... → prints «SECRET-HIT <path> <kind>» per hit (never the matching text) and exits 4 on any hit;
# prints «SECRET-SCAN clean files=<n>» and exits 0 otherwise. A missing path (exit 2) or a list/read error (exit 3) is never «clean».
set -u
[ $# -gt 0 ] || { echo "usage: golden-secret-scan.sh <path>..." >&2; exit 2; }
n=0; hit=0
pats=(
  'private-key:-----BEGIN ([A-Z]+ )?PRIVATE KEY-----'
  'gcp-sa-key:"private_key"[[:space:]]*:'
  'aws-key:AKIA[0-9A-Z]{16}'
  'github-token:gh[pousr]_[A-Za-z0-9]{30,}'
  'openai-like-key:sk-[A-Za-z0-9_-]{32,}'
  'slack-token:xox[abposr]-[A-Za-z0-9-]{10,}'
  'google-api-key:AIza[0-9A-Za-z_-]{35}'
  'google-auth-key:(^|[^A-Za-z0-9_])AQ\.[0-9A-Za-z_-]{20,}'
  'telegram-bot-token:[0-9]{8,10}:AA[0-9A-Za-z_-]{33}'
  'age-identity:AGE-SECRET-KEY-1[0-9A-Z]{20,}'
)
# A path that cannot be listed or a file that cannot be read is a scan error (exit 3) — never «clean».
err=0; lst=$(mktemp) || exit 3; trap 'rm -f "$lst"' EXIT
for p in "$@"; do
  [ -e "$p" ] || { echo "SECRET-SCAN missing $p"; exit 2; }
  find "$p" -type f -print0 > "$lst" || { echo "SECRET-SCAN-ERROR list $p"; err=1; continue; }
  while IFS= read -r -d '' f; do
    n=$((n+1))
    [ -r "$f" ] || { echo "SECRET-SCAN-ERROR read $f"; err=1; continue; }
    for kp in "${pats[@]}"; do
      grep -q -E -- "${kp#*:}" "$f" 2>/dev/null; g=$?
      case $g in 0) echo "SECRET-HIT $f ${kp%%:*}"; hit=1 ;; 1) ;; *) echo "SECRET-SCAN-ERROR read $f"; err=1; break ;; esac
    done
  done < "$lst"
done
[ $hit = 0 ] || exit 4
[ $err = 0 ] || exit 3
echo "SECRET-SCAN clean files=$n"
