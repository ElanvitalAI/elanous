import { appendFileSync, existsSync, mkdirSync, readFileSync, readSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hostname, userInfo } from 'node:os';
import { parse } from 'yaml';
import { arbiterTransferEvents } from './transfer-events.js';
import type { HqTransferEvents } from './transfer-events.contract.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { getUserConfig } from '../user-config/reader.js';
import { defaultSshRunner, localShellRunner, parseLease, sshLeaseStore, type LeaseRecord, type LeaseStore, type SshRunner } from './lease.js';
import { declaredHqHost, declaredStandby } from './declaration.js';
import { distributeStandbyHostKeyOverRunner, ensureHqHostKeySigner, type HostKeySigner } from './hostkey-trust.js';
import { leaveHostKeyNames, sshToMany, workServersFor, type LeftHostKey, type LeftServer, type SendToMany } from './hostkey-reach.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { checkPromotionMirror, hostNamesFor, installStandbyServiceUnits, prepareStandbyServiceUnits, promoteHq, state as promotedState, type PlannedPromotionHandoff, type PromoteLine, type PromoteResult } from './promote.js';
import { cronFenceVerdict, type HostTriggerRef } from './fence-audit.js';
import { checkStandbyServicePlists, handoffPromoteNexusToLaunchd } from './standby-services.js';
export { ensureStandbyServicePlists } from './standby-services.js';

/** HQ-LEASE-DRIVES-SERVICES (0.4.3 P0): launchd services driven strictly by HQ lease ownership (start order; bootout runs in reverse). */
export const hqLeaseDrivenServices = [
  'com.elanous.postoffice',
  'com.elanous.nexus',
  'com.elanous.train-manager',
  'com.elanous.telegram',
] as const;

export type HqManagedServiceLabel = (typeof hqLeaseDrivenServices)[number];
export type HqServiceAction = 'bootstrap' | 'bootout' | 'noop';

export interface HqServiceReconcileItem {
  readonly label: string;
  readonly desired: 'running' | 'stopped';
  readonly action: HqServiceAction;
  readonly ok: boolean;
  readonly detail: string;
}

export interface HqServiceReconcileResult {
  readonly ok: boolean;
  readonly host: string;
  readonly holdsLease: boolean;
  readonly generation: number | null;
  readonly items: readonly HqServiceReconcileItem[];
  readonly measurement: string;
}

export interface HqServiceController {
  isLoaded(host: string, label: string): boolean;
  bootstrap(host: string, label: string, plistPath: string): { ok: boolean; detail: string };
  bootout(host: string, label: string): { ok: boolean; detail: string };
  plistExists?(host: string, label: string): boolean;
  retireLegacyTelegram?(host: string): { ok: boolean; detail: string };
}

const legacyTelegramLabel = 'ai.elanous.tg-op-bot';

export function defaultServicePlistPath(label: string): string {
  return `$HOME/Library/LaunchAgents/${label}.plist`;
}

const VALID_LAUNCHD_LABEL = /^[A-Za-z0-9._-]+$/;

/**
 * Wrap per-OS shell fragments into one remote command: `uname -s` picks Linux (systemd --user) or Darwin/other (launchctl).
 * One round trip — the remote OS is never probed separately.
 */
function osSwitch(linux: string, darwin: string): string {
  return `case "$(uname -s)" in Linux) export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; ${linux} ;; *) ${darwin} ;; esac`;
}

/**
 * Production service controller over an injected SSH/local runner.
 *  - Darwin: launchctl gui/<uid> + ~/Library/LaunchAgents/<label>.plist.
 *  - Linux: systemd user unit ~/.config/systemd/user/<label>.service (start/stop; unit file kept).
 * bootout keeps the plist / unit file intact per HQ-STANDBY-SWITCH §3 A3-1.
 */
export function sshServiceController(run: SshRunner = defaultSshRunner): HqServiceController {
  const assertLabel = (label: string) => {
    if (!VALID_LAUNCHD_LABEL.test(label)) throw new Error(`invalid launchd label: ${label}`);
  };
  const unit = (label: string) => `"$HOME/.config/systemd/user/${label}.service"`;
  const active = (label: string) => `systemctl --user is-active --quiet "${label}.service"`;
  return {
    retireLegacyTelegram(host) {
      const label = legacyTelegramLabel;
      const r = run(host, osSwitch(
        `state=$(systemctl --user is-enabled "${label}.service"); rc=$?; case "$rc:$state" in 0:enabled|0:enabled-runtime|0:static|0:alias|0:generated|0:transient|0:linked|0:linked-runtime|1:disabled|1:masked|1:masked-runtime|1:indirect|4:not-found) ;; *) echo "legacy enablement query failed: $rc:$state" >&2; exit 1 ;; esac; systemctl --user mask --now "${label}.service" || exit $?; state=$(systemctl --user is-enabled "${label}.service"); rc=$?; if [ "$rc:$state" != 1:masked ]; then echo "legacy mask verification failed: $rc:$state" >&2; exit 1; fi`,
        `if launchctl print "gui/$(id -u)/${label}" >/dev/null 2>&1; then launchctl bootout "gui/$(id -u)/${label}" || exit $?; fi; launchctl disable "gui/$(id -u)/${label}"`,
      ));
      return { ok: r.status === 0, detail: (r.stderr || r.stdout).trim() || (r.status === 0 ? 'retired' : `exit=${r.status}`) };
    },
    isLoaded(host, label) {
      assertLabel(label);
      const r = run(host, osSwitch(
        active(label),
        `launchctl print "gui/$(id -u)/${label}" >/dev/null 2>&1`,
      ));
      return r.status === 0;
    },
    plistExists(host, label) {
      assertLabel(label);
      const r = run(host, osSwitch(
        `test -f ${unit(label)}`,
        `test -f "$HOME/Library/LaunchAgents/${label}.plist"`,
      ));
      return r.status === 0;
    },
    bootstrap(host, label, plistPath) {
      assertLabel(label);
      const resolvedPlist = plistPath === defaultServicePlistPath(label)
        ? `"$HOME/Library/LaunchAgents/${label}.plist"`
        : shellQuote(plistPath);
      // Linux ignores plistPath: the unit file location is fixed by systemd --user.
      const r = run(host, osSwitch(
        `test -f ${unit(label)} || { echo "unit missing: ${label}" >&2; exit 2; }; ${active(label)} || systemctl --user start "${label}.service"`,
        `plist=${resolvedPlist}; test -f "$plist" || { echo "plist missing: ${label}" >&2; exit 2; }; launchctl print "gui/$(id -u)/${label}" >/dev/null 2>&1 || launchctl bootstrap "gui/$(id -u)" "$plist"`,
      ));
      return { ok: r.status === 0, detail: (r.stderr || r.stdout).trim() || (r.status === 0 ? 'bootstrapped' : `exit=${r.status}`) };
    },
    bootout(host, label) {
      assertLabel(label);
      const r = run(host, osSwitch(
        `if ${active(label)}; then systemctl --user stop "${label}.service"; else echo "already-stopped"; fi`,
        `if launchctl print "gui/$(id -u)/${label}" >/dev/null 2>&1; then launchctl bootout "gui/$(id -u)/${label}"; else echo "already-stopped"; fi`,
      ));
      return { ok: r.status === 0, detail: (r.stderr || r.stdout).trim() || (r.status === 0 ? 'booted-out' : `exit=${r.status}`) };
    },
  };
}

export interface ReconcileHqLeaseServicesInput {
  readonly host: string;
  readonly hostNames?: readonly string[];
  readonly lease: LeaseRecord | null;
  readonly now: number;
  readonly controller: HqServiceController;
  readonly services?: readonly string[];
}

/**
 * Drive HQ launchd services from the arbiter lease:
 *  - Lease held & unexpired → bootstrap in dependency order (postoffice → nexus → train-manager → telegram).
 *    Fail-closed: if an earlier dependency fails to start, later services (including telegram) are NOT started.
 *  - Lease absent / expired / released / held elsewhere → bootout in reverse order (telegram first to prevent double polling).
 */
export function reconcileHqLeaseServices(input: ReconcileHqLeaseServicesInput): HqServiceReconcileResult {
  const names = input.hostNames ?? hostNamesFor(input.host);
  const services = input.services ?? hqLeaseDrivenServices;
  const lease = input.lease;
  const holdsLease = Boolean(
    lease
    && lease.renewedAt !== 0
    && lease.renewedAt + lease.ttlSeconds >= input.now
    && names.includes(lease.holder),
  );
  const generation = holdsLease && lease ? lease.generation : null;
  const ordered = holdsLease ? [...services] : [...services].reverse();
  const desired: 'running' | 'stopped' = holdsLease ? 'running' : 'stopped';
  const items: HqServiceReconcileItem[] = [];
  let abortedStart = false;

  if (services.includes('com.elanous.telegram')) {
    try {
      const loaded = input.controller.isLoaded(input.host, legacyTelegramLabel);
      const retired = input.controller.retireLegacyTelegram?.(input.host)
        ?? { ok: false, detail: 'legacy retirement unavailable' };
      if (loaded || !retired.ok) items.push({ label: legacyTelegramLabel, desired: 'stopped', action: loaded ? 'bootout' : 'noop', ...retired });
      if (!retired.ok) abortedStart = true;
    } catch (error) {
      items.push({ label: legacyTelegramLabel, desired: 'stopped', action: 'noop', ok: false, detail: error instanceof Error ? error.message : String(error) });
      abortedStart = true;
    }
  }

  for (const label of ordered) {
    if (holdsLease && abortedStart) {
      if (label === 'com.elanous.telegram' && input.controller.isLoaded(input.host, label)) {
        const stopped = input.controller.bootout(input.host, label);
        items.push({ label, desired: 'stopped', action: 'bootout', ok: false, detail: `prerequisite failed; product stop: ${stopped.detail}` });
      } else {
        items.push({ label, desired, action: 'noop', ok: false, detail: 'skipped: prerequisite service bootstrap failed' });
      }
      continue;
    }
    let loaded = false;
    try {
      loaded = input.controller.isLoaded(input.host, label);
    } catch (error) {
      items.push({ label, desired, action: 'noop', ok: false, detail: error instanceof Error ? error.message : String(error) });
      if (holdsLease) abortedStart = true;
      continue;
    }
    if (holdsLease) {
      if (loaded) {
        items.push({ label, desired, action: 'noop', ok: true, detail: 'already-running' });
      } else {
        const res = input.controller.bootstrap(input.host, label, defaultServicePlistPath(label));
        items.push({ label, desired, action: 'bootstrap', ok: res.ok, detail: res.detail });
        if (!res.ok) abortedStart = true;
      }
    } else if (!loaded) {
      items.push({ label, desired, action: 'noop', ok: true, detail: 'already-stopped' });
    } else {
      const res = input.controller.bootout(input.host, label);
      items.push({ label, desired, action: 'bootout', ok: res.ok, detail: res.detail });
    }
  }

  const ok = items.every((item) => item.ok);
  const started = items.filter((item) => item.action === 'bootstrap' && item.ok).length;
  const stopped = items.filter((item) => item.action === 'bootout' && item.ok).length;
  const failed = items.filter((item) => !item.ok).map((item) => `${item.label}(${item.detail})`);
  const measurement = ok
    ? `host=${input.host} holdsLease=${holdsLease} gen=${generation ?? 'none'} started=${started} stopped=${stopped} total=${items.length}`
    : `host=${input.host} holdsLease=${holdsLease} failed=${failed.join(',')}`;
  return { ok, host: input.host, holdsLease, generation, items, measurement };
}

type Direction = 'promote' | 'handback';
export interface TransferStep { step: string; status: 'done' | 'failed' | 'ready'; measurement: string }
export interface TransferResult { ok: boolean; direction: Direction; from: string; to: string; runId: string; journal: string | null; steps: TransferStep[] }
export interface TransferDeps {
  store: LeaseStore;
  events?: HqTransferEvents;
  actor?: string;
  run: SshRunner;
  confirm: (question: string) => boolean;
  /** Legacy injected simulation runner whose state is prepared outside the runbook. */
  promote?: (host: string) => PromoteResult;
  promotePlanned?: (host: string, handoff: PlannedPromotionHandoff) => PromoteResult;
  journalDir: string;
  reallocatePools: (fromHost: string, toHost: string) => number | null;
  /** Home HQ ssh alias (default = the declared HQ: lease holder ⊕ federation.yaml hq.authorityLocation · CLOUD-HQ-FORMAL). */
  home?: string;
  /** Standby ssh alias (default = the declared standby: config hq.standby ⊕ federation.yaml hq.standby · CLOUD-HQ-FORMAL). */
  standby?: string;
  /** Promote only: read-only mirror freshness on the target before the home HQ releases (default: promote runbook stage ②). */
  mirrorCheck?: (host: string) => { ok: boolean; measurement: string };
  /** Handback only: write-freeze, tier-1 snapshot on the standby and restore on the home HQ (default: through `run`). */
  returnSync?: (fromHost: string, toHost: string) => { ok: boolean; measurement: string };
  /** HQ-LEASE-DRIVES-SERVICES: optional launchd service controller; bootouts source before lease release and bootstraps target after acquire. */
  services?: HqServiceController;
  /** HQ-MOVE-SERVICES-ON-STANDBY: optional standby plist installer (inactive hqstate plists) called if any target plist is missing. */
  ensureStandbyPlists?: (host: string) => { ok: boolean; measurement: string };
  /** HQ-MOVE-SERVICES-ON-STANDBY: stop temporary promote-started nexus (exact PID) before launchd bootstraps com.elanous.nexus on port 31416. */
  handoffPromoteNexus?: (host: string) => { ok: boolean; measurement: string };
  /** DR-HQ-HOSTKEY-TRUST: servers to receive the prepared standby HQ host key before promotion. */
  servers?: readonly string[];
  /** DR-HQ-HOSTKEY-TRUST: Ed25519 signer used for signed host-key distribution. */
  hostKeySigner?: HostKeySigner;
  /** Which of `servers` are our live work servers; the rest are only named with the reason (default: all of them get the key). */
  sortServers?: (servers: readonly string[]) => { send: readonly string[]; left: readonly LeftServer[] };
  /** Sends the host key side by side under the policy's limits (default: one by one through `run`). */
  sendToMany?: SendToMany;
}

/** Read declared non-local hosts from `<configDir>/federation.yaml` for advance host-key distribution. */
export function declaredFederationServers(configDir: string = getElanousConfigDir()): string[] {
  const path = join(configDir, 'federation.yaml');
  if (!existsSync(path)) return [];
  try {
    const doc = parse(readFileSync(path, 'utf8')) as { hosts?: Record<string, unknown> } | null;
    if (!doc || typeof doc !== 'object' || !doc.hosts || typeof doc.hosts !== 'object') return [];
    return Object.keys(doc.hosts).filter((h) => h && h !== 'local');
  } catch {
    return [];
  }
}

/** The standby a planned transfer moves to: config hq.standby, else federation.yaml hq.standby (CLOUD-HQ-FORMAL · no host
 *  literal). Nothing declared → a clear refusal instead of a guessed office host. */
export const transferStandby = (): string => {
  const standby = getUserConfig().hq?.standby ?? declaredStandby();
  if (!standby) throw new Error('hq transfer: no standby declared — set hq.standby.cloud (or hq.standby.warm) in federation.yaml');
  return standby;
};

/** The HQ a transfer starts from (promote) or returns to (handback): the lease holder ⊕ federation.yaml hq.authorityLocation. */
export const transferHome = (): string => {
  const home = declaredHqHost();
  if (!home) throw new Error('hq transfer: no HQ declared — no lease view on this host and no hq.authorityLocation in federation.yaml');
  return home;
};

const valid = (alias: string, holder: string) => hostNamesFor(alias).includes(holder);

// 1등급 = hq-survival-backup.sh T1_SQLITE / T1_PATHS (seat-state/OP/tools · CEO 12-01 «로스터 최우선»).
export const TIER1_DATABASES = ['release/features.sqlite', 'msg/messages.db', 'msg/wake-claims.db', 'msg/work-claims.db', 'claims/claims.sqlite'];
export const TIER1_PATHS = ['federation.yaml', 'federation', 'stage-ledger', 'decisions', 'decision-bus', 'hold-ledger', 'crown-directives', 'hitl-log.jsonl', 'commitments', 'msg/inbox', 'msg/diverted',
  // release pointer · verdict · trust root · preauth: without these the standby (and the handback) see a stale "current board".
  'release/current-board.json', 'release/current-board.jsonl', 'release/gate-verdict.json', 'release/trust-root.json', 'release/preauth'];

/** On the standby: stop the nexus the promotion started (exact pid · never pkill), then `.backup` tier 1 into a return folder. */
export const returnSnapshotScript = `set -u
state="$HOME/.elanous-hqstate"; ts="$HQ_RETURN_TS"; out="$HOME/.elanous-hqstate-return/$ts"
sqlite_backup() {
  python3 - "$1" "$2" <<'PY'
import sqlite3, sys
from pathlib import Path
source, target = sys.argv[1:]
with sqlite3.connect(Path(source).resolve().as_uri() + '?mode=ro', uri=True) as src, sqlite3.connect(target) as dst:
    src.backup(dst)
    dst.execute('pragma journal_mode=delete')
    dst.commit()
PY
}
test -d "$state" || { echo "no promoted HQ state: $state" >&2; exit 1; }
pidf="$state/nexus-promote.pid"
if [ -f "$pidf" ]; then
  pid=$(tr -cd '0-9' < "$pidf")
  if [ -n "$pid" ] && ps -o command= -p "$pid" 2>/dev/null | grep -q 'nexus run'; then
    kill "$pid"; n=0
    while ps -p "$pid" >/dev/null 2>&1 && [ "$n" -lt 20 ]; do n=$((n+1)); sleep 0.5; done
    if ps -p "$pid" >/dev/null 2>&1; then echo "nexus $pid still running after 10s: writes not frozen" >&2; exit 1; fi
  fi
  rm -f "$pidf"
fi
mkdir -p "$out" || exit 1
dbs=0; paths=0
for f in ${TIER1_DATABASES.join(' ')}; do
  [ -f "$state/$f" ] || continue
  mkdir -p "$out/$(dirname "$f")" && sqlite_backup "$state/$f" "$out/$f" || { echo "backup failed: $f" >&2; exit 1; }
  dbs=$((dbs+1))
done
for p in ${TIER1_PATHS.join(' ')}; do
  [ -e "$state/$p" ] || continue
  mkdir -p "$out/$(dirname "$p")" && cp -R "$state/$p" "$out/$p" || { echo "copy failed: $p" >&2; exit 1; }
  paths=$((paths+1))
done
echo "return-snapshot=$ts dbs=$dbs paths=$paths"`;

/** On the home HQ: pull the return folder, check integrity, keep .pre-return-<ts> copies, then restore (SQLite backup API · no file copy over a live WAL). */
export const returnInstallScript = `set -u
ts="$HQ_RETURN_TS"; src="$HQ_RETURN_SOURCE"; stage="$HOME/.elanous-hq-return/$ts"; state="\${ELANOUS_STATE_DIR:-$HOME/.elanous}"
sqlite_backup() {
  python3 - "$1" "$2" <<'PY'
import sqlite3, sys
from pathlib import Path
source, target = sys.argv[1:]
with sqlite3.connect(Path(source).resolve().as_uri() + '?mode=ro', uri=True) as src, sqlite3.connect(target) as dst:
    src.backup(dst)
PY
}
sqlite_quick_check() {
  python3 - "$1" <<'PY'
import pathlib, sqlite3, sys
with sqlite3.connect(pathlib.Path(sys.argv[1]).resolve().as_uri() + '?mode=ro', uri=True) as db:
    print(db.execute('pragma quick_check').fetchone()[0])
PY
}
sqlite_merge_home() {
  python3 - "$1" "$2" <<'PY'
import sqlite3, sys
standby, home = sys.argv[1:]
with sqlite3.connect(standby) as db:
    db.execute('attach database ? as home', (home,))
    before = db.total_changes
    db.execute('''INSERT INTO main.msg_messages(sender,recipient,body,kind,reply_to,created_at,provenance_json)
                  SELECT h.sender,h.recipient,h.body,h.kind,h.reply_to,h.created_at,h.provenance_json
                  FROM home.msg_messages h
                  WHERE NOT EXISTS (
                    SELECT 1 FROM main.msg_messages m
                    WHERE m.sender=h.sender AND m.recipient=h.recipient
                      AND m.created_at=h.created_at AND m.body=h.body
                  ) ORDER BY h.id''')
    db.commit()
    print(db.total_changes - before)
PY
}
mkdir -p "$stage" && rsync -a "$src" "$stage/" || { echo "pull failed: $src" >&2; exit 1; }
for f in ${TIER1_DATABASES.join(' ')}; do
  [ -f "$stage/$f" ] || continue
  check=$(sqlite_quick_check "$stage/$f" 2>&1 | head -1)
  [ "$check" = ok ] || { echo "quick_check failed: $f: $check" >&2; exit 1; }
done
dbs=0; paths=0
for f in ${TIER1_DATABASES.join(' ')}; do
  [ -f "$stage/$f" ] || continue
  mkdir -p "$state/$(dirname "$f")" || exit 1
  # HQ-MAIL-FENCE: mail written on the home HQ while it was promoted away is not in the standby snapshot — merge it in (never overwrite).
  if [ "$f" = msg/messages.db ] && [ -f "$state/$f" ]; then
    merged=$(sqlite_merge_home "$stage/$f" "$state/$f" 2>&1) || { echo "mail merge failed: $merged" >&2; exit 1; }
    case "$merged" in ''|*[!0-9]*) echo "mail merge failed: $merged" >&2; exit 1;; esac
    echo "mail-merged=$merged"
  fi
  if [ -f "$state/$f" ]; then sqlite_backup "$state/$f" "$state/$f.pre-return-$ts" || { echo "pre-return copy failed: $f" >&2; exit 1; }; fi
  sqlite_backup "$stage/$f" "$state/$f" || { echo "restore failed: $f" >&2; exit 1; }
  dbs=$((dbs+1))
done
for p in ${TIER1_PATHS.join(' ')}; do
  [ -e "$stage/$p" ] || continue
  if [ -e "$state/$p" ]; then cp -R "$state/$p" "$state/$p.pre-return-$ts" || exit 1; fi
  mkdir -p "$state/$(dirname "$p")" && rsync -a "$stage/$p" "$state/$(dirname "$p")/" || { echo "path restore failed: $p" >&2; exit 1; }
  paths=$((paths+1))
done
echo "return-sync=$ts dbs=$dbs paths=$paths"`;

const returnStamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** CEO 12-01 «복귀 = msb1→본부 1등급 역동기 후 lease 반납»: standby snapshot → home restore, both through the SSH runner. */
export function returnSyncThroughRunner(fromHost: string, toHost: string, run: SshRunner,
  source: (fromHost: string, ts: string) => string = (from, ts) => `${from}:.elanous-hqstate-return/${ts}/`, ts = returnStamp()): { ok: boolean; measurement: string } {
  if (!/^\d{8}-\d{6}$/.test(ts)) return { ok: false, measurement: `invalid return stamp: ${ts}` };
  const from = source(fromHost, ts);
  if (!/^[A-Za-z0-9./:_-]+$/.test(from)) return { ok: false, measurement: 'invalid return source' };
  const snap = run(fromHost, `HQ_RETURN_TS=${ts} bash -c ${shellQuote(returnSnapshotScript)}`);
  if (snap.status !== 0 || !/^return-snapshot=\S+ dbs=\d+ paths=\d+$/m.test(snap.stdout)) return { ok: false, measurement: `snapshot on ${fromHost}: ${(snap.stderr || snap.stdout).trim() || `exit=${snap.status}`}` };
  const install = run(toHost, `HQ_RETURN_TS=${ts} HQ_RETURN_SOURCE=${from} bash -c ${shellQuote(returnInstallScript)}`);
  if (install.status !== 0 || !/^return-sync=\S+ dbs=\d+ paths=\d+$/m.test(install.stdout)) return { ok: false, measurement: `restore on ${toHost}: ${(install.stderr || install.stdout).trim() || `exit=${install.status}`}` };
  return { ok: true, measurement: `${snap.stdout.trim().split('\n').at(-1)} → ${install.stdout.trim().split('\n').at(-1)}` };
}

const shellQuote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
const leaseCommand = (action: 'release' | 'acquire', expected?: { holder: string; generation: number }) =>
  `elanous hq lease ${action}${expected ? ` --expected-holder '${expected.holder}' --expected-generation ${expected.generation}` : ''} --json`;
const identityCommand = `python3 - <<'PY'
import json, pathlib
home=pathlib.Path.home()
local=home/'.elanous-hq/host'
config=home/'.elanous-hqcfg/config.json'
name=local.read_text().strip() if local.exists() else json.loads(config.read_text())['hq']['hostName']
print(name)
PY`;
const cronCommand = `crontab -l && printf '\\n---HQ-AUDIT---\\n' && elanous hq fence-audit --json && printf '\\n---HQ-TRIGGERS---\\n' && (elanous loop trigger list --json 2>/dev/null || printf '[]\\n')`;
const fenceCommand = `elanous hq fence --role cron -- sh -c 'printf "HQ_FENCE_ALLOWED:%s\\n" "$ELANOUS_HQ_GENERATION"'`;

/** Shared production SSH command used for pool reassignment after host promotion. */
export function reallocatePoolsThroughRunner(fromHost: string, toHost: string, run: SshRunner = defaultSshRunner): number | null {
  const result = run(toHost, `ELANOUS_STATE_DIR="$HOME/.elanous-hqstate" elanous resources reassign-pools --from-host '${fromHost}' --to-host '${toHost}' --json`);
  if (result.status !== 0) return null;
  try {
    const parsed = JSON.parse(result.stdout) as { ok?: unknown; reassigned?: unknown };
    return parsed.ok === true && Number.isSafeInteger(parsed.reassigned) ? parsed.reassigned as number : null;
  } catch { return null; }
}

export function transferHostRunner(localHost: string, local: SshRunner = localShellRunner, ssh: SshRunner = defaultSshRunner): SshRunner {
  return (host, command, input) => (host === localHost ? local : ssh)(host, command, input);
}

export function defaultTransferDeps(): TransferDeps {
  const arbiter = getUserConfig().hq?.arbiter ?? 'gcp-dream';
  const run = transferHostRunner(hostname());
  return {
    events: arbiterTransferEvents(arbiter),
    actor: userInfo().username,
    store: sshLeaseStore(arbiter, arbiter === 'local' ? localShellRunner : defaultSshRunner),
    run,
    confirm: (question) => {
      // A piped literal TRANSFER (echo TRANSFER | eln hq promote --partial --planned --apply) is the same typed consent; EOF is a refusal.
      process.stderr.write(`${question}\nType TRANSFER to continue: `);
      const buffer = Buffer.alloc(128);
      const count = requireRead(buffer);
      return buffer.toString('utf8', 0, count).trim() === 'TRANSFER';
    },
    promotePlanned: (host, plannedHandoff) => promoteHq(host, true, undefined, { checkStandbyPlists: true, plannedHandoff }),
    journalDir: join(getElanousConfigDir(), 'hq', 'transfers'),
    reallocatePools: (fromHost, toHost) => reallocatePoolsThroughRunner(fromHost, toHost, defaultSshRunner),
    // Tier 1 is ~100 MB (features · mail): the 30 s lease runner is too short for a snapshot and pull.
    returnSync: (fromHost, toHost) => returnSyncThroughRunner(fromHost, toHost, (host, script) => {
      const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, `bash -c ${shellQuote(script)}`], { encoding: 'utf8', timeout: 600_000 });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
    }),
    services: {
      ...sshServiceController(run),
      plistExists: (host, label) => checkStandbyServicePlists({ host, run, services: [label] }).ok,
    },
    ensureStandbyPlists: (host) => installStandbyServiceUnits(host, run),
    handoffPromoteNexus: (host) => handoffPromoteNexusToLaunchd(host, defaultSshRunner),
    servers: declaredFederationServers(),
    sortServers: (servers) => {
      // A ledger that cannot be read names nobody as ours: write to none of them and still move.
      try { return workServersFor(servers, resourceFacts({ fresh: true }).hosts); }
      catch (error) { return { send: [], left: servers.map((server) => ({ server, why: `ledger unread: ${error instanceof Error ? error.message : String(error)}` })) }; }
    },
    sendToMany: sshToMany,
  };
}

function requireRead(buffer: Buffer): number {
  // Read one terminal line without treating EOF or a non-interactive caller as consent.
  let size = 0;
  while (size < buffer.length) {
    const n = requireReadByte(buffer, size);
    if (n === 0) break;
    size += n;
    if (buffer[size - 1] === 10) break;
  }
  return size;
}

function requireReadByte(buffer: Buffer, offset: number): number {
  return readSync(0, buffer, offset, 1, null);
}

export function transferHq(direction: Direction, apply = false, deps: TransferDeps = defaultTransferDeps()): TransferResult {
  const home = deps.home ?? transferHome();
  const standby = deps.standby ?? transferStandby();
  const from = direction === 'promote' ? home : standby;
  const to = direction === 'promote' ? standby : home;
  const runId = randomUUID();
  const journal = apply ? join(deps.journalDir, `${runId}.jsonl`) : null;
  const steps: TransferStep[] = [];
  const result = (ok: boolean): TransferResult => ({ ok, direction, from, to, runId, journal, steps });
  const record = (step: string, status: TransferStep['status'], measurement: string) => {
    const row = { step, status, measurement };
    steps.push(row);
    if (journal) {
      mkdirSync(deps.journalDir, { recursive: true, mode: 0o700 });
      appendFileSync(journal, `${JSON.stringify({ at: new Date().toISOString(), runId, direction, from, to, ...row })}\n`, { mode: 0o600 });
    }
    return status !== 'failed';
  };
  const lease = () => {
    const { now, raw } = deps.store.read();
    const current = parseLease(raw);
    return { current, now };
  };
  const remote = (host: string, command: string) => {
    const r = deps.run(host, command);
    if (r.status !== 0) throw new Error(`${host}: ${r.stderr.trim() || r.stdout.trim() || `exit=${r.status}`}`);
    return r.stdout.trim();
  };
  const sorted = () => {
    const servers = (deps.servers ?? []).filter((s) => s !== to);
    return deps.sortServers?.(servers) ?? { send: servers, left: [] };
  };
  const namesLeft = (left: readonly LeftServer[]) => left.length ? ` · not sent: ${left.map((l) => `${l.server} (${l.why})`).join(', ')}` : '';
  try {
    const before = lease();
    if (!before.current || !valid(from, before.current.holder) || before.current.renewedAt + before.current.ttlSeconds < before.now) {
      record('① current lease', 'failed', `holder=${before.current?.holder ?? 'none'} generation=${before.current?.generation ?? 'none'} expired=${before.current ? before.current.renewedAt + before.current.ttlSeconds < before.now : true}`);
      return result(false);
    }
    const source = remote(from, identityCommand);
    const target = remote(to, identityCommand);
    if (source !== before.current.holder || !valid(to, target) || source === target) {
      record('② host identities', 'failed', `source=${source} holder=${before.current.holder} target=${target}`);
      return result(false);
    }
    record('① current lease', 'done', `holder=${source} generation=${before.current.generation}`);
    record('② host identities', 'done', `source=${source} target=${target}`);
    for (const host of [from, to]) {
      const inventory = remote(host, cronCommand);
      const marker = '\n---HQ-AUDIT---\n';
      const index = inventory.lastIndexOf(marker);
      if (index < 0) throw new Error(`${host}: missing cron audit`);
      const cron = inventory.slice(0, index);
      const afterAudit = inventory.slice(index + marker.length);
      const triggersMarker = '\n---HQ-TRIGGERS---\n';
      const triggersIndex = afterAudit.lastIndexOf(triggersMarker);
      const auditRaw = triggersIndex >= 0 ? afterAudit.slice(0, triggersIndex) : afterAudit;
      const audit = JSON.parse(auditRaw) as unknown;
      // HOST-SCHEDULE-INTERNAL ⊕ HQ-FENCE-HEARTBEAT-TRIGGER: the registry tick line (self-fenced HQ share) counts as fenced,
      // and a registered active host-scoped hq-heartbeat trigger satisfies the heartbeat check when migrated out of crontab.
      if (!Array.isArray(audit)) { record(`③ cron fence ${host}`, 'failed', 'unfenced=invalid'); return result(false); }
      let triggers: HostTriggerRef[] | undefined;
      if (triggersIndex >= 0) {
        try {
          const parsed = JSON.parse(afterAudit.slice(triggersIndex + triggersMarker.length)) as unknown;
          if (Array.isArray(parsed)) triggers = parsed as HostTriggerRef[];
        } catch { /* fail-soft: unparseable trigger list falls back to crontab-only heartbeat check */ }
      }
      const verdict = cronFenceVerdict(cron, audit, triggers ? { triggers } : undefined);
      if (!verdict.ok) { record(`③ cron fence ${host}`, 'failed', verdict.measurement); return result(false); }
      record(`③ cron fence ${host}`, 'done', verdict.measurement);
    }
    const oldFence = remote(from, fenceCommand);
    const newFence = remote(to, fenceCommand);
    if (oldFence !== `HQ_FENCE_ALLOWED:${before.current.generation}` || newFence.includes('HQ_FENCE_ALLOWED:')) {
      record('④ pre-transfer fence', 'failed', `source=${oldFence} target=${newFence}`);
      return result(false);
    }
    record('④ pre-transfer fence', 'done', `source=allowed generation=${before.current.generation} target=skipped`);
    if (direction === 'promote') {
      // CEO 12-01: a mirror older than 30 minutes is refused before anything moves (final sync first).
      let mirror: { ok: boolean; measurement: string };
      try { mirror = (deps.mirrorCheck ?? ((host) => checkPromotionMirror(host)))(to); }
      catch (error) { mirror = { ok: false, measurement: error instanceof Error ? error.message : String(error) }; }
      if (!record('④ mirror freshness', mirror.ok ? 'done' : 'failed', mirror.measurement)) return result(false);
    }
    if (!apply) {
      if (direction === 'promote' && deps.servers?.length) {
        const { send, left } = sorted();
        record('⑤a distribute standby host key', 'ready', `dry-run: would distribute signed host key for ${to} to ${send.length} server(s)${namesLeft(left)}`);
      }
      record('⑤ human confirmation', 'ready', 'dry-run: no writes; --apply requires interactive TRANSFER confirmation');
      return result(true);
    }
    if (!deps.confirm(`Release ${source} generation ${before.current.generation}, acquire ${target}, and switch cron fence? This cannot undo work already sent.`)) {
      record('⑤ human confirmation', 'failed', 'confirmation declined');
      return result(false);
    }
    record('⑤ human confirmation', 'done', 'operator typed TRANSFER');
    if (direction === 'promote' && deps.services?.plistExists) {
      // Repair inactive units before stopping the source or releasing its lease.
      const installUnits = deps.ensureStandbyPlists;
      const units = prepareStandbyServiceUnits({ host: to, controller: deps.services }, true,
        installUnits && (() => installUnits(to)), record);
      if (!units.ok) return result(false);
    }
    let leftKey: LeftHostKey | null = null;
    if (direction === 'promote' && deps.servers?.length) {
      const { send, left } = sorted();
      const dist = distributeStandbyHostKeyOverRunner({
        standbyHost: to,
        hostAliases: hostNamesFor(to),
        generation: before.current.generation,
        servers: send,
        run: deps.run,
        sendToMany: deps.sendToMany,
        signer: deps.hostKeySigner ?? ensureHqHostKeySigner(getElanousConfigDir()),
      });
      const missed = [...left, ...dist.left];
      // An unreadable key of the new HQ or a refused signature stops here. A server that is off or late is named, and gets the key when it is back.
      if (!record('⑤a distribute standby host key', dist.ok ? 'done' : 'failed', `${dist.measurement}${namesLeft(missed)}`)) return result(false);
      if (dist.bundle) {
        const { host, hostAliases, publicKey, generation: at } = dist.bundle.payload;
        leftKey = { host, hostAliases, publicKey, generation: at, left: missed };
      }
    }
    const generation = before.current.generation;
    const switched: { current?: LeaseRecord; eventRecorded: boolean } = { eventRecorded: true };
    const switchLease = () => {
      const still = lease().current;
      if (!still || still.holder !== source || still.generation !== generation || still.renewedAt + still.ttlSeconds < deps.store.read().now) {
        record('⑥ release old lease', 'failed', 'lease changed before release');
        return false;
      }
      if (deps.services) {
        // HQ-LEASE-DRIVES-SERVICES (A3-1 · R-2): bootout source launchd services (telegram first) before releasing lease → 0 double-write, 0 double-poll.
        const stopped = reconcileHqLeaseServices({
          host: from,
          hostNames: [source, ...hostNamesFor(from)],
          lease: null,
          now: deps.store.read().now,
          controller: deps.services,
        });
        if (!record('⑤b bootout source services', stopped.ok ? 'done' : 'failed', stopped.measurement)) return false;
      }
      let released: { ok?: boolean; record?: { holder?: string; generation?: number } };
      try { released = JSON.parse(remote(from, leaseCommand('release', { holder: source, generation }))); }
      catch (error) {
        record('⑥ release old lease', 'failed', error instanceof Error ? error.message : String(error));
        return false;
      }
      if (released.ok !== true || released.record?.holder !== source || released.record.generation !== generation) {
        record('⑥ release old lease', 'failed', 'release not confirmed');
        return false;
      }
      record('⑥ release old lease', 'done', `holder=${source} generation=${released.record.generation} released=true`);
      if (direction === 'handback') {
        // No holder now: the standby's fenced writers already skip, so the snapshot sees its last write (이중 쓰기 0 · 손실 0).
        let synced: { ok: boolean; measurement: string };
        try { synced = (deps.returnSync ?? ((a, b) => returnSyncThroughRunner(a, b, deps.run)))(from, to); }
        catch (error) { synced = { ok: false, measurement: error instanceof Error ? error.message : String(error) }; }
        if (!synced.ok) {
          record('⑥ return sync', 'failed', `${synced.measurement}; no holder — re-acquire on ${from} (\`elanous hq lease acquire\`) to resume there, or retry handback`);
          return false;
        }
        record('⑥ return sync', 'done', synced.measurement);
      }
      const acquired = JSON.parse(remote(to, leaseCommand('acquire'))) as { ok?: boolean; record?: { holder?: string; generation?: number } };
      const { current, now } = lease();
      if (acquired.ok !== true || acquired.record?.holder !== target || acquired.record.generation !== generation + 1 || current?.holder !== target || current.generation !== acquired.record.generation) {
        record('⑦ acquire new lease', 'failed', `expected=${target} generation=${generation + 1} observed=${current?.holder ?? 'none'} generation=${current?.generation ?? 'none'}; keep old host fenced, recover manually`);
        return false;
      }
      record('⑦ acquire new lease', 'done', `holder=${target} generation=${current.generation}`);
      switched.current = current;
      if (deps.events) {
        try {
          deps.events.append({ at: new Date(now * 1000).toISOString(), actor: deps.actor ?? userInfo().username,
            direction, from: source, to: target, generation: current.generation,
            reason: direction === 'promote' ? 'Planned standby promotion' : 'Planned return to primary' });
          record('Arbiter event', 'done', `generation=${current.generation}`);
        } catch (error) {
          switched.eventRecorded = record('Arbiter event', 'failed', String(error));
        }
      }
      return true;
    };
    const recordPromotion = (lines: readonly PromoteLine[]) => {
      for (const line of lines) record(`⑧ promotion ${line.step}`, line.status, line.measurement);
    };
    if (direction === 'promote' && deps.promotePlanned) {
      let recorded = 0;
      const promoted = deps.promotePlanned(to, {
        source, generation,
        switchLease(lines) {
          recordPromotion(lines);
          recorded = lines.length;
          return switchLease();
        },
      });
      recordPromotion(promoted.lines.slice(recorded));
      if (!promoted.ok) return result(false);
    } else {
      if (direction === 'promote' && !deps.promote) {
        record('③ copy to promotion universe', 'failed', 'planned promotion runner missing');
        return result(false);
      }
      if (!switchLease()) return result(false);
      if (direction === 'promote' && deps.promote) {
        const promoted = deps.promote(to);
        recordPromotion(promoted.lines);
        if (!promoted.ok) return result(false);
      }
    }
    const current = switched.current;
    if (!current) {
      record('⑦ acquire new lease', 'failed', 'promotion did not transfer the lease');
      return result(false);
    }
    if (leftKey) {
      // The promotion has filled the new HQ's state folder, so the names stay there for its health tick. An empty list is written
      // too: it replaces what an earlier move left.
      const kept = leaveHostKeyNames(to, leftKey, promotedState, deps.run);
      record('⑧ servers still without the host key', 'done', kept.ok ? `${leftKey.left.length} name(s) left on ${to}; each gets the key when it is a live work server again`
        : `the names could not be left on ${to} (${kept.detail}); send by hand to: ${leftKey.left.map((l) => l.server).join(', ')}`);
    }
    if (direction === 'promote') {
      const reassigned = deps.reallocatePools(from, to);
      if (reassigned === null) {
        record('⑧ resource pool reallocation', 'failed', `pool ledger still references ${from}`);
        return result(false);
      }
      record('⑧ resource pool reallocation', 'done', `pools=${reassigned} ${from}→${to}`);
    }
    if (deps.services) {
      // Stop the temporary promote nexus before the target services bootstrap.
      if (direction === 'promote' && deps.handoffPromoteNexus) {
        const handed = deps.handoffPromoteNexus(to);
        if (!record('⑧a handoff promote nexus', handed.ok ? 'done' : 'failed', handed.measurement)) return result(false);
      }
      // HQ-LEASE-DRIVES-SERVICES (A3-5 · R-5): confirm zero running services on old holder before bootstrapping target services.
      const sourceStillRunning = hqLeaseDrivenServices.filter((label) => deps.services!.isLoaded(from, label));
      if (sourceStillRunning.length > 0) {
        record('⑧b bootstrap target services', 'failed', `source ${from} still running: ${sourceStillRunning.join(',')}`);
        return result(false);
      }
      const started = reconcileHqLeaseServices({
        host: to,
        hostNames: [target, ...hostNamesFor(to)],
        lease: current,
        now: deps.store.read().now,
        controller: deps.services,
      });
      if (!record('⑧b bootstrap target services', started.ok ? 'done' : 'failed', started.measurement)) return result(false);
    }
    const sourceAfter = remote(from, fenceCommand);
    const targetAfter = remote(to, fenceCommand);
    const observed = lease().current;
    if (sourceAfter.includes('HQ_FENCE_ALLOWED:') || targetAfter !== `HQ_FENCE_ALLOWED:${current.generation}` || observed?.holder !== target || observed.generation !== current.generation) {
      record('⑨ final fence', 'failed', `source=${sourceAfter} target=${targetAfter} lease=${observed?.holder ?? 'none'} generation=${observed?.generation ?? 'none'}`);
      return result(false);
    }
    record('⑨ final fence', 'done', `source=skipped target=allowed generation=${current.generation}`);
    return result(switched.eventRecorded);
  } catch (error) {
    record('halt', 'failed', error instanceof Error ? error.message : String(error));
    return result(false);
  }
}

export function formatTransfer(result: TransferResult): string {
  return [`hq ${result.direction}: ${result.ok ? 'ok' : 'failed'} · ${result.from} → ${result.to} · run=${result.runId}`,
    ...result.steps.map(s => `${s.step}: ${s.status} · ${s.measurement}`),
    ...(result.journal ? [`journal=${result.journal}`] : [])].join('\n');
}
