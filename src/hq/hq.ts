// HQ lease operations — CLI-facing glue over the pure decisions in ./lease.ts (HQ-HB · HQ-FENCE · 10-04).
// Every outcome leaves one observation line (hq.lease / hq.fence) so the 12:00 drill is measurable from logs.
import { spawnTailnetStatus } from '../kit/tailnet-status.js';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { Command } from 'commander';
import { writeStdoutJson } from '../cli/stdout-json.js';
import { debug } from '../debug/log.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../nexus/default-port.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { partialPromotionStatePath, fullPromotionApprovalPath, writePartialPromotionScope } from '../federation/up-partial-scope.js';
import { arbiterTransferEvents } from './transfer-events.js';
import type { HqTransferEvents } from './transfer-events.contract.js';
import { hqWriteFrozen } from './write-freeze.js';
import { getUserConfig } from '../user-config/reader.js';
import type { HqConfig, HqFenceRole } from '../user-config/types.js';
import { fenceOutcomeDir, recordFenceOutcome } from './fence-outcomes.js';
import { declaredStandby } from './declaration.js';
import { decideHqPriorityCandidate, HQ_PRIORITY, type HqHostObservation, type HqPriorityHost } from './arbiter.contract.js';
// CLI-LAZY-IMPORT — promote.ts reaches the graph runner web; only the arbiter's promotion branch calls it. A plain lease read
// (the board fence on every checklist write) must not load it — require at the call sites.
const promote = () => require('./promote.js') as typeof import('./promote.js');
import type { HqOpRequestWriter, PromoteResult } from './promote.js';
import type { HqServiceController, HqServiceReconcileResult } from './transfer.js';
// CLI-LAZY-IMPORT — transfer.ts (service start/stop on a lease move) reaches fence-audit → promote → the graph runner web.
// A lease read never reconciles services — require it where the lease actually moves.
const transfer = () => require('./transfer.js') as typeof import('./transfer.js');
import {
  DEFAULT_TTL_SECONDS, LOCAL_LEASE_CACHE_SECONDS, decideAcquire, decideArbiterCheck, decideFence, decideRelease, decideRenew, defaultSshRunner,
  fileLeaseStore, leaseExpired, leaseReadScript, parseLease, parseLeaseSnapshot, probeReachable, recordView, serializeLease, serializeLocalLeaseCache, sshLeaseStore, sshReachable, localShellRunner,
  type HostProbe, type LeaseRecord, type LeaseStore, type LocalHqState, type SshRunner,
} from './lease.js';

export const FENCE_ROLES: readonly HqFenceRole[] = ['telegram-poller', 'cron', 'seat-loop', 'release-run', 'conatus', 'git-push', 'ledger-cli'];

export function registerHqReturnCommand(
  hqCmd: Command,
  devices?: import('./return-pointers-live.js').ReturnDevices,
  report = (receipt: import('./return-pointers.js').HqReturnReceipt) => {
    console.log([...receipt.lines, receipt.ok ? 'PASS' : 'FAIL'].join('\n'));
    if (!receipt.ok) process.exitCode = 1;
  },
): void {
  hqCmd.command('return-pointers').description('Verify or repair HQ pointers after a lease handback')
    .option('--previous <host>', 'Previous HQ from the handback record')
    .option('--peer <hosts...>', 'Required ELS peer names from federation')
    .option('--hand-space <name>', 'Remote hand workspace from federation')
    .option('--remote-config <path>', 'Mounted remote host config.json (default config.json hq.remoteConfig)')
    .option('--apply', 'Write the four settings before collecting the readback')
    .action(async (opts: { previous?: string; peer?: string[]; handSpace?: string; remoteConfig?: string; apply?: boolean }) => {
      try {
        const { runHqReturnCommand } = await import('./return-pointers-live.js');
        const receipt = await runHqReturnCommand(opts, devices ?? {
          configDir: getElanousConfigDir(), stateRoot: elanousStateRoot(),
          leaseHeld: () => hqFenceDecision('ledger-cli').run,
          readLease: () => readHqLease(),
          recent: () => arbiterTransferEvents(resolve().arbiter).recent(),
        });
        report(receipt);
      } catch {
        report({ ok: false, lines: ['HQ return settings are unavailable'] });
      }
    });
}

/** Register only the read-only move inventory; keep it outside lease/fence mutation flows. */
export function registerHqMovePlanCommand(hqCmd: Command): void {
  hqCmd.command('move-plan').description('현재 호스트의 작업·launchd 및 대상 호스트 파일을 조회(읽기 전용)')
    .requiredOption('--to <host>', '이동 대상 호스트')
    .option('--json', 'JSON 출력')
    .action(async (opts: { to: string; json?: boolean }) => {
      try {
        const { hqMovePlan, formatMovePlan } = await import('./move-plan.js');
        const result = hqMovePlan(opts.to);
        if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
        else console.log(formatMovePlan(result));
      } catch (error) { console.error(`hq move-plan: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
    });
  hqCmd.command('repo-maintenance').description('HQ bare 미러 만료 ref dry-run 계획 · 비파괴 메타데이터 정리 (기본 dry-run)')
    .option('--root <dir>', 'HQ 폴더 (기본 ~/elanous-hq)')
    .option('--dry-run', '변경 없이 계측 (기본)')
    .option('--apply', 'ref 삭제 없이 pack/ref 메타데이터만 저우선 정리')
    .option('--expire-refs', '24시간·보호 근거가 확인된 ref만 삭제 (--apply 필수, 기본 꺼짐)')
    .option('--json', 'JSON 출력')
    .action(async (opts: { root?: string; dryRun?: boolean; apply?: boolean; expireRefs?: boolean; json?: boolean }) => {
      try {
        if (opts.dryRun && (opts.apply || opts.expireRefs)) throw new Error('--dry-run cannot be combined with --apply or --expire-refs');
        const { maintainHqRepo, REF_EXPIRY_CONCURRENCY_WARNING } = await import('./repo-maintenance.js');
        if (opts.expireRefs) console.error('WARNING: ' + REF_EXPIRY_CONCURRENCY_WARNING);
        const result = maintainHqRepo(opts);
        if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
        else {
          const candidates = result.refExpiryPlan.candidates.map(({ ref, reason }) => ref + ':' + reason).join(',') || 'none';
          console.log('hq repo-maintenance: ' + result.outcome + ' ' + result.repo + '\nrefs ' + result.before.refs + '→' + result.after.refs + ', packs ' + result.before.packs + '→' + result.after.packs + ', fetch ' + result.before.fetchMs + '→' + result.after.fetchMs + ' ms\nexpiry candidates=' + result.refExpiryPlan.candidates.length + ' [' + candidates + '] protected=' + result.refExpiryPlan.protectedRefs.length + ' warnings=' + (result.refExpiryPlan.warnings.join(',') || 'none') + '\nref deletions=' + result.maintenance.deletedRefs.length + ' [' + result.maintenance.deletedRefs.join(',') + '] expiry-applied=' + result.refExpiryPlan.applied);
        }
        if (result.capAlerts.length) {
          for (const alert of result.capAlerts) console.error('CAP ALERT: ' + alert.metric + ' ' + alert.observed + ' > ' + alert.limit);
          process.exitCode = 2;
        }
      } catch (error) { console.error(`hq repo-maintenance: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
    });
  registerHqReturnCommand(hqCmd);
  hqCmd.command('move').description('본부 이사 그래프 실행 (A0~A3 승격 · R 복귀 · 기본 --dry-run · 실패 시 자동 되돌림)')
    .requiredOption('--to <host>', '이동 대상 호스트')
    .option('--direction <dir>', 'promote | handback', 'promote')
    .option('--dry-run', '변경 없이 전 노드 점검 및 영수 기록 (기본)')
    .option('--apply', '실제 본부 이사 그래프 실행')
    .option('--resume <runId>', '중단된 그래프 실행 재개')
    .option('--json', 'JSON 출력')
    .action(async (opts: { to: string; direction?: string; dryRun?: boolean; apply?: boolean; resume?: string; json?: boolean }) => {
      try {
        if (opts.dryRun && opts.apply) throw new Error('--dry-run cannot be combined with --apply');
        if (opts.direction && opts.direction !== 'promote' && opts.direction !== 'handback') {
          throw new Error('--direction must be promote or handback');
        }
        const { runHqMoveGraph, formatHqMoveResult } = await import('./promote.js');
        const result = await runHqMoveGraph({
          to: opts.to,
          direction: (opts.direction as 'promote' | 'handback') ?? 'promote',
          dryRun: opts.dryRun ? true : !opts.apply,
          ...(opts.apply ? { apply: true } : {}),
          ...(opts.resume ? { resumeRunId: opts.resume } : {}),
        });
        if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
        else console.log(formatHqMoveResult(result));
        if (!result.ok) process.exitCode = 1;
      } catch (error) { console.error(`hq move: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
    });
  hqCmd.command('move-handback').description('본부 복귀 그래프(graphs/hq/move-handback.yaml) — 노드별 영수 · 실패마다 부검·결정 간선 · 기본 --dry-run')
    .requiredOption('--input <file>', '실행 입력 JSON(input · commands · 운영 값은 seat-state 에)')
    .option('--dry-run', '읽기만 · 바꾸는 노드는 «할 일» 영수 (기본)')
    .option('--apply', '실제 복귀(👑 카드 노드가 서명을 기다린다)')
    .option('--resume <runId>', '중단된 실행 재개')
    .option('--from-node <nodeId>', '--resume 과 함께: 이 노드부터 다시')
    .option('--runs-root <dir>', '영수·런 상태 폴더 (기본 <instance>/hq-move-runs/handback)')
    .option('--json', 'JSON 출력')
    .action(async (opts: { input: string; dryRun?: boolean; apply?: boolean; resume?: string; fromNode?: string; runsRoot?: string; json?: boolean }) => {
      try {
        if (opts.dryRun && opts.apply) throw new Error('--dry-run cannot be combined with --apply');
        const { runHqHandbackGraph, formatHandbackResult } = await import('./move-handback.js');
        const { loadHandbackRunFile, liveHandbackPorts } = await import('./move-handback-live.js');
        const { effectiveInstanceRoot } = await import('../instance/resolve.js');
        const file = loadHandbackRunFile(opts.input);
        const result = await runHqHandbackGraph({
          input: file.input,
          ports: liveHandbackPorts(file),
          runsRoot: opts.runsRoot ?? join(effectiveInstanceRoot(), 'hq-move-runs', 'handback'),
          dryRun: !opts.apply,
          ...(opts.resume ? { resumeRunId: opts.resume } : {}),
          ...(opts.fromNode ? { fromNodeId: opts.fromNode } : {}),
        });
        if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
        else console.log(formatHandbackResult(result));
        if (!result.ok && result.terminal !== 'stayed') process.exitCode = 1;
      } catch (error) { console.error(`hq move-handback: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
    });
  hqCmd.command('maint-event').description('hq.unhealthy 이벤트 기반 HQ 이사→정비→복귀 그래프 실행 (기본 --dry-run · 사람 명령 0 · 점검표 영수)')
    .option('--from-trigger', 'trigger-events.jsonl 의 최신 hq.unhealthy 이벤트를 읽어 실행')
    .option('--state-root <dir>', '상태 루트 경로 (기본 ELANOUS_GRAPH_CONTEXT 또는 인스턴스 루트)')
    .option('--host <host>', '대상 본부 호스트')
    .option('--marker <marker>', '이벤트 표식 (예: maint-drill)')
    .option('--primary-probe-failed', '주 본부 프로브 실패 표시')
    .option('--peer-detected', '대기 호스트 이중 감지 표시')
    .option('--arbiter-confirms <n>', '중재자 연속 확인 횟수')
    .option('--reason <text>', '이벤트 사유')
    .option('--dry-run', '변경 없이 전 노드 점검 및 영수 기록 (기본)')
    .option('--apply', '실제 A3 승격·정비·복귀 실행')
    .option('--json', 'JSON 출력')
    .action(async (opts: {
      fromTrigger?: boolean; stateRoot?: string; host?: string; marker?: string;
      primaryProbeFailed?: boolean; peerDetected?: boolean; arbiterConfirms?: string; reason?: string;
      dryRun?: boolean; apply?: boolean; json?: boolean;
    }) => {
      try {
        if (opts.dryRun && opts.apply) throw new Error('--dry-run cannot be combined with --apply');
        const arbiterConfirmedCount = opts.arbiterConfirms !== undefined ? Number(opts.arbiterConfirms) : undefined;
        if (arbiterConfirmedCount !== undefined && (!Number.isFinite(arbiterConfirmedCount) || arbiterConfirmedCount < 0)) {
          throw new Error('--arbiter-confirms must be a non-negative integer');
        }
        const { runHqMaintEventFromTriggerContext, formatHqMaintEventResult } = await import('./maint-event-trigger.js');
        const hasOverride = Boolean(opts.host || opts.marker || opts.primaryProbeFailed || opts.peerDetected || arbiterConfirmedCount !== undefined || opts.reason);
        const result = await runHqMaintEventFromTriggerContext({
          ...(opts.fromTrigger ? { fromTrigger: true } : {}),
          ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}),
          ...(opts.dryRun ? { dryRun: true } : {}),
          ...(opts.apply ? { apply: true } : {}),
          ...(hasOverride ? {
            eventOverride: {
              ...(opts.host ? { host: opts.host } : {}),
              ...(opts.marker ? { marker: opts.marker } : {}),
              ...(opts.primaryProbeFailed ? { primaryProbeFailed: true } : {}),
              ...(opts.peerDetected ? { peerDetected: true } : {}),
              ...(arbiterConfirmedCount !== undefined ? { arbiterConfirmedCount } : {}),
              ...(opts.reason ? { reason: opts.reason } : {}),
            },
          } : {}),
        });
        if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
        else console.log(formatHqMaintEventResult(result));
        if (!result.ok && !result.ignored) process.exitCode = 1;
      } catch (error) { console.error(`hq maint-event: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
    });
}

export interface HqDeps {
  config?: HqConfig;
  store?: LeaseStore;
  ssh?: SshRunner;
  /** Holder/standby views and the arbiter's check use this tailnet probe — never ssh (OP 10-04 09:04). */
  probe?: HostProbe;
  localPath?: string;
  /** Per-role streak files of wrapped-run rc (LOOPCHECK-FENCE · default next to localPath). */
  outcomeDir?: string;
  /** Host-local identity, deliberately outside the replicated config/state directory. */
  hostPath?: string;
  /** Seen-generation marker (default hq.seenGenerationFile · ~/.elanous-hq/seen-generation). */
  seenPath?: string;
  now?: () => number;
  log?: typeof debug.log;
  /** Injection points for the OP seat request and the promotion runbook; production uses durable defaults. */
  opRequest?: HqOpRequestWriter;
  /** Emergency partial promotion, run by the new holder's own heartbeat (default: the runbook on this machine, mirror age = RPO). */
  promote?: (host: string, apply: boolean) => PromoteResult;
  /** Host-local «partial promotion attempted for generation N» markers (default ~/.elanous-hq). */
  promotionMarkerDir?: string;
  /** Federation state universe (the same root used by federation up). */
  stateRoot?: string;
  /** Inject dated host observations for a deterministic arbiter drill. Production probes each host. */
  priorityObservations?: (now: number) => Partial<Record<HqPriorityHost, HqHostObservation>>;
  /** HQ-LEASE-DRIVES-SERVICES: optional launchd service controller driven by lease acquire/release/heartbeat. */
  serviceController?: HqServiceController;
}

interface Resolved { me: string; arbiter: string; standby: string; ttl: number; failOpen: Set<HqFenceRole>; store: LeaseStore; ssh: SshRunner; probe: HostProbe; localPath: string; seenPath: string; now: () => number; log: typeof debug.log }
const defaultHostPath = () => join(homedir(), '.elanous-hq', 'host');

function readHost(path: string): string | undefined {
  try {
    lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const text = readFileSync(path, 'utf8');
  const name = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (!name || name !== name.trim() || /[\r\n]/.test(name)) {
    throw new Error(`hq host: invalid host file: ${path}`);
  }
  return name;
}

/** This machine's HQ name: the host-local identity file, then hq.hostName, then the OS hostname (same order the lease uses). */
export function hqLocalHostName(deps: Pick<HqDeps, 'config' | 'hostPath'> = {}): string {
  const config = deps.config ?? getUserConfig().hq ?? {};
  return readHost(deps.hostPath ?? defaultHostPath()) ?? config.hostName ?? hostname().replace(/\.local$/, '');
}

/** Set this machine's identity outside the replicable config.json and HQ state universe. */
export function hqHostSet(name: string, path = defaultHostPath()): string {
  if (!name || name !== name.trim() || /[\r\n]/.test(name)) throw new Error('hq host set: name must be one nonempty line without surrounding whitespace');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tempDir = mkdtempSync(`${path}.`);
  try {
    chmodSync(tempDir, 0o700);
    const tmp = join(tempDir, 'host');
    writeFileSync(tmp, `${name}\n`, { flag: 'wx', mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  return path;
}

function resolve(deps: HqDeps = {}): Resolved {
  const config = deps.config ?? getUserConfig().hq ?? {};
  const ssh = deps.ssh ?? defaultSshRunner;
  const arbiter = config.arbiter ?? 'gcp-dream';
  const local = readHost(deps.hostPath ?? defaultHostPath());
  const me = hqLocalHostName({ ...deps, config });
  const log = deps.log ?? debug.log.bind(debug);
  if (local && config.hostName && local !== config.hostName) {
    try { log('hq.lease', 'hostname-mismatch', { local, config: config.hostName }); } catch { /* observation is fail-soft */ }
  }
  return {
    me,
    arbiter,
    // CLOUD-HQ-FORMAL: the configured standby, else the federation.yaml declaration — never a host literal ('' = none declared).
    standby: config.standby ?? declaredStandby() ?? '',
    ttl: config.ttlSeconds ?? DEFAULT_TTL_SECONDS,
    failOpen: new Set(config.failOpenRoles ?? []),
    store: deps.store ?? sshLeaseStore(arbiter, arbiter === 'local' ? localShellRunner : ssh),
    ssh,
    probe: deps.probe ?? tailnetProbe(config),
    localPath: deps.localPath ?? join(getElanousConfigDir(), 'hq', 'local.json'),
    seenPath: deps.seenPath ?? (deps.localPath && !config.seenGenerationFile ? `${deps.localPath}.seen-generation` : hqSeenGenerationPath(config)),
    now: deps.now ?? (() => Math.floor(Date.now() / 1000)),
    log,
  };
}

/** MagicDNS suffix from `tailscale status --json` (cached per process). */
let dnsSuffix: string | null | undefined;
function magicDnsSuffix(bin: string): string | undefined {
  if (dnsSuffix !== undefined) return dnsSuffix ?? undefined;
  const r = spawnTailnetStatus({ binary: bin });
  try { dnsSuffix = (JSON.parse(r.stdout || '{}') as { MagicDNSSuffix?: string }).MagicDNSSuffix?.replace(/\.$/, '') || null; } catch { dnsSuffix = null; }
  return dnsSuffix ?? undefined;
}

/** Health URL of a remote host's nexus over the tailnet — its `tailscale serve` TLS mapping of the default nexus port
 *  (resolveDaemonEndpoint only knows this machine's daemon; the arbiter probes another host). */
export function healthUrlFor(host: string, config: HqConfig, suffix: () => string | undefined): string | undefined {
  const pinned = config.healthUrls?.[host];
  if (pinned) return pinned;
  const domain = config.tailnetDomain ?? suffix();
  return domain ? `https://${host}.${domain}:${DEFAULT_NEXUS_HTTP_PORT}/v1/health` : undefined;
}

/** Default probe: `tailscale ping -c 1` ⊕ curl of the nexus health (200 only). Both are tailnet-only, no ssh. */
export function tailnetProbe(config: HqConfig): HostProbe {
  const bin = config.tailscaleBin ?? 'tailscale';
  const timeout = config.probeTimeoutSeconds ?? 5;
  return {
    ping(host) {
      const r = spawnSync(bin, ['ping', '-c', '1', '--timeout', `${timeout}s`, host], { encoding: 'utf8', timeout: (timeout + 5) * 1000 });
      return r.status === 0 && /\bpong\b/.test(r.stdout ?? '');
    },
    health(host) {
      const url = healthUrlFor(host, config, () => magicDnsSuffix(bin));
      if (!url) return false;
      const r = spawnSync('curl', ['-s', '-o', '/dev/null', '-m', String(timeout), '-w', '%{http_code}', url], { encoding: 'utf8', timeout: (timeout + 5) * 1000 });
      return (r.stdout ?? '').trim() === '200';
    },
  };
}

export function readLocal(path: string): LocalHqState {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as LocalHqState : {}; } catch { return {}; }
}
function writeLocal(path: string, state: LocalHqState): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

/** FENCE-LIGHT host-local hint (`<config>/hq/lease-cache`), not authority: only a successful holder renewal writes it. */
const leaseCachePath = (r: Resolved): string => join(dirname(r.localPath), 'lease-cache');
function dropHeartbeatCache(r: Resolved): void {
  try { rmSync(leaseCachePath(r), { force: true }); }
  catch (error) { observe(r, 'hq.lease', 'cache-invalidate-failed', { error: String(error).slice(0, 200) }); }
}
function writeHeartbeatCache(r: Resolved, record: LeaseRecord): void {
  const path = leaseCachePath(r);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const confirmedAt = r.now();
    const expiresAt = Math.min(confirmedAt + LOCAL_LEASE_CACHE_SECONDS, record.renewedAt + record.ttlSeconds);
    if (expiresAt <= confirmedAt) return;
    const tempDir = mkdtempSync(`${path}.`);
    try {
      const tmp = join(tempDir, 'cache');
      writeFileSync(tmp, serializeLocalLeaseCache({ holder: record.holder, generation: record.generation, expiresAt, host: r.me, machine: hostname().replace(/\.local$/, ''), confirmedAt }), { mode: 0o600 });
      renameSync(tmp, path);
    } finally { rmSync(tempDir, { recursive: true, force: true }); }
  } catch (error) {
    observe(r, 'hq.lease', 'cache-write-failed', { error: String(error).slice(0, 200) });
  }
}

/** Highest lease generation this host ever observed (null = never). */
/** The seen-generation marker this host keeps (hq.seenGenerationFile · default ~/.elanous-hq/seen-generation). */
export function hqSeenGenerationPath(config: Pick<HqConfig, 'seenGenerationFile'>): string {
  return config.seenGenerationFile ?? join(homedir(), '.elanous-hq', 'seen-generation');
}

export function readSeenGeneration(path: string): number | null {
  try {
    if (!existsSync(path)) return null;
    const n = Number(readFileSync(path, 'utf8').trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  } catch { return null; }
}
/** Keep the max generation seen (atomic · 600). Fail-soft: a lost write never blocks the lease operation. */
function noteSeen(r: Resolved, record: LeaseRecord | null | undefined): void {
  if (!record || !Number.isSafeInteger(record.generation) || record.generation < 1) return;
  try {
    const prev = readSeenGeneration(r.seenPath);
    if (prev !== null && prev >= record.generation) return;
    mkdirSync(dirname(r.seenPath), { recursive: true, mode: 0o700 });
    const tmp = `${r.seenPath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${record.generation}\n`, { mode: 0o600 });
    renameSync(tmp, r.seenPath);
  } catch (error) { observe(r, 'hq.lease', 'seen-write-failed', { error: String(error).slice(0, 200) }); }
}

/** `elanous hq seen` — wrappers use «never seen» (exit 3) to allow the pre-drill default-source path only. */
export function hqSeen(deps: HqDeps = {}): { seen: boolean; generation: number | null; path: string } {
  const r = resolve(deps);
  const generation = readSeenGeneration(r.seenPath);
  return { seen: generation !== null, generation, path: r.seenPath };
}

function observe(r: Resolved, category: 'hq.lease' | 'hq.fence', event: string, data: Record<string, unknown>): void {
  try { r.log(category, event, { host: r.me, ...data }); } catch { /* observation is fail-soft */ }
}

/** Read → decide → CAS, retried on a lost race (two hosts racing cannot both win: only one CAS sees the old bytes). */
function mutate(r: Resolved, decide: (record: LeaseRecord | null, now: number) => { ok: true; next: LeaseRecord } | { ok: false; reason: string }):
  { ok: true; record: LeaseRecord } | { ok: false; reason: string; record: LeaseRecord | null } {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { now, raw } = r.store.read();
    const record = parseLease(raw);
    const decided = decide(record, now);
    if (!decided.ok) return { ok: false, reason: decided.reason, record };
    if (r.store.cas(raw, serializeLease(decided.next))) return { ok: true, record: decided.next };
  }
  return { ok: false, reason: 'lost the race five times', record: null };
}

/** Snapshot for read-only consumers: never advances the seen-generation marker or CASes the arbiter. */
export function readHqLease(deps: HqDeps = {}) {
  const { store } = resolve(deps);
  const { now, raw } = store.read();
  const record = parseLease(raw);
  return { record, ageSeconds: record ? now - record.renewedAt : null, expired: record ? leaseExpired(record, now) : null };
}

/** The generation of this HQ as the arbiter records it now · null = the lease is not ours, has ended, or cannot be read. */
export function ownHqGeneration(deps: HqDeps = {}): number | null {
  try {
    const { record, expired } = readHqLease(deps);
    return record && expired === false && record.holder === resolve(deps).me && Number.isSafeInteger(record.generation) && record.generation > 0 ? record.generation : null;
  } catch { return null; }
}

/** The generation this machine last held the lease with, from its own copy · null = it is not the holder there. No arbiter is asked. */
export function heldHqGeneration(deps: HqDeps = {}): number | null {
  const r = resolve(deps), local = readLocal(r.localPath);
  return local.holder === r.me && typeof local.generation === 'number' && Number.isSafeInteger(local.generation) ? local.generation : null;
}

/** Same configured arbiter as the lease reader, without a lease round trip. */
export function hqArbiterHost(): string { return resolve().arbiter; }

/** Read the lease and an optional home-relative file in one authoritative arbiter request. */
export function readHqLeaseWithFile(path: string, deps: HqDeps = {}) {
  const { arbiter, ssh } = resolve(deps);
  const { now, raw, text } = sshLeaseStore(arbiter, arbiter === 'local' ? localShellRunner : ssh).readWithFile(path);
  const record = parseLease(raw);
  return {
    record,
    ageSeconds: record ? now - record.renewedAt : null,
    expired: record ? leaseExpired(record, now) : null,
    text,
    checkedAt: now * 1000,
  };
}

export type LeaseAction = 'acquire' | 'renew' | 'status' | 'release';
export function hqLease(action: LeaseAction, deps: HqDeps = {}, opts: { host?: string; expectedHolder?: string; expectedGeneration?: number } = {}) {
  const r0 = resolve(deps);
  const r = opts.host ? { ...r0, me: opts.host } : r0;
  if (action === 'status') {
    const { now, raw } = r.store.read();
    const record = parseLease(raw);
    noteSeen(r, record);
    return { ok: true as const, action, record, ageSeconds: record ? now - record.renewedAt : null, expired: record ? leaseExpired(record, now) : null };
  }
  if (action === 'release' && ((opts.expectedHolder === undefined) !== (opts.expectedGeneration === undefined)
    || (opts.expectedGeneration !== undefined && (!Number.isSafeInteger(opts.expectedGeneration) || opts.expectedGeneration < 1))
    || (opts.expectedHolder !== undefined && !opts.expectedHolder)))
    throw new Error('hq lease release: expected holder and positive generation must be supplied together');
  const local = readLocal(r.localPath);
  const expected = opts.expectedHolder !== undefined && opts.expectedGeneration !== undefined
    ? { holder: opts.expectedHolder, generation: opts.expectedGeneration } : undefined;
  const result = mutate(r, (record, now) => action === 'acquire' ? decideAcquire(record, r.me, now, r.ttl)
    : action === 'renew' ? decideRenew(record, r.me, local.generation, now) : decideRelease(record, r.me, expected));
  noteSeen(r, result.record);
  if (result.ok) dropHeartbeatCache(r);
  if (result.ok && action !== 'release') writeLocal(r.localPath, { holder: result.record.holder, generation: result.record.generation, confirmedAt: r.now(), ttlSeconds: result.record.ttlSeconds });
  if (result.ok && action === 'release') writeLocal(r.localPath, { ...local, holder: undefined, confirmedAt: undefined });
  observe(r, 'hq.lease', result.ok ? (action === 'acquire' ? 'acquired' : action === 'renew' ? 'renewed' : 'released') : `${action}-refused`,
    result.ok ? { generation: result.record.generation } : { reason: result.reason });
  let services: HqServiceReconcileResult | undefined;
  if (result.ok && deps.serviceController) {
    services = transfer().reconcileHqLeaseServices({
      host: r.me,
      hostNames: [r.me],
      lease: action === 'release' ? null : result.record,
      now: r.now(),
      controller: deps.serviceController,
    });
    observe(r, 'hq.lease', services.ok ? 'services-reconciled' : 'services-reconcile-failed', {
      action, holdsLease: services.holdsLease, generation: services.generation, measurement: services.measurement,
    });
  }
  return { action, ...result, ...(services ? { services } : {}) };
}

/**
 * Heartbeat (every 10 min on the HQ and its standby). Holder → renew at the arbiter, or (arbiter down) confirm quorum through the standby.
 * Non-holder → report its view of the holder to the arbiter (rule ②) and adopt a generation the arbiter granted it.
 */
export function hqHeartbeat(deps: HqDeps = {}) {
  const r = resolve(deps);
  const local = readLocal(r.localPath);
  // Never extend a prior positive hint through an unreachable/refused heartbeat.
  dropHeartbeatCache(r);
  let read: { now: number; raw: string | null };
  try { read = r.store.read(); } catch (error) {
    const standbyUp = local.holder === r.me && r.standby !== '' ? sshReachable(r.standby, r.ssh) : false;
    if (local.holder === r.me && standbyUp) writeLocal(r.localPath, { ...local, confirmedAt: r.now() });
    const outcome = local.holder === r.me ? (standbyUp ? ('quorum-standby' as const) : ('arbiter-unreachable' as const)) : ('arbiter-unreachable' as const);
    observe(r, 'hq.lease', outcome, { error: String(error).slice(0, 200), standbyReachable: standbyUp });
    return { outcome };
  }
  const record = parseLease(read.raw);
  noteSeen(r, record);
  const reconcileServices = (leaseForServices: LeaseRecord | null, nowSec: number): HqServiceReconcileResult | undefined => {
    if (!deps.serviceController) return undefined;
    const synced = transfer().reconcileHqLeaseServices({
      host: r.me,
      hostNames: [r.me],
      lease: leaseForServices,
      now: nowSec,
      controller: deps.serviceController,
    });
    observe(r, 'hq.lease', synced.ok ? 'services-reconciled' : 'services-reconcile-failed', {
      holdsLease: synced.holdsLease, generation: synced.generation, measurement: synced.measurement,
    });
    return synced;
  };
  if (!record) {
    const services = reconcileServices(null, read.now);
    observe(r, 'hq.lease', 'no-lease', { seenGeneration: readSeenGeneration(r.seenPath) });
    return { outcome: 'no-lease' as const, ...(services ? { services } : {}) };
  }
  if (record.holder === r.me) {
    // The record names me as holder: a generation the arbiter granted me (promotion) is adopted, never refused.
    const renewed = mutate(r, (current, now) => decideRenew(current, r.me, Math.max(local.generation ?? 0, current?.generation ?? 0), now));
    if (renewed.ok && (local.generation ?? 0) < renewed.record.generation) observe(r, 'hq.lease', 'generation-adopted', { from: local.generation ?? null, to: renewed.record.generation });
    if (renewed.ok) {
      noteSeen(r, renewed.record);
      writeLocal(r.localPath, { holder: r.me, generation: renewed.record.generation, confirmedAt: r.now(), ttlSeconds: renewed.record.ttlSeconds });
      if (record.renewedAt !== 0 && !leaseExpired(renewed.record, r.now())) writeHeartbeatCache(r, renewed.record);
      observe(r, 'hq.lease', 'renewed', { generation: renewed.record.generation });
      const stateRoot = deps.stateRoot ?? effectiveInstanceRoot();
      // A handback to the former holder supersedes only the identified older switch.
      if (!renewed.record.promotedFrom) {
        try {
          const path = partialPromotionStatePath(stateRoot);
          const scope = JSON.parse(readFileSync(path, 'utf8'));
          if (scope.active === true && scope.formerPrimaryHost === r.me && Number.isSafeInteger(scope.generation) && scope.generation < renewed.record.generation) rmSync(path);
        } catch { /* missing or damaged scope remains fail-closed */ }
      }
      const partial = renewed.record.promotedFrom ? emergencyPartialPromotion(r, deps, renewed.record.promotedFrom, renewed.record.generation) : undefined;
      // Never start lease services when the partial runbook could not establish its safety scope.
      const services = partial && !partial.ok ? undefined : reconcileServices(renewed.record, read.now);
      return { outcome: 'renewed' as const, generation: renewed.record.generation, ...(partial ? { partialPromotion: partial } : {}), ...(services ? { services } : {}) };
    }
    const services = reconcileServices(null, read.now);
    observe(r, 'hq.lease', 'renew-refused', { reason: renewed.reason });
    return { outcome: 'renew-refused' as const, reason: renewed.reason, ...(services ? { services } : {}) };
  }
  // Not the holder: report the view, keep the granted generation, stay standby.
  const seen = probeReachable(record.holder, r.probe);
  const reachable = seen.reachable;
  // FENCE-LIGHT: a standby never writes the cache (the shell fence only fast-paths a fresh «this host holds» line).
  mutate(r, (current) => current ? { ok: true, next: recordView(current, r.me, reachable, read.now) } : { ok: false, reason: 'no lease' });
  if (leaseExpired(record, read.now)) observe(r, 'hq.lease', 'expired-seen', { holder: record.holder, generation: record.generation });
  writeLocal(r.localPath, { holder: record.holder, generation: record.generation, ttlSeconds: record.ttlSeconds });
  const services = reconcileServices(record, read.now);
  observe(r, 'hq.lease', 'standby', { holder: record.holder, generation: record.generation, holderReachable: reachable, ping: seen.ping, health: seen.health });
  return { outcome: 'standby' as const, holder: record.holder, holderReachable: reachable, ...(services ? { services } : {}) };
}

/**
 * Arbiter check (cron on gcp-dream every 10 min, next to the file): probe the holder over the tailnet
 * (`tailscale ping` ⊕ nexus health · no ssh into home machines); propose to OP by default.
 */
export function hqArbiterCheck(deps: HqDeps & { leasePath?: string; events?: HqTransferEvents } = {}) {
  const r0 = resolve(deps);
  const r = deps.store ? r0 : { ...r0, store: fileLeaseStore(deps.leasePath ?? join(process.env.HOME ?? '', '.elanous-hq', 'lease.json')) };
  let outcome: { promoted: boolean; streak: number; holder?: string; generation?: number; ping?: boolean; health?: boolean; runbookFailed?: string } = { promoted: false, streak: 0 };
  let proposal: { holder: string; generation: number; streak: number; standby: string } | undefined;
  const config = deps.config ?? getUserConfig().hq ?? {};
  const threshold = config.autoPromote?.streak ?? 3;
  // CEO 12-01: emergency partial promotion is the default (opt out with autoPromote.enabled=false) — dual detection only.
  const autoPromote = config.autoPromote?.enabled !== false;
  let leaseMoved: { from: string; to: string; generation: number; at: string } | undefined;
  const result = mutate(r, (record, now) => {
    leaseMoved = undefined;
    if (!record) return { ok: false, reason: 'no lease' };
    let seen: { reachable: boolean; ping?: boolean; health?: boolean };
    // The existing two-host lease fixtures retain their configured standby. The three-host
    // office policy applies only to a lease whose holder belongs to that office.
    let standby = r.standby;
    // CLOUD-HQ-FORMAL: no declared standby → nothing to promote to (never a guessed office host).
    let eligible = standby !== '';
    if (HQ_PRIORITY.includes(record.holder as HqPriorityHost)) {
      const observations = deps.priorityObservations?.(now) ?? Object.fromEntries(
        HQ_PRIORITY.map((host) => [host, { reachable: probeReachable(host, r.probe).reachable, at: now }]),
      ) as Record<HqPriorityHost, HqHostObservation>;
      const priority = decideHqPriorityCandidate({ now, observations });
      const holderView = observations[record.holder as HqPriorityHost];
      const holderReachable = holderView && Number.isFinite(holderView.at) && holderView.at <= now
        && now - holderView.at <= 1500 && typeof holderView.reachable === 'boolean'
        ? holderView.reachable : undefined;
      // Promotion and candidate selection must use the same observation snapshot.
      // An unknown holder is held, never counted as a failed probe.
      seen = { reachable: holderReachable !== false };
      eligible = holderReachable === false && priority.kind === 'candidate' && priority.host !== record.holder;
      if (priority.kind === 'candidate') standby = priority.host;
      try { r.log('hq.arbiter', 'priority-decision', { kind: priority.kind, holder: record.holder,
        candidate: priority.kind === 'candidate' ? priority.host : null,
        unknownHost: priority.kind === 'unknown' ? priority.host : null }); } catch { /* observation is fail-soft */ }
    } else seen = probeReachable(record.holder, r.probe);
    const checked = decideArbiterCheck(record, { arbiter: r.me, standby: eligible ? standby : record.holder, arbiterReachesHolder: seen.reachable, now,
      promote: autoPromote, promoteAfterChecks: threshold });
    proposal = !autoPromote && eligible && !seen.reachable && record.holder !== standby && checked.streak >= threshold
      ? { holder: record.holder, generation: record.generation, streak: checked.streak, standby } : undefined;
    // promoteHq's own precondition is «lease holder = target», so the lease moves first and the runbook follows.
    if (checked.promoted) leaseMoved = { from: record.holder, to: checked.next.holder, generation: checked.next.generation, at: new Date(now * 1000).toISOString() };
    outcome = { promoted: false, streak: checked.streak, holder: checked.next.holder, generation: checked.next.generation, ping: seen.ping, health: seen.health };
    return { ok: true, next: checked.next };
  });
  const moved = leaseMoved as { from: string; to: string; generation: number; at: string } | undefined; // assigned inside the mutate callback
  if (result.ok && moved) {
    // The arbiter only moves the lease: it cannot ssh into home hosts (gcp-dream → msb1 host key refused · 12-01 실측).
    // The new holder's next heartbeat runs the partial promotion on itself (emergencyPartialPromotion).
    outcome = { ...outcome, promoted: true };
    try {
      const events = deps.events ?? (!deps.store && !deps.leasePath ? arbiterTransferEvents('local') : undefined);
      events?.append({ ...moved, actor: r.me, direction: 'promote', reason: 'Holder unreachable from both arbiter and standby' });
    } catch (error) {
      try { r.log('hq.arbiter', 'transfer-event-failed', { ...moved, error: String(error) }); } catch { /* fail-soft */ }
    }
    try { r.log('hq.arbiter', 'lease-moved', { ...moved, next: 'holder heartbeat runs partial promotion' }); } catch { /* observation is fail-soft */ }
  }
  const proposed = proposal as { holder: string; generation: number; streak: number; standby: string } | undefined;
  if (result.ok && proposed) {
    try { promote().proposeHqPromotion(proposed, { request: deps.opRequest, log: r.log }); }
    catch (error) { try { r.log('hq.arbiter', 'promote-proposal-failed', { ...proposed, error: String(error) }); } catch { /* observation is fail-soft */ } }
  }
  observe(r, 'hq.lease', outcome.promoted ? 'promoted' : 'arbiter-check', { ...outcome, ok: result.ok });
  return { ok: result.ok, ...outcome };
}

/**
 * HQ-AUTO-PARTIAL-PROMOTE (CEO 12-01): the arbiter moved the lease to this host after dual detection. Run the partial
 * runbook here once per generation (mirror → ~/.elanous-hqstate · nexus · steward rescue) — never seat tabs (full = OP).
 * One attempt per generation: a retry could copy the mirror over writes made since; a failure becomes one OP request.
 */
function emergencyPartialPromotion(r: Resolved, deps: HqDeps, from: string, generation: number): { ok: boolean; skipped?: string; failed?: string } {
  const dir = deps.promotionMarkerDir ?? join(homedir(), '.elanous-hq');
  const marker = join(dir, `partial-promotion-${generation}`);
  if (existsSync(marker)) {
    let state = '';
    try { state = readFileSync(marker, 'utf8'); } catch { /* unreadable = not proven promoted */ }
    return / promoted from=/.test(state) ? { ok: true, skipped: 'already promoted for this generation' }
      : { ok: false, skipped: 'attempted without success for this generation (OP request filed · no retry)' };
  }
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(marker, `${r.now()} attempting from=${from}\n`, { flag: 'wx', mode: 0o600 }); }
  catch (error) { return { ok: false, skipped: `marker unavailable: ${String(error).slice(0, 120)}` }; }
  let failed: string | undefined;
  try {
    const stateRoot = deps.stateRoot ?? effectiveInstanceRoot();
    // An approval for an older switch must not authorize this one, including legacy approvals without a generation.
    rmSync(fullPromotionApprovalPath(stateRoot), { force: true });
    writePartialPromotionScope(stateRoot, { formerPrimaryHost: from, generation });
  } catch (error) {
    failed = `partial promotion scope unavailable: ${String(error)}`;
  }
  try {
    if (failed !== undefined) throw new Error(failed);
    const result = (deps.promote ?? ((host: string, apply: boolean) => promote().promoteHq(host, apply, promote().localPromoteRunner(), { maxMirrorAgeSeconds: promote().mirrorAgeLimits((deps.config ?? getUserConfig().hq ?? {}).mirrorMaxAgeSeconds).emergency })))(r.me, true);
    if (!result.ok) failed = result.lines.filter((line) => line.status === 'failed').map((line) => `${line.step}: ${line.measurement}`).join(' · ') || 'runbook returned ok=false';
    else try { writeFileSync(marker, `${r.now()} promoted from=${from} ${result.lines.find((line) => line.step.startsWith('②'))?.measurement ?? ''}\n`, { mode: 0o600 }); } catch { /* the attempt marker already blocks a retry */ }
  } catch (error) { failed = String(error); }
  if (failed === undefined) { observe(r, 'hq.lease', 'promoted', { from, generation, mode: 'partial' }); return { ok: true }; }
  try { r.log('hq.arbiter', 'promote-runbook-failed', { from, to: r.me, generation, error: failed.slice(0, 300) }); } catch { /* fail-soft */ }
  try {
    (deps.opRequest ?? ((request) => promote().writeOpSeatRequest(request)))({
      key: `hq:promote-failed:${r.me}:${generation}`,
      text: `비상 부분 승격 실패 — 임대는 ${r.me}(세대 ${generation})에 있지만 서비스 이전이 끝나지 않았다: ${failed.slice(0, 400)}. OP 가 \`eln hq promote --to ${r.me}\` 로 확인한다.`,
    });
  } catch (error) { try { r.log('hq.arbiter', 'promote-request-failed', { to: r.me, generation, error: String(error) }); } catch { /* fail-soft */ } }
  return { ok: false, failed };
}

/** Standby's own generation, asked over ssh (rule ③ when the arbiter is down). */
function standbyGeneration(r: Resolved): number | undefined {
  return standbyGenerationOf(r.ssh(r.standby, STANDBY_STATE_SCRIPT).stdout);
}
const STANDBY_STATE_SCRIPT = 'cat "$HOME/.elanous/hq/local.json" 2>/dev/null || true';
function standbyGenerationOf(stdout: string): number | undefined {
  try { const g = (JSON.parse(stdout || '{}') as LocalHqState).generation; return typeof g === 'number' ? g : undefined; } catch { return undefined; }
}

export type FenceDecision = ReturnType<typeof decideFence>;
/** What was read, once: the arbiter's record and, when that could not be read, the standby. `askedAt` = this host's clock before the question. */
export interface FenceReading { readonly askedAt: number; readonly record: LeaseRecord | null | 'unreachable'; readonly standby?: { readonly up: boolean; readonly generation?: number } }

/** HQ-QUESTION-DOES-NOT-HOLD: in the server synchronous callers read the answer the server keeps (fence-answer.ts) and never start ssh. */
let fenceMemory: ((role: HqFenceRole) => FenceDecision) | null = null;
export function useFenceMemory(answer: (role: HqFenceRole) => FenceDecision): () => void {
  fenceMemory = answer;
  return () => { if (fenceMemory === answer) fenceMemory = null; };
}

const frozen = (r: Resolved, deps: HqDeps): boolean => hqWriteFrozen(deps.localPath ? dirname(dirname(deps.localPath)) : elanousStateRoot()) || hqWriteFrozen(dirname(dirname(r.localPath)));

/** The rule applied to a reading, with this moment's clock, local state and write freeze. `null` = there is no answer that may still be used. */
export const judgeFence = (role: HqFenceRole, reading: FenceReading | null, deps: HqDeps = {}, seen?: { waitedMs: number }): FenceDecision => judge(resolve(deps), role, reading, deps, seen);
function judge(r: Resolved, role: HqFenceRole, reading: FenceReading | null, deps: HqDeps, seen?: { waitedMs: number }): FenceDecision {
  const asked = seen ? { ...seen, ...(reading ? { answerAgeSec: r.now() - reading.askedAt } : {}) } : {};
  if (frozen(r, deps)) {
    dropHeartbeatCache(r);
    const reason = 'write-freeze' as const;
    observe(r, 'hq.fence', 'skipped', { role, reason, ...asked });
    return { run: false, reason };
  }
  if (!reading) {
    observe(r, 'hq.fence', 'skipped', { role, reason: 'no-answer', ...asked });
    return { run: false, reason: 'no-answer' };
  }
  const { record, standby } = reading, seenGeneration = readSeenGeneration(r.seenPath);
  const decided = decideFence({
    me: r.me, now: r.now(), local: readLocal(r.localPath), record,
    ...(standby ? { standbyReachable: standby.up, ...(standby.up ? { standbyGeneration: standby.generation } : {}) } : {}),
    failOpen: role !== 'ledger-cli' && r.failOpen.has(role),
    ...(seenGeneration !== null ? { seenGeneration } : {}),
  });
  // FENCE-LIGHT: any CLI «do not run» on this host retires a lingering fast-path hint at once.
  if (!decided.run) dropHeartbeatCache(r);
  observe(r, 'hq.fence', decided.run ? 'allowed' : 'skipped', { role, reason: decided.reason, holder: decided.holder, generation: decided.generation, ...asked });
  return decided;
}

/** What a reading leaves on this host, once: the highest generation seen, and the holder's own confirmation from the time given. */
function noteReading(r: Resolved, record: FenceReading['record'], run: boolean, confirmedAt: number): void {
  if (record !== 'unreachable') noteSeen(r, record);
  if (run && record !== 'unreachable' && record) writeLocal(r.localPath, { holder: r.me, generation: record.generation, confirmedAt, ttlSeconds: record.ttlSeconds });
}

/** The question itself, for a reader that does not hold the process (fence-answer.ts). */
export function fenceQuestion(deps: HqDeps = {}) {
  const r = resolve(deps);
  return {
    now: r.now, arbiter: r.arbiter, arbiterScript: leaseReadScript(),
    parse: (a: { status: number | null; stdout: string }): FenceReading['record'] => { if (a.status !== 0) return 'unreachable'; try { return parseLease(parseLeaseSnapshot(r.arbiter, a.stdout).raw); } catch { return 'unreachable'; } },
    /** A «this host holds it» ends with the lease it was read from, and when this host has written down another holder since. */
    stillStands: (record: FenceReading['record']): boolean => { if (record === 'unreachable' || record?.holder !== r.me) return true;
      const local = readLocal(r.localPath); return r.now() < record.renewedAt + record.ttlSeconds && (local.holder === undefined || local.holder === r.me); },
    /** Only the holder asks the standby, as before. */
    standby: readLocal(r.localPath).holder === r.me && r.standby !== '' ? r.standby : null, standbyScript: STANDBY_STATE_SCRIPT, generation: standbyGenerationOf,
    arrived(reading: FenceReading, ms: number): void {
      const { record } = reading, local = readLocal(r.localPath), decided = record === 'unreachable' ? null : decideFence({ me: r.me, now: r.now(), local, record });
      // The local file may be newer than this answer (a heartbeat meanwhile): never set its confirmation back.
      if (!frozen(r, deps)) noteReading(r, record, !!decided?.run && !(local.holder === r.me && (local.confirmedAt ?? 0) > reading.askedAt), reading.askedAt);
      observe(r, 'hq.fence', 'asked', { ms, arbiter: record === 'unreachable' ? 'unreachable' : 'read', ...(reading.standby ? { standbyUp: reading.standby.up } : {}) });
    },
  };
}

export function hqFenceDecision(role: HqFenceRole, deps: HqDeps = {}): FenceDecision {
  if (fenceMemory && !Object.keys(deps).length) return fenceMemory(role);
  const r = resolve(deps);
  if (frozen(r, deps)) return judge(r, role, null, deps);
  const local = readLocal(r.localPath), askedAt = r.now();
  let record: FenceReading['record'];
  try { record = parseLease(r.store.read().raw); } catch { record = 'unreachable'; }
  if (record !== 'unreachable') noteSeen(r, record);
  const up = record === 'unreachable' && local.holder === r.me && r.standby !== '' ? sshReachable(r.standby, r.ssh) : undefined;
  const decided = judge(r, role, { askedAt, record, ...(up !== undefined ? { standby: { up, ...(up ? { generation: standbyGeneration(r) } : {}) } } : {}) }, deps);
  noteReading(r, record, decided.run, r.now());
  return decided;
}

/** CLI ledger writes fail closed after the first lease; bootstrap is allowed only before any generation was seen. */
export function hqCliWriteAllowed(command: string, override = false, deps: HqDeps = {}): boolean {
  const decision = hqFenceDecision('ledger-cli', deps);
  const allowed = decision.run || decision.reason === 'no-lease';
  const r = resolve(deps);
  if (override) {
    observe(r, 'hq.fence', 'cli-override', { command, reason: decision.reason, holder: decision.holder, generation: decision.generation, allowed });
    console.error(`hq override: ${command} — ${decision.reason} (holder ${decision.holder ?? 'unknown'} gen ${decision.generation ?? 'unknown'})`);
    return true;
  }
  if (allowed) return true;
  observe(r, 'hq.fence', 'cli-refused', { command, reason: decision.reason, holder: decision.holder, generation: decision.generation });
  console.error(`본부는 ${decision.holder ?? 'unknown'} gen ${decision.generation ?? 'unknown'} — 원장 쓰기는 지금 본부로 보내라 (수동 우회: --hq-override, 관측)`);
  process.exitCode = 4;
  return false;
}

/** Run `command` only when this host may write; the child sees ELANOUS_HQ_GENERATION. Skips exit 0. */
export function hqFenceRun(role: HqFenceRole, command: string[], deps: HqDeps = {}): number {
  const decided = hqFenceDecision(role, deps);
  if (!decided.run) { console.error(`hq fence: skip ${role} — ${decided.reason}${decided.holder ? ` (holder ${decided.holder} gen ${decided.generation})` : ''}`); return 0; }
  const [cmd, ...args] = command;
  if (!cmd) throw new Error('hq fence: command required after --');
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ELANOUS_HQ_GENERATION: String(decided.generation ?? '') } });
  const rc = r.status ?? 1;
  // LOOPCHECK-FENCE: the wrapper's alert reads this streak, so a lone failure is not a seat request.
  try {
    const dir = deps.outcomeDir ?? fenceOutcomeDir(deps.localPath ?? join(getElanousConfigDir(), 'hq', 'local.json'));
    const outcome = recordFenceOutcome(dir, role, rc, new Date(deps.now?.() ?? Date.now()));
    if (rc !== 0) debug.log('hq.fence', 'run-failed', { role, rc, consecutiveFailures: outcome.consecutiveFailures });
  } catch (error) { try { debug.log('hq.fence', 'outcome-record-failed', { role, rc, error: String(error) }); } catch { /* fail-soft */ } }
  return rc;
}
