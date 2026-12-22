#!/usr/bin/env bash
# Sourced by the spot actuator: one tagged RG per worker, including failed creates.
az_call() { timeout 360 az "$@" ${AZ_SUB:+--subscription "$AZ_SUB"} --only-show-errors 2>/dev/null; }
az_group() {
  local exists
  exists=$(az_call group exists -n "$AZ_RG") || die 1 'Azure group observation failed'
  [[ $exists == false ]] && { echo null; return; }
  [[ $exists == true ]] || die 1 'Azure group observation unreadable'
  az_call group show -n "$AZ_RG" -o json || die 1 'Azure group observation failed'
}
az_owned() { jq -e --arg h "$host" --arg owner "$OWNER" '.tags.owner == $owner and .tags["elanous-host"] == $h' >/dev/null; }
az_step() {
  AZ_SUB=$(j .azure.subscription); [[ $AZ_SUB != current ]] || AZ_SUB=
  AZ_RG="$(j .azure.groupPrefix)$host"
  local g out pm=() rc
  case $1 in
    price) jq -nc --argjson usd "$(j '.azure.sizes[.type].linux.spot')" '{usd:$usd}' ;;
    score) echo '{"score":null}' ;;
    quota)
      out=$(az_call vm list-usage -l "$region" -o json) || die 1 'Azure quota unavailable'
      local metric=cores; [[ $market != spot ]] || metric=lowPriorityCores
      local units; units=$(az_call vm list-sizes -l "$region" --query "[?name=='$type'].numberOfCores | [0]" -o tsv) || die 1 'Azure size unavailable'
      [[ $units =~ ^[1-9][0-9]*$ ]] || die 1 'Azure CPU count unavailable'
      jq -ce --arg metric "$metric" --arg pool "azure/$region/$metric" --argjson units "$units" 'map(select(.name.value == $metric))[0] | select(.limit != null and .currentValue != null) | {pool:$pool,units:$units,available:([0,.limit-.currentValue]|max)}' <<<"$out" || die 1 'Azure quota unreadable' ;;
    launch)
      g=$(az_group) || die 1 'Azure group observation failed'
      if [[ $g == null ]]; then
        az_call group create -n "$AZ_RG" -l "$region" --tags "owner=$OWNER" "elanous-host=$host" -o none >/dev/null || die 1 'Azure group creation failed'
        g=$(az_group) || die 1 'Azure group observation failed'
      fi
      az_owned <<<"$g" || die 3 'Azure ownership mismatch'
      [[ $market != spot ]] || pm=(--priority Spot --eviction-policy Delete --max-price "$(j .azure.spot.maxPrice)")
      out=$(timeout 360 az vm create -g "$AZ_RG" -n "$host" --image "$family" --size "$type" --admin-username "$user" --authentication-type ssh \
        --ssh-key-values "$KEY.pub" --custom-data "$boot" --os-disk-size-gb "$(j .azure.osDiskGb)" --public-ip-sku Standard --nsg-rule NONE \
        --tags "owner=$OWNER" "elanous-host=$host" "market=$market" ${pm[@]+"${pm[@]}"} ${AZ_SUB:+--subscription "$AZ_SUB"} --only-show-errors -o json 2>&1); rc=$?
      if (( rc != 0 )); then
        # A refusal can leave disks/NICs. Cleanup must succeed before allowing another offer.
        az_step terminate >/dev/null || die 1 'Azure failed-create cleanup pending'
        join_key_drop "$host"
        [[ $out =~ QuotaExceeded|OperationNotAllowed ]] && die 6 'Azure quota refused; owned group removed'
        [[ $out =~ SkuNotAvailable|AllocationFailed|OverconstrainedAllocationRequest ]] && die 4 'Azure stock refused; owned group removed'
        die 1 'Azure create failed; owned group removed'
      fi
      jq -ce '{instanceId:.id,publicIp:.publicIpAddress}' <<<"$out" || die 1 'Azure create receipt unreadable' ;;
    terminate)
      g=$(az_group) || die 1 'Azure group observation failed'
      if [[ $g != null ]]; then
        az_owned <<<"$g" || die 3 'Azure ownership mismatch'
        [[ ${step:-} != terminate ]] || tailnet_drop
        az_call group delete -n "$AZ_RG" --yes >/dev/null || die 1 'Azure group delete failed'
      fi
      [[ $(az_group) == null ]] || die 1 'Azure group remains'
      echo '{"remnants":0}' ;;
    cloud)
      g=$(az_group) || die 1 'Azure group observation failed'
      [[ $g != null ]] || { echo '{"state":"gone"}'; return; }
      az_owned <<<"$g" || die 3 'Azure ownership mismatch'
      out=$(az_call vm get-instance-view -g "$AZ_RG" -n "$host" --query 'instanceView.statuses' -o json) || die 1 'Azure VM observation failed'
      jq -ce '{state:([.[]|select(.code|startswith("PowerState/"))|.code|split("/")[1]][0] // error("missing power state"))}' <<<"$out" ;;
    list)
      out=$(az_call vm list -d --query "[?tags.owner=='$OWNER']" -o json) || die 1 'Azure inventory unavailable'
      jq -ce '{instances:map({host:.tags["elanous-host"],instanceId:.id,state:.powerState,type:.hardwareProfile.vmSize,zone:.location})}' <<<"$out" ;;
  esac
}
