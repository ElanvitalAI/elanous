// REMOTE-HAND-TABS (대표 11-29 16:3x «mshq 부하가 커질 수 있으니 원격 탭으로도 띄워 달라 · HND 공간에 원격 탭을 같이») — a hand
// that runs on another els host (msb1 · minim5) while its mail, board and work ledger stay on HQ.
//
// S: hands are one pool on HQ (the HND space · seat-open door); every new hand was a local tab, so the HQ load grew with the pool.
// C: a remote eln TUI reads its own host's stores — `eln msg list` / `eln work next` there see an empty inbox and another board,
//    and the wake (eln-mail-watch) never reaches it. The 11-25 TC-H-REMOTE-1 tab worked through a hand-made `.hq-bin` wrapper.
// A: the hand door makes that wrapper itself for every remote hand (seats/<SEAT>/.hq-bin/eln · msg|work|release|checklist →
//    `ssh <hq> eln …` under the seat's name), opens the tab with `els new --host` on PATH=.hq-bin, and binds the registry row
//    to that host (host · els target · wake els) — msg-wake types into a remote eln tab (its mail lives on HQ).
//
// 세 얼굴: 관측 = registry row host ⊕ `els ls` remote panes ⊕ the first-turn readback (work-next row of the seat on HQ) ·
//          판단 근거 = burst-actuators.yaml lanes.hands placement · 수복과 인계 = a hand without a first turn is closed and
//          quarantined by the same pool rule (closer = `els pane close <host:address>`).
import { HQ_FEDERATION_WORDS } from './cli-forward.js';
import { spawnSync } from 'node:child_process';
import { remoteEnsureCommand } from '../hand-workspace/index.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';
import { hostPath, hostPathShell } from '../../worker/host-layout.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../nexus/default-port.js';

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const HQ_DIR_NAME = DEFAULT_SEAT_STATE_SEGMENTS[0]!;

export type RemoteHandPlatform = 'darwin' | 'linux';

const GATE_DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** HQ-QUERY-GATE (대표 12-02 «조회 관문을 둬서 캐시가 쓰이도록 · 원격손들») — the wrapper's read path: `work next` · `msg list`
 *  ⊕ (HQ-CLI-RESIDENT) the ledger door `work hq-tool` (seat ⊕ this host = the marks the ssh line sets) go to the HQ nexus (`GET https://<hq>.<tailnet domain>:31415/hq/q` · kit/hq-query-gate) — no ssh, no new process on HQ.
 *  Only a 200 with an exit code is an answer; anything else (nexus down · 400 not a gate query · 409 a claim · 503 busy ·
 *  curl missing · ELANOUS_HQ_GATE_OFF=1) falls through to the ssh path unchanged. ELANOUS_HQ_GATE_URL overrides the base. */
function hqGateLines(domain: string): string[] {
  return [
    `GATE_DOMAIN=${domain}`,
    'gate_try() {',
    '  local hq=$1; shift',
    '  case "${1:-} ${2:-}" in "work next"|"msg list"|"work hq-tool") ;; *) return 1 ;; esac',
    '  [ -z "${ELANOUS_HQ_GATE_OFF:-}" ] || return 1',
    '  command -v curl >/dev/null 2>&1 || return 1',
    `  local base="\${ELANOUS_HQ_GATE_URL:-https://$hq.$GATE_DOMAIN:${DEFAULT_NEXUS_HTTP_PORT}}" d st e a`,
    '  d=$(mktemp -d 2>/dev/null) || return 1',
    '  local args=(--data-urlencode "seat=$SEAT" --data-urlencode "host=$(hostname -s 2>/dev/null || hostname)")',
    '  for a in "$@"; do args+=(--data-urlencode "a=$a"); done',
    '  st=$(curl -sS -G --connect-timeout 3 --max-time "${ELANOUS_HQ_GATE_MAX_TIME:-6}" -o "$d/b" -D "$d/h" -w \'%{http_code}\' "${args[@]}" "$base/hq/q" 2>/dev/null)',
    '  gate_rc=$(tr -d \'\\r\' < "$d/h" 2>/dev/null | grep -i \'^x-eln-exit:\' | tail -1 | sed \'s/^[^:]*: *//\')',
    '  if [ "$st" != 200 ] || ! printf \'%s\' "$gate_rc" | grep -qE \'^[0-9]+$\'; then rm -rf "$d"; return 1; fi',
    '  e=$(tr -d \'\\r\' < "$d/h" | grep -i \'^x-eln-stderr-b64:\' | tail -1 | sed \'s/^[^:]*: *//\')',
    '  [ -n "${ELANOUS_HQ_WRAPPER_TRACE:-}" ] && note "→ HQ gate $base (age $(tr -d \'\\r\' < "$d/h" | grep -i \'^x-eln-age-ms:\' | sed \'s/^[^:]*: *//\') ms)"',
    '  cat "$d/b"',
    '  [ -n "$e" ] && { printf \'%s\' "$e" | base64 -d 2>/dev/null || printf \'%s\' "$e" | base64 -D 2>/dev/null; } >&2',
    '  rm -rf "$d"',
    '  return 0',
    '}',
  ];
}

/** The wrapper a remote hand's tab puts first on PATH. Pure. The seat is fixed when the hand is made (Terra #40851 ①: the
 *  folder name of $PWD changed with every `cd` — a call from a worktree went to HQ under the worktree's name).
 *  CLOUD-VM-HAND-READY: one POSIX bash script for macOS and Linux (no /bin/zsh dependency · bash 3.2 safe).
 *
 *  HQ-FOLLOWS-LEASE (대표 12-02 «손 핸드오버» · cloud HQ mshq → gcp1): HQ is the current lease holder (`eln hq lease status`
 *  at the arbiter), not the host that made the hand — a planned or emergency HQ move needs no wrapper rewrite.
 *  S: every wrapper had `ssh <hq>` fixed at open; after a promote the hands would keep writing the old HQ's stores (lost after
 *     the mirror cut) or fail. C: the arbiter already names the holder, and a transfer has a window with no holder and a
 *     write freeze. A: resolve the holder per call · no holder / HQ freeze (exit 75 on HQ: `~/.elanous/hq/WRITE-FREEZE`) /
 *     ssh never connected → wait 10 s and re-resolve within a budget (40 s inside the in-process door's 60 s · 100 s from a
 *     shell) · then exit 255 with «connect to host … nothing ran» (the door reads it as unreachable, never a lost write) ·
 *     arbiter unreachable → the last holder seen (~/.elanous-hq-holder) → `hqSsh` (the HQ that made the hand).
 *  세 얼굴: 관측 = stderr wait lines ⊕ ELANOUS_HQ_WRAPPER_TRACE=1 «→ HQ <host>» · 판단 근거 = the arbiter's lease record ·
 *          수복과 인계 = wait ⊕ re-resolve; budget over → refusal «run the same command again», nothing written here. */
export function remoteHandWrapper(
  hqSsh: string,
  seat: string,
  hqSeatsRoot: string,
  opts: { readonly platform?: RemoteHandPlatform; readonly gateDomain?: string } = {},
): string {
  if (!HOST.test(hqSsh)) throw new Error(`remote hand: invalid hq ssh name ${hqSsh}`);
  if (!SEAT.test(seat)) throw new Error(`remote hand: invalid seat ${seat}`);
  if (/[\s'"$`\\]/.test(hqSeatsRoot)) throw new Error(`remote hand: unsafe seats root ${hqSeatsRoot}`);
  if (opts.gateDomain !== undefined && !GATE_DOMAIN.test(opts.gateDomain)) throw new Error(`remote hand: invalid gate domain ${opts.gateDomain}`);
  return [
    '#!/usr/bin/env bash',
    '# REMOTE-HAND-TABS · HQ-FOLLOWS-LEASE — written by the hand door (src/kit/remote-hand). Federation stores live on HQ:',
    '# Federation commands use this seat at HQ; everything else runs on this host.',
    '# HQ = the current lease holder (arbiter) · no holder / HQ write freeze / ssh down → wait and re-resolve, then exit 255.',
    `SEAT=${seat}`,
    'REAL="$HOME/.local/share/elanous/bin/eln"',
    'case "${1:-}" in',
    `  ${[...HQ_FEDERATION_WORDS].join('|')}) ;;`,
    '  *) exec "$REAL" "$@" ;;',
    'esac',
    "note() { printf 'eln(remote hand %s): %s\\n' \"$SEAT\" \"$*\" >&2; }",
    'command_word=$1',
    'transport=none',
    'audit_forward() {',
    '  local rc=$1 dir="${ELANOUS_STATE_DIR:-${ELANOUS_CONFIG_DIR:-$HOME/.elanous}}/hq-binding"',
    '  (umask 077; mkdir -p "$dir" && printf \'{"at":"%s","seat":"%s","command":"%s","transport":"%s","exit":%s}\\n\' "$(date -u +%FT%TZ)" "$SEAT" "$command_word" "$transport" "$rc" >> "$dir/forward.jsonl") 2>/dev/null || note "HQ forwarding audit could not be written"',
    '}',
    "trap 'audit_forward $?' EXIT",
    'body_file=',
    'if [ "$1" = msg ] && [ "${2:-}" = post ]; then',
    '  args=()',
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    '      --) args+=("$@"); break ;;',
    '      --body-file) if [ "$#" -lt 2 ]; then args+=("$1"); break; fi; body_file=$2; args+=(--body-file -); shift 2 ;;',
    '      --body-file=*) body_file=${1#*=}; args+=(--body-file -); shift ;;',
    '      *) args+=("$1"); shift ;;',
    '    esac',
    '  done',
    '  set -- "${args[@]}"',
    'fi',
    `CACHE=${hostPathShell(hostPath('hq', { id: 'holder' }))}`, // HOST-LAYOUT-YAML: elan-workdir.yaml host_layout decides
    'mkdir -p "$(dirname "$CACHE")" 2>/dev/null || true', // a layout dir (after HOST-LAYOUT-MIGRATE) may not exist yet
    "printf -v q '%q ' \"$@\"",
    'if [ "${ELANOUS_HQ_FORWARDED:-}" = 1 ]; then budget=${ELANOUS_HQ_WAIT_SECONDS:-40}; else budget=${ELANOUS_HQ_WAIT_SECONDS:-100}; fi',
    'deadline=$(( $(date +%s) + budget ))',
    // HQ-HOLDER-TTL-CACHE (12-10 msb1·minih load): every federation verb ran a full `eln hq lease status` cold start
    // (minih 30~50/min · 1~10 s at 50~200% CPU each). A holder seen < TTL s ago is reused; any failed hop (255/75) or
    // «no holder» re-asks the arbiter (skip_cache), so an HQ move is still followed within one retry. TTL 0 = always ask.
    'TTL=${ELANOUS_HQ_HOLDER_TTL:-60}',
    'case "$TTL" in \'\'|*[!0-9]*) TTL=60 ;; esac',
    'skip_cache=',
    'fresh_cache() {',
    '  [ "$TTL" -gt 0 ] && [ -z "$skip_cache" ] && [ -s "$CACHE" ] || return 1',
    '  local m',
    '  case "$(uname -s)" in Darwin|*BSD) m=$(stat -f %m "$CACHE" 2>/dev/null) ;; *) m=$(stat -c %Y "$CACHE" 2>/dev/null) ;; esac',
    '  case "$m" in \'\'|*[!0-9]*) return 1 ;; esac',
    '  [ $(( $(date +%s) - m )) -lt "$TTL" ]',
    '}',
    'resolve_hq() {',
    '  if [ -n "${ELANOUS_HQ_HOLDER:-}" ]; then printf \'%s\' "$ELANOUS_HQ_HOLDER"; return; fi',
    '  if fresh_cache; then head -1 "$CACHE"; return; fi',
    '  local j h',
    '  j=$("$REAL" hq lease status --json 2>/dev/null | tr -d \'\\n\')',
    '  if printf \'%s\' "$j" | grep -q \'"ok": *true\'; then',
    '    h=$(printf \'%s\' "$j" | sed -n \'s/.*"holder": *"\\([A-Za-z0-9._-]*\\)".*/\\1/p\')',
    '    if [ -n "$h" ] && printf \'%s\' "$j" | grep -q \'"expired": *false\'; then',
    '      printf \'%s\\n\' "$h" > "$CACHE.tmp.$$" 2>/dev/null && mv -f "$CACHE.tmp.$$" "$CACHE" 2>/dev/null',
    '      printf \'%s\' "$h"',
    '    fi',
    '    return',
    '  fi',
    `  if [ -s "$CACHE" ]; then head -1 "$CACHE"; else printf '%s' ${hqSsh}; fi`,
    '}',
    ...(opts.gateDomain ? hqGateLines(opts.gateDomain) : []),
    'while :; do',
    '  hq=$(resolve_hq)',
    '  if [ -n "$hq" ]; then',
    '    [ -n "${ELANOUS_HQ_WRAPPER_TRACE:-}" ] && note "→ HQ $hq"',
    ...(opts.gateDomain ? ['    if gate_try "$hq" "$@"; then transport=gate; exit "$gate_rc"; fi'] : []),
    `    run_ssh() { ssh -o BatchMode=yes -o ConnectTimeout=8 "$hq" "if [ -e \\"\\$HOME/.elanous/hq/WRITE-FREEZE\\" ]; then echo 'HQ write freeze' >&2; exit 75; fi; mkdir -p ${hqSeatsRoot}/$SEAT && cd ${hqSeatsRoot}/$SEAT && ELANOUS_TRACK=$SEAT ELANOUS_REMOTE_HOST=\\$(hostname -s) ~/.local/share/elanous/bin/eln $q"; }`,
    '    transport=ssh',
    '    if [ -n "$body_file" ] && [ "$body_file" != - ]; then',
    '      if [ ! -r "$body_file" ] || [ ! -f "$body_file" ]; then note "Cannot read message body file"; exit 1; fi',
    '      run_ssh < "$body_file"',
    '    else',
    '      run_ssh',
    '    fi',
    '    rc=$?',
    '    [ "$rc" -ne 255 ] && [ "$rc" -ne 75 ] && exit "$rc"',
    '    why="HQ $hq $([ "$rc" -eq 75 ] && echo \'write freeze\' || echo \'ssh down\')"',
    '  else',
    "    why='no lease holder (HQ moving)'",
    '  fi',
    '  skip_cache=1',
    '  if [ "$(date +%s)" -ge "$deadline" ]; then',
    '    note "HQ not reached ($why · connect to host skipped) — nothing ran, nothing written on this host · HQ may be moving · run the same command again in a few minutes"',
    '    exit 255',
    '  fi',
    '  note "waiting for HQ ($why) — re-resolving in 10 s"',
    '  sleep 10',
    'done',
    '',
  ].join('\n');
}

/** The tab command: PATH=<seat folder>/.hq-bin first, then the installed eln · the seat fixed (not read from $PWD). Pure.
 *  CLOUD-VM-HAND-READY: Linux VMs launch with `/bin/bash -lc` and optional provider/model env exports. */
export function remoteHandCommand(
  seat: string,
  dir: string,
  opts: { readonly platform?: RemoteHandPlatform; readonly provider?: string; readonly model?: string } = {},
): string[] {
  if (!SEAT.test(seat)) throw new Error(`remote hand: invalid seat ${seat}`);
  if (/[\s'"$`\\]/.test(dir)) throw new Error(`remote hand: unsafe seat path ${dir}`);
  const shell = opts.platform === 'linux' ? '/bin/bash' : '/bin/zsh';
  const extraExports: string[] = [];
  if (opts.provider) {
    if (!/^[a-z0-9._:-]+$/i.test(opts.provider)) throw new Error(`remote hand: invalid provider ${opts.provider}`);
    extraExports.push(`ELANOUS_PROVIDER=${opts.provider}`);
  }
  if (opts.model) {
    if (!/^[a-z0-9._:/-]+$/i.test(opts.model)) throw new Error(`remote hand: invalid model ${opts.model}`);
    extraExports.push(`ELANOUS_MODEL=${opts.model}`);
  }
  const suffix = extraExports.length ? ` ${extraExports.join(' ')}` : '';
  // ELANOUS_HQ_ELN = the same wrapper for the TUI's in-process idle knock (REMOTE-HAND-KNOCK-HQ · tui/seat-work-pull): without
  // it the knock walked this host's empty board and the hand never took a first turn on HQ.
  return [shell, '-lc', `export PATH=${dir}/.hq-bin:$HOME/.local/share/elanous/bin:$PATH ELANOUS_TRACK=${seat} ELANOUS_HQ_ELN=${dir}/.hq-bin/eln${suffix}; exec eln`];
}

/** Probe a remote host's OS platform and `$HOME` so Linux VMs never receive a macOS `/Users/...` path. */
export function probeRemoteHostLayout(
  host: string,
  deps: RemoteHandDeps = { run: liveRun },
  timeoutMs = 15_000,
): { readonly platform: RemoteHandPlatform; readonly home: string; readonly remoteSeatsRoot: string } {
  if (!HOST.test(host)) throw new Error(`remote hand: invalid host ${host}`);
  const res = deps.run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'uname -s && printf "%s\\n" "$HOME"'], undefined, timeoutMs);
  if (res.status !== 0) {
    throw new Error(`remote hand ${host}: layout probe failed (ssh exit ${res.status}: ${res.stderr.trim().slice(0, 100)})`);
  }
  const lines = res.stdout.trim().split('\n').map(l => l.trim()).filter(Boolean);
  const osRaw = (lines[0] ?? '').toLowerCase();
  const home = lines[1] ?? '';
  if (!home.startsWith('/') || /[\s'"$`\\]/.test(home)) {
    throw new Error(`remote hand ${host}: unsafe remote HOME ${home}`);
  }
  const platform: RemoteHandPlatform = osRaw.includes('linux') ? 'linux' : 'darwin';
  return { platform, home, remoteSeatsRoot: `${home}/${HQ_DIR_NAME}/seats` };
}

/** Registry target of a remote pane: `els:<ws/tab/pane>` without the host prefix (the remote els server's own address). Pure. */
export function remoteTargetOf(address: string, host: string): string {
  const local = address.startsWith(`${host}:`) ? address.slice(host.length + 1) : address;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(local)) throw new Error(`remote hand: unexpected pane address ${address}`);
  return `els:${local}`;
}

export interface RemoteHandDeps {
  /** Run argv, stdin optional → {status, stdout, stderr}. */
  run(argv: readonly string[], stdin?: string, timeoutMs?: number): { status: number | null; stdout: string; stderr: string };
  /** HQ-QUERY-GATE: the tailnet domain the wrapper reaches the HQ nexus at; undefined = no gate (ssh only). */
  gateDomain?: () => string | undefined;
}

/** HQ-QUERY-GATE — the tailnet domain of this HQ's nexus: `hq.tailnetDomain` (user config · the lease health probe's own
 *  setting) else the MagicDNS suffix of `tailscale status --json`. Unreadable = undefined (the wrapper keeps ssh only). */
export function liveGateDomain(): string | undefined {
  try {
    const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
    const pinned = (getUserConfig().hq as { tailnetDomain?: string } | undefined)?.tailnetDomain?.trim();
    if (pinned) return GATE_DOMAIN.test(pinned) ? pinned : undefined;
  } catch { /* fall through to tailscale */ }
  for (const bin of ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']) {
    const r = spawnSync(bin, ['status', '--json'], { encoding: 'utf8', timeout: 10_000 });
    if (r.status !== 0) continue;
    try {
      const d = (JSON.parse(r.stdout || '{}') as { MagicDNSSuffix?: string }).MagicDNSSuffix?.replace(/\.$/, '');
      if (d && GATE_DOMAIN.test(d)) return d;
    } catch { /* next */ }
  }
  return undefined;
}

const liveRun: RemoteHandDeps['run'] = (argv, stdin, timeoutMs = 30_000) => {
  const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: timeoutMs, ...(stdin !== undefined ? { input: stdin } : {}) });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
};

/**
 * Open one remote hand: seat folder ⊕ wrapper on the host (ssh) → `els new --host` in the home workspace → {address}. The
 * seat folder path is the same on both hosts and on HQ (one user, one layout: <seatsRoot>/<SEAT>). Throws with the failing step.
 */
export function openRemoteHand(
  input: {
    seat: string;
    host: string;
    ws: string;
    seatsRoot: string;
    hqSsh: string;
    elsBin: string;
    timeoutSec: number;
    /** CLOUD-VM-HAND-READY: target host platform & remote seats root (Linux VMs use `/home/<user>/...`, never macOS `/Users/...`). */
    platform?: RemoteHandPlatform;
    remoteSeatsRoot?: string;
    autoDetectRemote?: boolean;
    provider?: string;
    model?: string;
    /** HQ-QUERY-GATE: the HQ nexus's tailnet domain (`<hq>.<domain>:31415/hq/q`) · null = no gate · absent = deps.gateDomain. */
    gateDomain?: string | null;
  },
  deps: RemoteHandDeps = { run: liveRun, gateDomain: liveGateDomain },
): { address: string; pane: string } {
  if (!SEAT.test(input.seat)) throw new Error(`remote hand: invalid seat ${input.seat}`);
  if (!HOST.test(input.host)) throw new Error(`remote hand: invalid host ${input.host}`);
  let platform = input.platform;
  let remoteSeatsRoot = input.remoteSeatsRoot;
  if (input.autoDetectRemote && (!platform || !remoteSeatsRoot)) {
    const probed = probeRemoteHostLayout(input.host, deps, input.timeoutSec * 1000);
    platform ??= probed.platform;
    remoteSeatsRoot ??= probed.remoteSeatsRoot;
  }
  const effectiveRemoteSeatsRoot = remoteSeatsRoot ?? input.seatsRoot;
  if (platform === 'linux' && effectiveRemoteSeatsRoot.startsWith('/Users/')) {
    throw new Error(`remote hand ${input.seat}@${input.host}: macOS path ${effectiveRemoteSeatsRoot} refused on linux host`);
  }
  // HQ-QUERY-GATE — the tailnet domain of the HQ nexus for the wrapper's read path (null = none · unreadable = none: ssh only).
  let gateDomain: string | undefined;
  try { gateDomain = input.gateDomain === null ? undefined : (input.gateDomain ?? deps.gateDomain?.()); } catch { gateDomain = undefined; }
  const dir = `${effectiveRemoteSeatsRoot}/${input.seat}`;
  if (/[\s'"$`\\]/.test(dir)) throw new Error(`remote hand: unsafe seat path ${dir}`);
  const remoteRoot = effectiveRemoteSeatsRoot.replace(/\/seats\/?$/, '');
  // HAND-WORKSPACE: the hand folders come from the one kit (the host's installed CLI).
  const ensureHand = remoteEnsureCommand(input.seat, remoteRoot, 'remote');
  const prep = deps.run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', input.host,
    `mkdir -p '${dir}/.hq-bin' && ${ensureHand} && cat > '${dir}/.hq-bin/eln' && chmod +x '${dir}/.hq-bin/eln' && cp '${dir}/.hq-bin/eln' '${dir}/.hq-bin/elanous'`],
  remoteHandWrapper(input.hqSsh, input.seat, input.seatsRoot, { platform, ...(gateDomain ? { gateDomain } : {}) }), input.timeoutSec * 1000);
  if (prep.status !== 0) throw new Error(`remote hand ${input.seat}@${input.host}: seat folder (ssh exit ${prep.status}: ${prep.stderr.trim().slice(0, 100)})`);
  const made = deps.run(
    [
      input.elsBin, 'new', '--host', input.host, '--ws', input.ws, '--cwd', dir, '--title', input.seat, '--',
      ...remoteHandCommand(input.seat, dir, { platform, provider: input.provider, model: input.model }),
    ],
    undefined,
    input.timeoutSec * 1000,
  );
  if (made.status !== 0) throw new Error(`remote hand ${input.seat}@${input.host}: els new exit ${made.status}: ${(made.stderr || made.stdout).trim().slice(0, 100)}`);
  let out: { address?: unknown; pane?: unknown };
  try { out = JSON.parse(made.stdout.trim().split('\n').pop() ?? '') as typeof out; } catch { throw new Error(`remote hand ${input.seat}@${input.host}: els new answer unreadable`); }
  if (typeof out.address !== 'string' || typeof out.pane !== 'string') throw new Error(`remote hand ${input.seat}@${input.host}: els new gave no pane`);
  return { address: out.address, pane: out.pane };
}
