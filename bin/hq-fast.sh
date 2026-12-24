# HQ-CLI-RESIDENT (0.4.5 P0 · 12-04) — sourced by the installed launcher (scripts/install.sh writes `bin/eln`) BEFORE bun starts.
# POSIX sh (dash on Linux · bash 3.2/zsh-as-sh on macOS). Defines nothing it does not unset; exits only with a gate answer.
#
# S: on HQ ~9 of 32 cores were fresh bun processes (1–2 s CPU each · 100–650 MB): hand tabs' `timeout 120 eln work next
#    --seat HAND-n --json`, remote hands' `ssh <hq> … eln work hq-tool …` / `eln msg list`, timers.
# C: nexus already answers those reads in-process (kit/hq-query-gate · GET /hq/q · one shared read model), but only the remote
#    wrapper asked it — every HQ-local caller, and the remote calls that came in over ssh, still started bun.
# A: before exec'ing bun, a gate-shaped call (`work next` · `msg list` · `work hq-tool`) in the operating universe asks the
#    local nexus on loopback. A 200 with an exit code IS the CLI's answer (stdout ⊕ stderr ⊕ exit). Anything else — nexus down,
#    400 not a gate query, 409 a claim, 503 busy, curl missing, an isolated universe, a remote hand's seat folder — falls
#    through to bun exactly as before. Kill switch: ELANOUS_HQ_GATE_OFF=1 (the wrapper's own switch).
#
# 세 얼굴: 관측 = nexus `GET /hq/q/stats` (answered · walk./door. counters) ⊕ ELANOUS_HQ_WRAPPER_TRACE=1 «eln: HQ gate» line ·
#          판단 근거 = kit/hq-query-gate/hq-query-gate.yaml (queries · budgets) · 수복과 인계 = any miss → the bun CLI.
eln_hq_fast() {
  [ -z "${ELANOUS_HQ_GATE_OFF:-}" ] || return 1
  # Another universe or a remote hand keeps its own path (bin/elanous.mjs: isolation flags · ELANOUS_HQ_ELN forward). The gate
  # also answers only a caller whose state root (sent as `state=`) is its own — a test HOME never reads the operating ledgers.
  [ -z "${ELANOUS_HQ_ELN:-}${ELANOUS_CONFIG_DIR:-}${ELANOUS_TEST_STATE_DIR:-}${ELANOUS_TEST_USER_HOME:-}${ELANOUS_HQ_FORWARDED:-}" ] || return 1
  [ "${ELANOUS_STATE_DIR:-$HOME/.elanous}" = "$HOME/.elanous" ] || return 1
  # A remote hand's seat folder (its `.hq-bin/eln` is the mark — cli-forward adoptRemoteHandMark) goes to bun, which forwards.
  case "$PWD/" in
    */seats/*/*)
      eln_hq_d=${PWD%/seats/*}; eln_hq_s=${PWD#"$eln_hq_d"/seats/}; eln_hq_s=${eln_hq_s%%/*}
      [ -x "$eln_hq_d/seats/$eln_hq_s/.hq-bin/eln" ] && return 1 ;;
  esac
  case "${1:-} ${2:-}" in
    'work next'|'msg list') ;;
    # The door refuses a call without the wrapper's marks — that refusal stays the CLI's to print.
    'work hq-tool') [ -n "${ELANOUS_TRACK:-}" ] && [ -n "${ELANOUS_REMOTE_HOST:-}" ] || return 1 ;;
    *) return 1 ;;
  esac
  command -v curl >/dev/null 2>&1 || return 1
  # A door that refused this machine is not asked again for ten minutes: on 12-24 all 60 of 60 asks were refused (403), so the short way only added a question.
  eln_hq_k="$HOME/.elanous/hq"
  [ -z "$(find "$eln_hq_k/gate-refused" -mmin -10 2>/dev/null)" ] || return 1
  # The door wants to know who asks, and a bare loopback call cannot say (NEXUS-TAILNET-LOOPBACK-GATE, 12-12). This machine's own tailnet name goes through Tailscale
  # Serve, which says it, as for every remote hand: the same grant, no key of our own. No call waits for the name: it is read behind this one, once a day, at most
  # every ten minutes when it could not be read, and that reading is ended after five seconds. Until there is one, the CLI answers as before.
  eln_hq_u=${ELANOUS_HQ_GATE_URL:-}
  if [ -z "$eln_hq_u" ]; then
    if [ -z "$(find "$eln_hq_k/gate-name" -mmin -1440 2>/dev/null)" ] && [ -z "$(find "$eln_hq_k/gate-name-read" -mmin -10 2>/dev/null)" ]; then
      mkdir -p "$eln_hq_k" 2>/dev/null; : 2>/dev/null > "$eln_hq_k/gate-name-read"
      eln_hq_b=$(command -v tailscale 2>/dev/null) || eln_hq_b=/Applications/Tailscale.app/Contents/MacOS/Tailscale
      [ -x "$eln_hq_b" ] && [ -e "$eln_hq_k/gate-name-read" ] && ( eln_hq_n="$eln_hq_k/gate-name.$$"
        "$eln_hq_b" status --json --peers=false > "$eln_hq_n" & eln_hq_e=$!
        ( sleep 5; kill -9 "$eln_hq_e" ) & eln_hq_k9=$! # not left behind when tailscale hangs
        wait "$eln_hq_e"; kill "$eln_hq_k9"
        eln_hq_e=$(sed -n 's/^ *"DNSName": "\([a-zA-Z0-9.-]*\)\.",*$/\1/p' "$eln_hq_n" | head -n 1)
        if [ -n "$eln_hq_e" ]; then printf '%s\n' "$eln_hq_e" > "$eln_hq_n"; mv -f "$eln_hq_n" "$eln_hq_k/gate-name"; else rm -f "$eln_hq_n"; fi
      ) </dev/null >/dev/null 2>&1 &
    fi
    eln_hq_b=$(cat "$eln_hq_k/gate-name" 2>/dev/null)
    [ -n "$eln_hq_b" ] || return 1
    eln_hq_u="https://$eln_hq_b:31415"
  fi
  eln_hq_q="${1:-} ${2:-}"
  eln_hq_t=$(mktemp -d 2>/dev/null) || return 1
  eln_hq_n=$#
  for eln_hq_a do set -- "$@" --data-urlencode "a=$eln_hq_a"; done
  shift "$eln_hq_n"
  # `work next` only: one deadline for the gate and the real CLI after it. The gate gets what is left before the four seconds the CLI needs.
  # `msg list` and `work hq-tool` keep the gate's own time: starting the CLI early for them would load a busy HQ more.
  if [ "$eln_hq_q" = 'work next' ]; then
    eln_hq_now=$(date +%s) || return 1
    eln_hq_deadline=$(((eln_hq_now + 5) * 1000))
    case ${ELANOUS_HQ_DEADLINE_MS:-} in
      ''|*[!0-9]*) ;;
      *) [ "$ELANOUS_HQ_DEADLINE_MS" -gt $((eln_hq_now * 1000)) ] && [ "$ELANOUS_HQ_DEADLINE_MS" -lt "$eln_hq_deadline" ] && eln_hq_deadline=$ELANOUS_HQ_DEADLINE_MS ;;
    esac
    ELANOUS_HQ_DEADLINE_MS=$eln_hq_deadline; export ELANOUS_HQ_DEADLINE_MS
    eln_hq_max=$((eln_hq_deadline / 1000 - eln_hq_now - 4)); [ "$eln_hq_max" -gt 0 ] || eln_hq_max=1
    set -- "$@" --max-time "$eln_hq_max" -H "x-eln-deadline-ms: $eln_hq_deadline"
  fi
  # Port = DEFAULT_NEXUS_HTTP_PORT (src/nexus/default-port.ts · a test pins the two together). --max-time = the gate's
  # queryTimeoutMs (hq-query-gate.yaml, 5 s) ⊕ 2 s; the gate answers 503 at its own budget first.
  eln_hq_st=$(curl -sS -G --connect-timeout 1 --max-time 7 -o "$eln_hq_t/b" -D "$eln_hq_t/h" -w '%{http_code}' \
    --data-urlencode "seat=${ELANOUS_TRACK:-}" --data-urlencode "host=${ELANOUS_REMOTE_HOST:-}" \
    --data-urlencode "state=${ELANOUS_STATE_DIR:-$HOME/.elanous}" "$@" \
    "$eln_hq_u/hq/q" 2>/dev/null)
  # Nobody there: the name may have changed. It is read again, and used until then.
  [ "$eln_hq_st" != 000 ] || [ -n "${ELANOUS_HQ_GATE_URL:-}" ] || touch -t 200001010000 "$eln_hq_k/gate-name" 2>/dev/null
  [ "$eln_hq_st" != 403 ] || { mkdir -p "$eln_hq_k" 2>/dev/null; : > "$eln_hq_k/gate-refused"; } 2>/dev/null
  eln_hq_rc=$(tr -d '\r' < "$eln_hq_t/h" 2>/dev/null | grep -i '^x-eln-exit:' | tail -n 1 | sed 's/^[^:]*: *//')
  if [ "$eln_hq_st" != 200 ] || ! printf '%s' "$eln_hq_rc" | grep -qE '^[0-9]+$'; then rm -rf "$eln_hq_t"; return 1; fi
  eln_hq_e=$(tr -d '\r' < "$eln_hq_t/h" | grep -i '^x-eln-stderr-b64:' | tail -n 1 | sed 's/^[^:]*: *//')
  cat "$eln_hq_t/b"
  [ -n "$eln_hq_e" ] && { printf '%s' "$eln_hq_e" | base64 -d 2>/dev/null || printf '%s' "$eln_hq_e" | base64 -D 2>/dev/null; } >&2
  [ -n "${ELANOUS_HQ_WRAPPER_TRACE:-}" ] && printf 'eln: HQ gate (age %s ms · %s)\n' \
    "$(tr -d '\r' < "$eln_hq_t/h" | grep -i '^x-eln-age-ms:' | sed 's/^[^:]*: *//')" \
    "$(tr -d '\r' < "$eln_hq_t/h" | grep -i '^x-eln-source:' | sed 's/^[^:]*: *//')" >&2
  rm -rf "$eln_hq_t"
  return 0
}
if eln_hq_fast "$@"; then exit "$eln_hq_rc"; fi
unset -f eln_hq_fast 2>/dev/null
unset eln_hq_d eln_hq_s eln_hq_t eln_hq_n eln_hq_a eln_hq_st eln_hq_rc eln_hq_e eln_hq_q eln_hq_now eln_hq_deadline eln_hq_max eln_hq_k eln_hq_u eln_hq_b
