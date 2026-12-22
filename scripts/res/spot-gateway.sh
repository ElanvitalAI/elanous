# Sourced by spot-actuator. Only HQ talks to the relay's private management host.
gateway_admin() {
  local admin; admin=$(j .gateway.admin)
  [[ $admin =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]] || return 2
  timeout 15 ssh -o BatchMode=yes -o ConnectTimeout=6 "$admin" '~/.local/share/elanous/bin/elanous' grant spot "$@"
}

gateway_boot() {
  local relay allowed rules
  relay=$(j .gateway.url); group=$(j .gateway.group); family=$(j .gateway.family)
  [[ $prov == aws && $market == spot && $(j .fixed) != true && $relay =~ ^https://[a-z0-9.-]+$ &&
     $group =~ ^sg-[a-f0-9]+$ && $family =~ ^[a-zA-Z0-9_-]+$ && $user =~ ^[a-z_][a-z0-9_-]*$ ]] || die 2 "invalid gateway configuration"
  [[ -r $HERE/spot-notice-watch.sh ]] || die 2 "watcher missing"
  account=$(timeout 20 aws sts get-caller-identity --query Account --output text) || die 1 "AWS account unavailable"
  [[ $account =~ ^[0-9]{12}$ ]] || die 2 "invalid AWS account"
  # Dedicated customer-managed prefix lists, maintained by ops. No default IPv4/IPv6, SG peers or inbound.
  allowed=$(jq -ce '(if .gateway.isolated then ["gcs","relay"] else ["bun","gcs","github","npm","relay"] end) as $keys | .gateway.prefixes | select((keys == $keys) and all(.[]; test("^pl-[a-f0-9]+$"))) | [.[]] | unique' <<<"$offer") || die 2 "gateway prefix lists missing"
  rules=$(timeout 30 aws ec2 describe-security-groups --region "$region" --group-ids "$group" --output json) || die 1 "gateway security group unreadable"
  jq -e --argjson allowed "$allowed" '.SecurityGroups | length == 1 and (.[0] |
    .IpPermissions == [] and all(.IpPermissionsEgress[]; .IpProtocol == "tcp" and .FromPort == 443 and .ToPort == 443 and
      .IpRanges == [] and .Ipv6Ranges == [] and .UserIdGroupPairs == []) and
    ([.IpPermissionsEgress[].PrefixListIds[].PrefixListId] | unique) == $allowed)' <<<"$rules" >/dev/null || die 2 "unsafe gateway security group"
  gateway_admin status preflight >/dev/null || die 1 "gateway admin unavailable"
  if jq -e '.gateway.userData | type == "string"' <<<"$offer" >/dev/null; then
    jq -r '.gateway.userData' <<<"$offer" > "$boot" || die 1 "turnkey user-data unavailable"
    return
  fi
  {
    printf '#!/bin/bash\nset -eu\nsystemctl mask --now ssh.socket ssh.service sshd.service\n'
    spot_egress
    printf 'install -m 755 /dev/stdin /usr/local/bin/spot-notice <<\x27WATCH\x27\n'
    cat "$HERE/spot-notice-watch.sh"
    printf '\nWATCH\nsystemd-run --uid=%s --gid=spotnotice --unit=spot-notice /usr/local/bin/spot-notice %s aws\n' "$user" "$host"
    printf 'hd=$(getent passwd %s | cut -d: -f6)\n' "$user"
    cat <<'IDENTITY'
umask 077
base=http://169.254.169.254/latest
session=$(curl -fsS -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' "$base/api/token")
for part in document pkcs7; do
  curl -fsS -H "X-aws-ec2-metadata-token: $session" "$base/dynamic/instance-identity/$part" > "/run/spot-$part"
done
jq -n --rawfile document /run/spot-document --rawfile pkcs7 /run/spot-pkcs7 '{document:$document,pkcs7:$pkcs7}' >/run/spot-id
rm -f /run/spot-document /run/spot-pkcs7
IDENTITY
    printf 'sudo -u %s env PATH="$hd/.bun/bin:$PATH" bash "$hd/.local/share/elanous/prewarm.sh" verify "$hd"\n' "$user"
    printf 'systemd-run --service-type=exec -p StandardInput=file:/run/spot-id --uid=%s --unit=spot-cell -p NoNewPrivileges=yes -E SPOT_ID_STDIN=1 -p RuntimeDirectory=elanous -p RuntimeDirectoryMode=0700 "$hd/.local/share/elanous/bin/elanous" grant spot-cell %s %s/v1/spot/nonce\nrm -f /run/spot-id\n' "$user" "$relay" "$relay"
  } > "$boot" || die 1 "gateway bootstrap failed"
}

gateway_expect() {
  [[ $iid =~ ^i-[a-f0-9]+$ ]] || die 1 "missing launch id"
  jq -c --arg iid "$iid" --arg account "$account" '{instanceId:$iid,accountId:$account,region,pool:(if .gateway.isolated then "high-risk" else .id end),roles:.gateway.roles}' <<<"$offer" |
    gateway_admin expect || die 1 "gateway registration failed for $iid"
}

gateway_status() {
  local instance; instance=$(j .instanceId)
  [[ $instance =~ ^i-[a-f0-9]+$ ]] || return 2
  gateway_admin status "$instance"
}
