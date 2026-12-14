import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { parse } from 'yaml';
import { defaultSshRunner, localShellRunner, type SshRunner } from '../../hq/lease.js';
import { getUserConfig } from '../../user-config/reader.js';
import { readResourceLedgerShared } from '../../resource-ledger/resource-ledger.js';
import { hostActorId, hostRowOf } from '../../resource-ledger/host-registry.js';
import { foldWorld } from '../../resource-ledger/world-registry.js';
import { hqLocalHostName, readHqLeaseWithFile, readHqLease } from '../../hq/hq.js';

export interface DepartureLease {
  run: boolean;
  reason: string;
  holder?: string;
  generation?: number;
  drill_run_id?: string;
  drillDrainMs?: number;
  drillExpiresAt?: string;
  drillHeartbeatMs?: number;
  pulseDrill?: (pid: number) => void;
  releaseReady?: boolean;
  drillHeartbeatPid?: number;
  drillLockPath?: string;
  releaseDrill?: (pid: number) => void;
}

type Termination = 'dead' | 'killed' | 'pending' | 'unreachable';

interface DrillSnapshot {
  row: unknown;
  checkedAt: number;
  graceMs?: number;
  marginMs?: number;
  sampledFrom?: number;
  released?: unknown;
  heartbeat?: unknown;
  lockPath?: string;
  confirmTermination?: (identity: DrillRelease) => Termination;
  groupStopped?: () => boolean;
  downSince?: (host: string) => number | undefined;
  publishHeartbeat?: (row: DrillHeartbeat) => void;
  publishRelease?: (row: DrillRelease) => void;
}

interface DrillRelease {
  drill_run_id: string;
  train_host: string;
  generation: number;
  expires_at: string;
}

interface DrillHeartbeat {
  drill_run_id: string;
  generation: number;
  pid: number;
  at: number;
}

export function sameDrill(a: DepartureLease | undefined, b: DepartureLease): boolean {
  return !!a && a.drill_run_id === b.drill_run_id && a.generation === b.generation
    && a.drillExpiresAt === b.drillExpiresAt && a.holder === b.holder;
}

function decode(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

export function writeDrillRelease(path: string, row: DrillRelease | DrillHeartbeat,
  arbiter = getUserConfig().hq?.arbiter, run: SshRunner = arbiter === 'local' ? localShellRunner : defaultSshRunner,
): void {
  if (!arbiter) throw new Error('DR train state write requires a configured HQ arbiter');
  const quoted = `'${path.replaceAll("'", "'\\''")}'`;
  const result = run(arbiter, [
    `set -e; f="$HOME"/${quoted}; umask 077; tmp=$(mktemp "$f.XXXXXX")`,
    `trap 'rm -f -- "$tmp"' EXIT`,
    'cat > "$tmp"; mv -f -- "$tmp" "$f"',
  ].join('\n'), JSON.stringify(row));
  if (result.status !== 0) throw new Error('DR train state write failed');
}

const shippedPolicy = new URL('../../../graphs/policies/land-train.yaml', import.meta.url);

function drillPolicy(readPolicy = () => readFileSync(process.env.ELANOUS_LAND_TRAIN_POLICY
  ?? shippedPolicy, 'utf8')) {
  const defaults = parse(readFileSync(shippedPolicy, 'utf8')).dr_drill;
  const { designation_path: path, snapshot_attempts: attempts, grace_sec: graceSec, drain_margin_sec: marginSec } = {
    ...defaults, ...parse(readPolicy())?.dr_drill,
  };
  if (typeof path !== 'string' || !path || path.startsWith('/')) {
    throw new Error('Invalid DR drill designation path');
  }
  if (!Number.isSafeInteger(attempts) || attempts <= 0 || !Number.isSafeInteger(graceSec) || graceSec <= 0
    || !Number.isSafeInteger(marginSec) || marginSec <= 0) {
    throw new Error('Invalid DR drill snapshot or drain policy');
  }
  return { path, attempts, graceMs: graceSec * 1000, marginMs: marginSec * 1000 };
}

const watchdog = new URL('../../../scripts/train/train-serve-watchdog.py', import.meta.url);
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

/** Use the HQ peer SSH route used for holder/standby reachability. The arbiter itself has no peer shell. */
export function probeDrillTermination(path: string, identity: DrillRelease, ssh: SshRunner = defaultSshRunner): Termination {
  const { train_host, drill_run_id, generation, expires_at } = identity;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(train_host)) return 'pending';
  const args = JSON.stringify({ drill_run_id, generation, drillExpiresAt: expires_at });
  const result = ssh(train_host, `python3 - probe-termination ${quote(path)} ${quote(args)}`, readFileSync(watchdog, 'utf8'));
  if (result.status === 255 && /timed out|no route to host|connection refused|network is unreachable|could not resolve hostname/i.test(result.stderr)) {
    return 'unreachable';
  }
  const answer = result.stdout.trim();
  return result.status === 0 && (answer === 'dead' || answer === 'killed') ? answer : 'pending';
}

/** Current outage interval from authoritative host rows, including recovery and re-registration. */
export function drillHostDownSince(host: string, events = readResourceLedgerShared()): number | undefined {
  const row = hostRowOf(foldWorld(events, new Date()).actors, host);
  const down = (health: unknown) => health === 'down' || health === 'quarantine' || health === 'quarantined';
  if (!row?.registered || !down(row.health)) return;
  const id = hostActorId(row.kind, host);
  let since: number | undefined;
  for (const event of events) {
    if (event.event !== 'world-actor' || event.actor.id !== id) continue;
    if (event.actor.registered === false || event.actor.meta?.registryState === 'removed') since = undefined;
    if (event.actor.meta?.registryHealth !== undefined) {
      since = down(event.actor.meta.registryHealth) && event.actor.registered !== false
        ? since ?? Date.parse(event.at) : undefined;
    }
  }
  return since;
}

export function readTrainLease(
  readFile = readHqLeaseWithFile, readPolicy?: () => string, readLease = readHqLease,
  writeRelease: (path: string, row: DrillRelease) => void = writeDrillRelease,
  writeHeartbeat: (path: string, row: DrillHeartbeat) => void = writeDrillRelease,
  probe = probeDrillTermination,
  downSince = drillHostDownSince,
) {
  const { path, attempts, graceMs, marginMs } = drillPolicy(readPolicy);
  const lockPath = readFile === readHqLeaseWithFile ? join(homedir(), `${path}.worker.lock`) : undefined;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const before = readLease().record;
    const sampledFrom = Date.now();
    const { text, checkedAt, ...lease } = readFile(path);
    if (before?.holder !== lease.record?.holder || before?.generation !== lease.record?.generation
      || Boolean(before?.renewedAt) !== Boolean(lease.record?.renewedAt)) continue;
    const row = decode(text);
    const releasePath = `${path}.release`;
    let released: unknown;
    let heartbeat: unknown;
    const heartbeatPath = `${path}.heartbeat`;
    if (row && typeof row === 'object' && 'expires_at' in row && typeof row.expires_at === 'string'
      && checkedAt >= Date.parse(row.expires_at)) {
      const release = readFile(releasePath);
      if (release.record?.generation !== lease.record?.generation || release.record?.holder !== lease.record?.holder) continue;
      const pulse = readFile(heartbeatPath);
      const confirmed = readFile(path);
      if ([pulse, confirmed].some(snapshot => snapshot.record?.generation !== lease.record?.generation
        || snapshot.record?.holder !== lease.record?.holder || snapshot.expired !== lease.expired)
        || confirmed.text !== text) continue;
      heartbeat = decode(pulse.text);
      released = decode(release.text);
    }
    return { ...lease, drill: { row, checkedAt, graceMs, marginMs, sampledFrom, released, heartbeat, lockPath, downSince,
      groupStopped: lockPath ? () => {
        const check = spawnSync('python3', [fileURLToPath(watchdog), 'check-group', join(homedir(), path)], { encoding: 'utf8' });
        return check.status === 0 && check.stdout.trim() === 'dead';
      } : undefined,
      confirmTermination: (identity: DrillRelease) => {
        const result = probe(path, identity);
        const current = readFile(path);
        if (current.text !== text || current.expired !== false || current.record?.generation !== lease.record?.generation
          || current.record?.holder !== lease.record?.holder) return 'pending';
        return result;
      },
      publishHeartbeat: (pulse: DrillHeartbeat) => writeHeartbeat(heartbeatPath, pulse), publishRelease: (release: DrillRelease) => writeRelease(releasePath, release) } };
  }
  throw new Error('HQ lease changed while reading the DR train designation');
}

/** A departure requires a fresh arbiter read. The heartbeat cache and quorum fallback cannot permit boarding. */
export function trainDepartureLease(
  read: () => ReturnType<typeof readHqLease> & { drill?: DrillSnapshot } = readTrainLease,
  localHost: () => string = hqLocalHostName,
): DepartureLease {
  try {
    const { record, expired, drill } = read();
    if (!record || record.renewedAt <= 0) return { run: false, reason: 'no-lease' };
    const { holder, generation } = record;
    if (expired !== false || !Number.isFinite(record.ttlSeconds) || record.ttlSeconds <= 0)
      return { run: false, reason: 'expired-lease', holder, generation };

    const local = localHost();
    const designation = drill?.row;
    if (drill && designation && typeof designation === 'object') {
      const { drill_run_id, train_host, expires_at, generation: designatedGeneration } = designation as Record<string, unknown>;
      if (typeof drill_run_id === 'string' && drill_run_id.trim()
        && typeof train_host === 'string' && train_host.trim()
        && designatedGeneration === generation
        && typeof expires_at === 'string' && expires_at.endsWith('Z')) {
        const expiry = Date.parse(expires_at);
        const details = { holder, generation, drill_run_id, drillExpiresAt: expires_at };
        const marginMs = drill.marginMs ?? drillPolicy().marginMs;
        const graceEnd = expiry + (drill.graceMs ?? drillPolicy().graceMs);
        // Count the full snapshot read against the old host's budget so network delay cannot extend it.
        const elapsed = drill.sampledFrom === undefined ? 0 : Math.max(0, Date.now() - drill.sampledFrom);
        const drillDrainMs = Math.max(0, graceEnd - drill.checkedAt - elapsed);
        const pulseDrill = drill.publishHeartbeat && ((pid: number) => drill.publishHeartbeat?.({
          drill_run_id, generation, pid, at: drill.checkedAt,
        }));
        const drillHeartbeatMs = marginMs / 3;
        if (drill.checkedAt + elapsed < expiry) {
          return local === train_host
            ? { run: true, reason: 'dr-drill-designated', drillDrainMs, drillHeartbeatMs, pulseDrill, drillLockPath: drill.lockPath, ...details }
            : { run: false, reason: 'dr-drill-train-elsewhere', ...details };
        }
        if (Number.isFinite(expiry) && holder !== train_host) {
          const release = drill.released as Partial<DrillRelease> | null | undefined;
          const released = release?.drill_run_id === drill_run_id && release.train_host === train_host
            && release.generation === generation && release.expires_at === expires_at;
          const publishRelease = drill.publishRelease;
          const pulse = drill.heartbeat as Partial<DrillHeartbeat> | null | undefined;
          const heartbeatAlive = pulse?.drill_run_id === drill_run_id && pulse.generation === generation
            && Number.isSafeInteger(pulse.pid) && typeof pulse.at === 'number' && Number.isFinite(pulse.at)
            && drill.checkedAt - pulse.at <= marginMs;
          if (!released && local === train_host) {
            return { run: false, reason: 'dr-drill-expired', drillDrainMs, drillHeartbeatMs, ...details,
              drillHeartbeatPid: heartbeatAlive ? pulse?.pid : undefined,
              pulseDrill: drillDrainMs > 0 || heartbeatAlive ? pulseDrill : undefined,
              releaseReady: !!publishRelease && drill.checkedAt >= expiry && drill.checkedAt + elapsed < graceEnd + marginMs,
              releaseDrill: publishRelease && ((pid: number) => {
                const unlock = drill.lockPath ? tryAdvisoryFileLock(drill.lockPath) : undefined;
                if (unlock === null) throw new Error('DR train release fenced by active work');
                try {
                  if (drill.groupStopped && !drill.groupStopped()) throw new Error('DR train process group still active');
                  const current = trainDepartureLease(read, localHost);
                  if (!current.releaseReady || !sameDrill(current, { run: false, reason: 'dr-drill-expired', ...details })) {
                    throw new Error('DR train release fenced by the current designation or lease');
                  }
                  if (current.drillHeartbeatPid !== undefined && current.drillHeartbeatPid !== pid) {
                    throw new Error('DR train release fenced by another active process');
                  }
                  publishRelease({ drill_run_id, train_host, generation, expires_at });
                } finally {
                  unlock?.();
                }
              }) };
          }
          if (!released && local === holder) {
            if (drill.checkedAt >= graceEnd + marginMs) {
              const termination = drill.confirmTermination?.({ drill_run_id, train_host, generation, expires_at });
              if (termination === 'dead' || termination === 'killed') {
                return { run: true, reason: `dr-drill-takeover-confirmed-${termination}`, ...details };
              }
              if (termination === 'unreachable' && !heartbeatAlive) {
                const since = drill.downSince?.(train_host);
                if (since !== undefined && drill.checkedAt - since >= marginMs) {
                  return { run: true, reason: 'dr-drill-takeover-unreachable-ledger-down', ...details };
                }
              }
              return { run: false, reason: 'dr-drill-termination-pending', ...details };
            }
            const overdue = drill.checkedAt >= graceEnd;
            return { run: false, reason: overdue ? 'dr-drill-drain-overdue' : 'dr-drill-draining', ...details };
          }
        }
      }
    }
    if (holder !== local) return { run: false, reason: 'not-holder', holder, generation };
    return { run: true, reason: 'holder', holder, generation };
  } catch {
    return { run: false, reason: 'lease-unavailable' };
  }
}

// Worker commands carry the admission identity across process boundaries.
if (import.meta.main) {
  const mode = process.argv[2];
  const current = trainDepartureLease();
  const expected = decode(process.env.ELANOUS_TRAIN_DR_ADMISSION ?? '') as DepartureLease | null;
  try {
    if (mode === 'guard' || mode === 'pulse' || mode === 'release') {
      if (!expected || !sameDrill(current, expected)) throw new Error('DR train admission changed');
      if (mode === 'guard' && (!current.run
        || (expected.reason === 'dr-drill-designated' && current.reason !== expected.reason))) throw new Error(current.reason);
      const pid = Number(process.argv[3]);
      if (mode !== 'guard' && (!Number.isSafeInteger(pid) || pid <= 0)) throw new Error('Invalid DR train PID');
      if (mode === 'pulse') current.pulseDrill?.(pid);
      if (mode === 'release' && current.releaseReady) current.releaseDrill?.(pid);
    }
    console.log(JSON.stringify(current));
  } catch (error) {
    console.error(String(error));
    process.exitCode = 75;
  }
}
