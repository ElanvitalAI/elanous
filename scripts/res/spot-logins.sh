# Runs on a spot as its user, before HQ gives it any work: names every login it carries, never a value. The last line is «LOGINS none» or «LOGINS found».
# $1 = the repository its work runs in.
# SPOT-REFUSES-A-LOGIN: 12-23 a spot of an old image carried a GitHub login in a place nobody looked at, and a body used it to push.
cd "$HOME" || exit 1
command -v git >/dev/null || exit 1
found=0
say() { found=1; echo "LOGIN $1"; }
for f in .git-credentials .config/git/credentials .config/gh/hosts.yml .netrc .aws/credentials .config/gcloud/credentials.db .config/gcloud/application_default_credentials.json \
  .codex/auth.json .claude/.credentials.json .grok/auth.json .gemini/oauth_creds.json .gemini/antigravity-cli/antigravity-oauth-token .elanous/auth.json .elanous/secrets.json .elanous/remote-parent-credentials/cli-mirror/auth.json; do
  [ ! -e "$f" ] && [ ! -L "$f" ] || say "~/$f"
done
# The settings file of npm is a login when it holds anything but where npm puts its files. 12-24: our x86 image has «prefix=…» there, and every spot of it was refused.
f=.npmrc
if [ -e "$f" ] || [ -L "$f" ]; then
  other=$(grep -cvE '^[[:space:]]*(([#;].*)?|(prefix|cache)[[:space:]]*=[^@:]*)$' "$f" 2>/dev/null) || [ "$other" = 0 ] || other=unread
  [ "$other" = 0 ] || say "~/$f"
fi
# Folders that hold logins only. What HQ leases to a spot, the key of the brain relay, is kept in ~/.cache; the lease folder says only which and until when.
for d in .elanous-secrets .elanous/secrets .elanous/secrets-lease/copies; do
  [ -e "$d" ] || continue
  left=$(find -L "$d" ! -type d) || exit 1; while IFS= read -r f; do [ -z "$f" ] || say "~/$f"; done <<<"$left"
done
[ -z "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ] || say 'a GitHub token in the environment'
# What git would log in with: a helper, a header, or an address with a password in it. Asking gh is no login by itself: its file is on the list above.
for d in "$HOME" "${1:?}" source/*/ mirror/*/ fleet-repo; do
  [ -d "$d" ] || { [ "$d" != "$1" ] && continue; exit 1; }
  settings=$(git -C "$d" config --includes --list 2>/dev/null) || { [ "$d" = "$HOME" ] && [ ! -s .gitconfig ] && continue; say 'git settings that cannot be read'; continue; }
  while IFS= read -r line; do
    key=${line%%=*} value=${line#*=}
    case $key in
      credential.helper|credential.*.helper) [[ -z $value || $value =~ ^\!([^[:space:]]*/)?gh\ auth\ git-credential$ ]] || say "git setting $( [[ $key == credential.helper ]] && echo "$key" || echo 'credential.<address>.helper' )" ;;
      http.extraheader|http.*.extraheader) say 'git setting http.extraheader' ;;
    esac
    # A token may stand there alone, without a name before it.
    [[ ! $line =~ ://[^/@[:space:]]+:[^/@[:space:]]+@ && ! $line =~ [Hh][Tt][Tt][Pp][Ss]?://[^/@[:space:]]+@ ]] || say 'a git address with a login in it'
  done <<<"$settings"
done
(( found )) && echo 'LOGINS found' || echo 'LOGINS none'
