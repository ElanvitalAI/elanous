/** Pinned pr land's heavy gate. A pass belongs to exactly one PR head and main tip. */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { getUserConfig } from '../user-config/reader.js';
import { debug, redactSecretText } from '../debug/log.js';
import { gateRemoteHostCap, realGateRemoteRunner, resolveGateRemoteSettings, runOnRemote, type GateRemoteRunner, type RemoteRunOutcome } from '../self-implement/gate-remote.js';
import { decideWarmReuse, type WarmReuseEvidenceByConsumer, type WarmReuseSwitchConfig } from '../task-orchestrator/surfaces/pod-warm-switch.js';
import { buildLandWarmEvidence, type LandShadowSampleWindow } from './pr-land-pod-shadow-job.js';
import { readWarmReuseEvidence, warmReuseEvidencePath, type WarmReuseEvidenceRow } from '../task-orchestrator/surfaces/warm-reuse-evidence.js';
import { gatePlacement } from '../kit/gate-desk/placement.js';
import { recordHostDispatch } from '../kit/resource-facts/host-spread.js';
import { ledgerRemoteHosts } from '../self-implement/gate-remote.js';

const SHA = /^[0-9a-f]{40}$/i;
/** A full-gate host name the world ledger may name. Not a host list — the ledger is the list. */
const HOST_NAME = /^[\w.-]+$/;
export type PrLandHeavyHost = string;
/** Full-gate candidates, in ledger order. Empty = the ledger named none (honest unmeasured — no literal fallback). */
export function fullGateHosts(): readonly PrLandHeavyHost[] {
  return ledgerRemoteHosts('full-gate').filter((host) => HOST_NAME.test(host));
}
/** Ledger candidates under the names existing callers import. Each call reads the ledger again — not a literal list. */
export function PR_LAND_HEAVY_HOSTS(): readonly PrLandHeavyHost[] {
  return fullGateHosts();
}
export function PR_LAND_HEAVY_HOST(): PrLandHeavyHost | undefined {
  return fullGateHosts()[0];
}
export function PR_LAND_GIT_REMOTE_HOSTS(): readonly string[] {
  return fullGateHosts();
}
const allowedHost = (host: string): host is PrLandHeavyHost => fullGateHosts().some((candidate) => candidate === host);

export interface HeavyRemoteEvidence {
  schema: 3;
  pr: number;
  head: string;
  main: string;
  host: PrLandHeavyHost;
  passedAt: string;
  elapsedMs: number;
  rootPlan: RootPlanSummary | null;
  interferenceMeasured: boolean;
}

export interface RootPlanSummary {
  mode: 'affected' | 'full';
  roots: number | null;
  promoted: boolean;
  reason: string | null;
}

export interface HeavyRemoteInput {
  pr: number;
  head: string;
  main: string;
  repo: string;
  evidenceDir?: string;
}

export interface HeavyRemoteResult {
  ok: boolean;
  /** Host reported by a completed remote run; absent when no host executed the gate. */
  host?: string;
  /** Last host requested, including an unsuccessful or busy attempt. */
  attemptedHost?: PrLandHeavyHost;
  source: 'cached' | 'remote' | 'unmeasured';
  reason?: string;
  elapsedMs: number;
  evidencePath: string;
  /** Redacted stdout/stderr from a failed remote gate; never a reusable pass. */
  failureLogPath?: string;
  rootPlan?: RootPlanSummary | null;
  interferenceMeasured?: boolean;
  /** Explicit same-head/base drift assessment; absent proof stays unmeasured at the caller. */
  typecheckDrift?: 'drift' | 'drift-unmeasured' | 'drift-unrelated';
}

export interface HeavyRemoteDeps {
  runner?: GateRemoteRunner;
  runRemote?: (input: Parameters<typeof runOnRemote>[0], runner: GateRemoteRunner) => RemoteRunOutcome;
  settings?: ReturnType<typeof resolveGateRemoteSettings>;
  now?: () => number;
  /** Test seam — same cadence as self gate (`dispatchHeavyCheck`): sleep at most 15s while a host stays busy. */
  sleep?: (ms: number) => void;
  observe?: (event: string, data: Record<string, unknown>) => void;
  /** Persist each actual host attempt before starting the remote operation. */
  recordSelection?: (host: string) => boolean;
  /** WARM-REUSE-LAND-CONSUMER-WIRE — land warm 재사용 config seam(기본은 `getUserConfig().pod?.warmReuse`). */
  warmReuseConfig?: () => WarmReuseSwitchConfig | undefined;
  /** WARM-REUSE-LAND-CONSUMER-WIRE — land shadow Job 결과 창 seam(기본 없음 = 증거 없음 = off). */
  landShadowSamples?: () => LandShadowSampleWindow | undefined;
  /** Durable shadow journal reader seam. */
  readWarmEvidence?: (identity: { consumer: 'land' | 'gate-recheck'; pr: number; head: string; main: string }) => WarmReuseEvidenceRow[] | undefined;
  warmEvidencePath?: () => string;
}

function journalLandShadowSamples(input: HeavyRemoteInput, deps: HeavyRemoteDeps): LandShadowSampleWindow | undefined {
  const read = deps.readWarmEvidence ?? ((identity) => readWarmReuseEvidence(
    (deps.warmEvidencePath ?? warmReuseEvidencePath)(), identity));
  const rows = read({ consumer: 'land', pr: input.pr, head: input.head, main: input.main });
  if (!rows?.length) return undefined;
  const samples = rows.map((row) => ({ head: row.head, main: row.main,
    lock: row.expectedLockHash ?? '', leaseValid: row.leaseValid === true && !!row.leaseId && !!row.workerId
      && row.generation !== undefined && row.expectedLockHash === row.workerLockHash,
    canaryPassed: row.canaryPassed === true, agree: row.agree === true }));
  const latest = rows[rows.length - 1]!;
  const gateRows = read({ consumer: 'gate-recheck', pr: input.pr, head: input.head, main: input.main });
  let gateRecheck: LandShadowSampleWindow['gateRecheck'];
  if (gateRows?.length) {
    let consecutiveMatchSamples = 0;
    for (let i = gateRows.length - 1; i >= 0; i--) {
      const row = gateRows[i]!;
      if (row.workerId !== latest.workerId || row.expectedLockHash !== latest.expectedLockHash
        || row.workerLockHash !== row.expectedLockHash || row.leaseValid !== true
        || !row.leaseId || row.generation === undefined
        || row.canaryPassed !== true || row.agree !== true) break;
      consecutiveMatchSamples++;
    }
    const latestGate = gateRows[gateRows.length - 1]!;
    gateRecheck = { consecutiveMatchSamples, recentMismatchCount: gateRows.filter((row) => row.agree === false).length,
      leaseValid: latestGate.leaseValid === true && !!latestGate.leaseId && !!latestGate.workerId && latestGate.generation !== undefined,
      canaryPassed: latestGate.canaryPassed === true,
      expected: { head: input.head, main: input.main, lock: latestGate.expectedLockHash },
      worker: { head: input.head, main: input.main, lock: latestGate.workerLockHash } };
  }
  const lock = latest.expectedLockHash ?? '';
  return { samples, lock, ...(gateRecheck ? { gateRecheck } : {}) };
}

function evidencePath(input: HeavyRemoteInput): string {
  return join(input.evidenceDir ?? join(effectiveInstanceRoot(), 'pr-land-heavy-results'), `${input.pr}.json`);
}

function validRootPlan(value: unknown): value is RootPlanSummary | null {
  if (value === null) return true;
  if (!value || typeof value !== 'object') return false;
  const plan = value as Partial<RootPlanSummary>;
  return (plan.mode === 'affected' || plan.mode === 'full')
    && (plan.roots === null || (typeof plan.roots === 'number' && Number.isSafeInteger(plan.roots) && plan.roots >= 0))
    && typeof plan.promoted === 'boolean'
    && (plan.reason === null || typeof plan.reason === 'string');
}

function matchingEvidence(path: string, input: HeavyRemoteInput): HeavyRemoteEvidence | null {
  if (!existsSync(path)) return null;
  try {
    const data: HeavyRemoteEvidence = JSON.parse(readFileSync(path, 'utf8'));
    return data.schema === 3 && data.pr === input.pr && data.head === input.head
      && data.main === input.main && allowedHost(data.host) && Number.isFinite(data.elapsedMs)
      && typeof data.interferenceMeasured === 'boolean' && validRootPlan(data.rootPlan) ? data : null;
  } catch { return null; }
}

function rootPlanFromOutput(output: Buffer): RootPlanSummary | null {
  const line = output.toString('utf8').split(/\r?\n/).reverse().find((item: string) => item.startsWith('[tsc-gate] root-plan '));
  if (!line) return null;
  try {
    const parsed = JSON.parse(line.slice('[tsc-gate] root-plan '.length)) as RootPlanSummary;
    if ((parsed.mode !== 'affected' && parsed.mode !== 'full') || (parsed.roots !== null && (!Number.isSafeInteger(parsed.roots) || parsed.roots < 0))
      || typeof parsed.promoted !== 'boolean' || (parsed.reason !== null && typeof parsed.reason !== 'string')) return null;
    return parsed;
  } catch { return null; }
}

function extraGatesFromOutput(output: Buffer): { interferenceMeasured: boolean } | null {
  const line = output.toString('utf8').split(/\r?\n/).reverse().find((item) => item.startsWith('[pr-land-extra-gates] pass '));
  const match = /^\[pr-land-extra-gates\] pass global=measured interference=(measured|unmeasured) files=\d+$/.exec(line ?? '');
  return match ? { interferenceMeasured: match[1] === 'measured' } : null;
}

/** Classify only an explicit pinned-main delta summary; absent or malformed proof stays unmeasured. */
export function assessPrLandTypecheckDrift(output: string, expectedMain: string): NonNullable<HeavyRemoteResult['typecheckDrift']> {
  const taggedLines = output.split(/\r?\n/).filter((line) => line.startsWith('[tsc-main-delta]'));
  const summaries = taggedLines.filter((line) => !line.startsWith('[tsc-main-delta] dependency inputs changed;'));
  if (summaries.length !== 1) return 'drift-unmeasured';
  const summary = /^\[tsc-main-delta\] base=([0-9a-f]{40}) base_rc=[012] head=[0-9a-f]{40} head_rc=[012] baseline_errors=\d+ head_errors=\d+ new_errors=(\d+)$/i.exec(summaries[0]!);
  if (!summary || summary[1]!.toLowerCase() !== expectedMain.toLowerCase()) return 'drift-unmeasured';
  const newErrors = Number(summary[2]);
  if (!Number.isSafeInteger(newErrors)) return 'drift-unmeasured';
  const markers = output.split(/\r?\n/).filter((line) => line.startsWith('error: main-baseline tsc introduced '));
  if (newErrors === 0) return markers.length === 0 ? 'drift-unrelated' : 'drift-unmeasured';
  if (markers.length !== 1) return 'drift-unmeasured';
  const marker = /^error: main-baseline tsc introduced (\d+) TypeScript diagnostic\(s\)$/.exec(markers[0]!);
  return marker && Number(marker[1]) === newErrors ? 'drift' : 'drift-unmeasured';
}

/** Only gate verdict lines reach the landing error. Keep it one line and bounded even for a large remote log. */
function failedGateSummary(stdout: Buffer, stderr: Buffer): string | undefined {
  const boundLine = (line: string): string => {
    const safe = redactSecretText(line).replace(/[\x00-\x1f\x7f]+/g, ' ');
    if (safe.length <= 220) return safe;
    // Give both streams space: either one can carry the actionable cause.
    const outAt = safe.indexOf(' · stdout: ');
    const errAt = safe.indexOf(' · stderr: ');
    if (safe.startsWith('shard diagnostic:') && errAt !== -1) {
      const stdoutLabel = ' · stdout: ';
      const stderrLabel = ' · stderr: ';
      const prefixEnd = outAt !== -1 && outAt < errAt ? outAt : errAt;
      const rawPrefix = safe.slice(0, prefixEnd);
      const prefix = rawPrefix.length > 100 ? `${rawPrefix.slice(0, 99)}…` : rawPrefix;
      const rawStderr = safe.slice(errAt + stderrLabel.length);
      const rawStdout = outAt !== -1 && outAt < errAt ? safe.slice(outAt + stdoutLabel.length, errAt) : '';
      const hasStdout = rawStdout.length > 0;
      const available = 220 - prefix.length - stderrLabel.length - (hasStdout ? stdoutLabel.length : 0);
      const stdoutBudget = hasStdout ? Math.floor(available / 2) : 0;
      const stderrBudget = available - stdoutBudget;
      const clip = (value: string, budget: number): string => {
        if (value.length <= budget) return value;
        const head = Math.floor((budget - 1) / 2);
        return `${value.slice(0, head)}…${value.slice(-(budget - 1 - head))}`;
      };
      return `${prefix}${hasStdout ? `${stdoutLabel}${clip(rawStdout, stdoutBudget)}` : ''}${stderrLabel}${clip(rawStderr, stderrBudget)}`;
    }
    return `${safe.slice(0, 110)}…${safe.slice(-109)}`;
  };
  const output = `${stdout.toString('utf8')}\n${stderr.toString('utf8')}`;
  const lines = output.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(?:shards: unmeasured|shard attempt:|shard diagnostic:|\[gate-baseline\]|✗ |error:|fatal:)/.test(line));
  const verdict = [...lines].reverse().find((line) => line.startsWith('shards: unmeasured'))
    ?? [...lines].reverse().find((line) => line.startsWith('[gate-baseline]'));
  const unmeasuredIds = new Set(verdict?.startsWith('shards: unmeasured')
    ? [...verdict.matchAll(/\bshard-\d+\b/g)].map((match) => match[0]) : []);
  // The last attempt overall may have recovered while an earlier, different shard remains unmeasured.
  const failedAttempt = [...lines].reverse().find((line) => {
    const id = /^shard attempt: (shard-\d+) #/.exec(line)?.[1];
    return id && unmeasuredIds.has(id);
  });
  const attemptKey = /^shard attempt: (\S+ #\d+)\b/.exec(failedAttempt ?? '')?.[1];
  const diagnostic = attemptKey
    ? lines.filter((line) => line.startsWith(`shard diagnostic: ${attemptKey} `))
    : [];
  // Generic stderr can be arbitrarily long; it must never displace the selected shard's two sides.
  const limit = 5;
  const selected = failedAttempt
    ? [failedAttempt, ...diagnostic.slice(-2), verdict, [...lines].reverse().find((line) => /^(?:✗ |error:|fatal:)/.test(line))].filter((line): line is string => !!line)
    : lines.filter((line) => !line.startsWith('shard attempt:') && !line.startsWith('shard diagnostic:')).slice(-limit);
  const actionable = !!failedAttempt || selected.some((line) => /^(?:shards: unmeasured|\[gate-baseline\]|✗ |error:|fatal:)/.test(line));
  const tail = [
      ...stderr.toString('utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-2).map((line) => `stderr: ${line}`),
      ...stdout.toString('utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-2).map((line) => `stdout: ${line}`),
    ];
  const context = limit > tail.length ? selected.slice(-(limit - tail.length)) : [];
  const cause = actionable ? selected : [...context, ...tail];
  const bounded = cause.slice(0, 5).map(boundLine);
  return bounded.length ? bounded.join(' | ') : undefined;
}

/** The self-gate baseline prints one failure per line after its count header. Keep only distinct test paths here. */
function failedGateFiles(stdout: Buffer, stderr: Buffer): string | undefined {
  const files = { introduced: new Set<string>(), preexisting: new Set<string>() };
  for (const line of `${stdout.toString('utf8')}\n${stderr.toString('utf8')}`.split(/\r?\n/)) {
    const match = /^- (introduced|preexisting):\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)(?:\s+>|\s|$)/.exec(line.trim());
    if (match) files[match[1] as keyof typeof files].add(match[2]!);
  }
  const parts = (['introduced', 'preexisting'] as const).filter((kind) => files[kind].size > 0)
    .map((kind) => { const names = [...files[kind]].sort(); return `${kind}-files=${names.slice(0, 5).map((name) => redactSecretText(name).slice(0, 160)).join(',')}${names.length > 5 ? `,+${names.length - 5}` : ''}`; });
  return parts.length ? parts.join(' · ') : undefined;
}

/** Remote scratch is deleted on exit. Preserve a bounded, redacted copy before returning a refusal. */
function writeFailedGateLog(path: string, stdout: Buffer, stderr: Buffer): string | undefined {
  // One latest refusal log per PR; repeated attempts replace it atomically instead of accumulating files.
  const logPath = `${path}.failure.log`;
  const tempPath = `${logPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const maxBytes = 2 * 1024 * 1024;
  const render = (label: string, bytes: Buffer): string => {
    const safe = Buffer.from(redactSecretText(bytes.toString('utf8')), 'utf8');
    const clipped = safe.length > maxBytes
      ? `${safe.subarray(0, maxBytes / 2).toString('utf8')}\n[remote log middle truncated]\n${safe.subarray(-maxBytes / 2).toString('utf8')}` : safe.toString('utf8');
    return `=== ${label} (${bytes.length} bytes${safe.length > maxBytes ? ', middle truncated' : ''}) ===\n${clipped}\n`;
  };
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(tempPath, render('stdout', stdout) + render('stderr', stderr), { mode: 0o600, flag: 'wx' });
    renameSync(tempPath, logPath);
    return logPath;
  } catch { rmSync(tempPath, { force: true }); return undefined; }
}

/** No local gate fallback: host refusal, an unmeasured run, and a failed gate all block landing. */
export function ensurePrLandHeavyRemote(input: HeavyRemoteInput, deps: HeavyRemoteDeps = {}): HeavyRemoteResult {
  const path = evidencePath(input);
  if (!Number.isSafeInteger(input.pr) || input.pr <= 0 || !SHA.test(input.head) || !SHA.test(input.main)) {
    return { ok: false, source: 'unmeasured', reason: 'invalid-pr-head-or-main', elapsedMs: 0, evidencePath: path };
  }
  // WARM-REUSE-LAND-CONSUMER-WIRE — 무거운 착지 판정마다 land 소비자 판정을 1줄 남긴다(pod.warm/switch-decision).
  // 판정은 그림자 전용이다: live 여부와 무관하게 원격 게이트는 기존(fresh) 경로를 그대로 간다.
  // 증거는 land shadow Job 결과 창(주입 seam · 기본 없음=증거 없음=off)에서 만들고, 판정 실패는 착지를 깨지 않는다.
  let warmConfig: WarmReuseSwitchConfig | undefined;
  let warmEvidence: WarmReuseEvidenceByConsumer | undefined;
  let warmStage: 'config' | 'evidence' = 'config';
  try {
    warmConfig = deps.warmReuseConfig?.() ?? getUserConfig().pod?.warmReuse;
  } catch (error) {
    debug.log('pod.warm', 'land-shadow-unavailable', {
      pr: input.pr, stage: warmStage,
      reason: `warm-${warmStage}-read-failed`,
      detail: error instanceof Error ? error.message : String(error), execution: 'fresh-gate',
    }, { level: 'warn' });
  }
  try {
    warmStage = 'evidence';
    const samples = deps.landShadowSamples ? deps.landShadowSamples() : journalLandShadowSamples(input, deps);
    warmEvidence = buildLandWarmEvidence(samples, { head: input.head, main: input.main });
  } catch (error) {
    debug.log('pod.warm', 'land-shadow-unavailable', {
      pr: input.pr, stage: warmStage, reason: 'warm-evidence-read-failed',
      detail: error instanceof Error ? error.message : String(error), execution: 'fresh-gate',
    }, { level: 'warn' });
  }
  // Read failures leave config/evidence absent, but every valid landing still emits one fail-closed decision.
  decideWarmReuse('land', warmConfig, warmEvidence);
  // A cached success is still a landing claim; accept only a host the ledger still names for full-gate.
  const settings = deps.settings ?? resolveGateRemoteSettings(getUserConfig().gateRemote);
  const cached = matchingEvidence(path, input);
  if (cached) return { ok: true, host: cached.host, source: 'cached', elapsedMs: 0, evidencePath: path, rootPlan: cached.rootPlan, interferenceMeasured: cached.interferenceMeasured };
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => { if (ms > 0) Bun.sleepSync(ms); });
  const started = now();
  const deadline = started + settings.slotWaitSeconds * 1000;
  let outcome: RemoteRunOutcome = { kind: 'busy' };
  // FULL-GATE-HOSTS-LEDGER: candidates are hostsFor('full-gate') — the world ledger, never a literal list.
  // The configured host leads only when the ledger already names it; a retired or unknown host is not tried.
  // An empty ledger list is honest unmeasured: there is no literal fallback.
  const ledgerHosts = fullGateHosts();
  if (!ledgerHosts.length) {
    gatePlacement(now())({ kind: 'heavy-remote', purpose: 'full-gate', candidates: [] });
    return { ok: false, source: 'unmeasured', reason: 'no-full-gate-host', elapsedMs: 0, evidencePath: path };
  }
  let selectedHost: PrLandHeavyHost | undefined;
  const fallback = settings.host && ledgerHosts.includes(settings.host)
    ? [settings.host, ...ledgerHosts.filter((host) => host !== settings.host)]
    : ledgerHosts;
  const oomHosts = new Set<string>();
  let lastOom: { host: string; outcome: Extract<RemoteRunOutcome, { kind: 'ran' }> } | undefined;
  wait: for (;;) {
    const hosts = gatePlacement(now())({ kind: 'heavy-remote', purpose: 'full-gate', candidates: fallback.map(host => ({ host })) });
    for (const host of hosts) {
      if (oomHosts.has(host)) continue;
      if (!(deps.recordSelection ?? (selected => recordHostDispatch(selected, 'full-gate')))(host)) {
        return { ok: false, source: 'unmeasured', reason: 'host selection could not be recorded', attemptedHost: host, elapsedMs: Math.max(0, now() - started), evidencePath: path };
      }
      selectedHost = host;
      try {
        outcome = (deps.runRemote ?? runOnRemote)({
          repo: input.repo, host, mirror: settings.mirror, commit: input.head,
          refs: [input.main], hostCap: gateRemoteHostCap(settings, host), installPwa: true, stableCheckout: true,
          // Test the tree GitHub will merge: scratch-checkout the reviewed head, merge the pinned main tip there,
          // then run typecheck and self gate (changed tests and PWA reach/build) at that exact pair.
          // The detached integration commit stays on the selected host and never changes the PR branch.
          argv: (sha) => ['sh', '-c',
          'git -c user.name=elanous-gate -c user.email=gate@localhost -c commit.gpgsign=false merge --no-ff --no-edit "$1" && bash scripts/ci-typecheck-main-delta.sh "$1" && bun bin/elanous.mjs self gate --changed --base "$1" --local --shards 4 && ELANOUS_LAND_PR="$2" ELANOUS_LAND_HEAD="$3" bun scripts/pr-land-extra-remote-gates.ts "$1"',
          'sh', sha(input.main), String(input.pr), input.head],
        }, deps.runner ?? realGateRemoteRunner);
      } catch (error) {
        outcome = { kind: 'infra', reason: `exception: ${error instanceof Error ? error.message : String(error)}` };
      }
      // Only an authenticated, failed delta run's exact marker is retryable; never retry a diagnostic verdict.
      if (outcome.kind === 'ran' && outcome.rc !== 0 && outcome.host === host && outcome.commit === input.head
        && /^error: TSC_MAIN_DELTA_OOM label=(baseline|integration) \(infra unmeasured; retry another host\)$/m.test(outcome.stderr.toString('utf8'))) {
        lastOom = { host, outcome };
        oomHosts.add(host);
        (deps.observe ?? ((event, data) => debug.log('pr.land', event, data)))('heavy-remote', {
          pr: input.pr, head: input.head, main: input.main, attemptedHost: host, outcome: 'unmeasured', reason: 'tsc-main-delta-oom',
        });
        continue;
      }
      if (outcome.kind !== 'busy') break wait;
    }
    if (oomHosts.size > 0 && hosts.every((host) => oomHosts.has(host))) break;
    // Every remaining allowlisted host was busy. Wait the same slotWaitSeconds window as self gate, then retry.
    debug.log('pr.land', 'host-busy', { host: selectedHost, occupied: outcome.kind === 'busy' ? outcome.occupied ?? null : null, slotWaitSeconds: settings.slotWaitSeconds });
    const left = deadline - now();
    if (left <= 0) break;
    sleep(Math.min(15_000, left));
    if (now() >= deadline) break;
  }
  if (lastOom && (outcome.kind === 'busy' || (outcome.kind === 'ran' && oomHosts.has(selectedHost ?? '')))) {
    selectedHost = lastOom.host;
    outcome = lastOom.outcome;
  }
  const elapsedMs = Math.max(0, now() - started);
  if (!selectedHost) return { ok: false, source: 'unmeasured', reason: 'gate-host-busy', elapsedMs, evidencePath: path };
  const observe = deps.observe ?? ((event: string, data: Record<string, unknown>) => debug.log('pr.land', event, data));
  const actualHost = outcome.kind === 'ran' ? outcome.host : undefined;
  const base = { pr: input.pr, head: input.head, main: input.main, host: actualHost ?? null, attemptedHost: selectedHost, elapsedMs };
  // The outcome must identify the selected allowlisted host; the configured host alone is not evidence.
  if (outcome.kind !== 'ran' || outcome.commit !== input.head || outcome.rc !== 0 || outcome.host !== selectedHost) {
    const typecheckDrift = outcome.kind === 'ran' && outcome.host === selectedHost && outcome.commit === input.head
      ? assessPrLandTypecheckDrift(`${outcome.stdout.toString('utf8')}\n${outcome.stderr.toString('utf8')}`, input.main)
      : undefined;
    const summary = outcome.kind === 'ran' && outcome.rc !== 0 ? failedGateSummary(outcome.stdout, outcome.stderr) : undefined;
    // A different host cannot attest to this gate, so do not promote its file list into the refusal.
    const files = outcome.kind === 'ran' && outcome.rc !== 0 && outcome.host === selectedHost && outcome.commit === input.head
      ? failedGateFiles(outcome.stdout, outcome.stderr) : undefined;
    const failureLogPath = outcome.kind === 'ran' ? writeFailedGateLog(path, outcome.stdout, outcome.stderr) : undefined;
    const reason = outcome.kind === 'ran'
      ? outcome.host !== selectedHost
        ? `gate-host-mismatch (${outcome.host})${failureLogPath ? ` · remote-log: ${failureLogPath}` : ''}`
        : oomHosts.has(selectedHost) && outcome.commit === input.head
          ? `tsc-main-delta-oom (infra unmeasured; retry exhausted)${failureLogPath ? ` · remote-log: ${failureLogPath}` : ''}`
          : `gate-rc-${outcome.rc}${outcome.commit !== input.head ? '-head-mismatch' : ''}${files ? ` · ${files}` : ''}${summary ? ` · remote: ${summary}` : ''}${failureLogPath ? ` · remote-log: ${failureLogPath}` : ' · remote-log: unavailable'}`
      : outcome.kind === 'busy' ? 'gate-host-busy' : outcome.reason;
    observe('heavy-remote', { ...base, outcome: outcome.kind === 'ran' && !oomHosts.has(selectedHost) ? 'fail' : 'unmeasured', reason, failureLogPath: failureLogPath ?? null });
    return { ok: false, ...(actualHost ? { host: actualHost } : {}), attemptedHost: selectedHost, source: 'unmeasured', reason, elapsedMs, evidencePath: path,
      ...(typecheckDrift ? { typecheckDrift } : {}), ...(failureLogPath ? { failureLogPath } : {}) };
  }
  const extraGates = extraGatesFromOutput(outcome.stdout);
  if (!extraGates) {
    const failureLogPath = writeFailedGateLog(path, outcome.stdout, outcome.stderr);
    const reason = `extra-global-unmeasured${failureLogPath ? ` · remote-log: ${failureLogPath}` : ' · remote-log: unavailable'}`;
    observe('heavy-remote', { ...base, outcome: 'unmeasured', reason, failureLogPath: failureLogPath ?? null });
    return { ok: false, host: selectedHost, attemptedHost: selectedHost, source: 'unmeasured', reason, elapsedMs, evidencePath: path, ...(failureLogPath ? { failureLogPath } : {}) };
  }
  const evidence: HeavyRemoteEvidence = {
    schema: 3, pr: input.pr, head: input.head, main: input.main, host: selectedHost,
    passedAt: new Date().toISOString(), elapsedMs: outcome.ms, rootPlan: rootPlanFromOutput(outcome.stdout),
    interferenceMeasured: extraGates.interferenceMeasured,
  };
  const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, `${JSON.stringify(evidence)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    const failureLogPath = writeFailedGateLog(path, outcome.stdout, outcome.stderr);
    const reason = `evidence-write-failed: ${error instanceof Error ? error.message : String(error)}${failureLogPath ? ` · remote-log: ${failureLogPath}` : ' · remote-log: unavailable'}`;
    observe('heavy-remote', { ...base, outcome: 'unmeasured', reason, failureLogPath: failureLogPath ?? null });
    return { ok: false, host: selectedHost, attemptedHost: selectedHost, source: 'unmeasured', reason, elapsedMs, evidencePath: path, ...(failureLogPath ? { failureLogPath } : {}) };
  }
  observe('heavy-remote', { ...base, outcome: 'pass', evidencePath: path, rootPlan: evidence.rootPlan, interferenceMeasured: evidence.interferenceMeasured });
  return { ok: true, host: selectedHost, source: 'remote', elapsedMs, evidencePath: path, rootPlan: evidence.rootPlan, interferenceMeasured: evidence.interferenceMeasured };
}

/** Identity contract for pinned pr land's remote Git phases. Same ledger list as the heavy gate. */
export function prLandGitRemoteHosts(): readonly string[] {
  return PR_LAND_GIT_REMOTE_HOSTS();
}
export type PrLandGitRemoteHost = string;
export type PrLandGitPhase = 'fetch' | 'worktree' | 'rebase' | 'push';

/** Immutable identity envelope: remote work is tied to the reviewed head and measured main tip. */
export interface PrLandRemoteGitRequest {
  schema: 2;
  pr: number;
  /** GitHub repository whose origin ref HQ will inspect after the remote push. */
  repository: string;
  /** PR base repository whose pinned main is the rebase target (may differ for forks). */
  baseRepository: string;
  /** Full PR source ref, for example refs/heads/feature/topic; never infer it from a local branch. */
  headRef: string;
  head: string;
  main: string;
  phase: PrLandGitPhase;
  host: PrLandGitRemoteHost;
}

/** A remote receipt is a claim; HQ must still compare its SHAs with ls-remote. */
export interface PrLandRemoteGitReceipt {
  schema: 2;
  pr: number;
  repository: string;
  baseRepository: string;
  headRef: string;
  head: string;
  main: string;
  phase: PrLandGitPhase;
  host: PrLandGitRemoteHost;
  ok: boolean;
  reason?: string;
  resultHead?: string;
  mergeSha?: string;
}

export type PrLandRemoteGitReceiptVerdict =
  | { ok: true; resultHead: string; mergeSha: string; remoteHeadVerification: 'pending-push' | 'matched' }
  | { ok: false; reason: string };

const ZERO_SHA40 = /^0{40}$/u;
const isValidSha = (value: unknown): value is string => typeof value === 'string'
  && /^[a-f0-9]{40}$/iu.test(value) && !ZERO_SHA40.test(value);
const isRemoteHost = (value: unknown): value is PrLandGitRemoteHost =>
  typeof value === 'string' && prLandGitRemoteHosts().some((host) => host === value);
const isGitPhase = (value: unknown): value is PrLandGitPhase =>
  value === 'fetch' || value === 'worktree' || value === 'rebase' || value === 'push';
const isRepository = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(value);
const FORBIDDEN_REF_CHARS = new Set(['~', '^', ':', '?', '*', '[', '\\']);
const isHeadRef = (value: unknown): value is string => {
  if (typeof value !== 'string' || !value.startsWith('refs/heads/')) return false;
  const branch = value.slice('refs/heads/'.length);
  return branch.length > 0 && ![...branch].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x20 || code === 0x7f || FORBIDDEN_REF_CHARS.has(character);
  })
    && !branch.startsWith('/') && !branch.endsWith('/') && !branch.endsWith('.')
    && !branch.includes('..') && !branch.includes('//') && !branch.includes('@{')
    && !branch.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'));
};

/**
 * Validate receipt identity and main pin. A prepare-phase head is a local remote-host
 * result and remains pending until push. Only after the push phase must HQ supply
 * the post-push ls-remote observation for the requested branch.
 */
export function validatePrLandRemoteGitReceipt(
  request: PrLandRemoteGitRequest,
  receipt: unknown,
  observedRemoteHead?: string,
): PrLandRemoteGitReceiptVerdict {
  if (request.schema !== 2 || !Number.isSafeInteger(request.pr) || request.pr <= 0
    || !isRepository(request.repository) || !isRepository(request.baseRepository) || !isHeadRef(request.headRef)
    || !isValidSha(request.head) || !isValidSha(request.main) || !isGitPhase(request.phase)
    || !isRemoteHost(request.host)) return { ok: false, reason: 'invalid-request-identity' };
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return { ok: false, reason: 'receipt-unmeasured' };
  const value = receipt as Partial<PrLandRemoteGitReceipt>;
  if (value.schema !== 2 || !Number.isSafeInteger(value.pr) || value.pr !== request.pr || value.head !== request.head || value.main !== request.main
    || value.repository !== request.repository || value.baseRepository !== request.baseRepository || value.headRef !== request.headRef
    || !isGitPhase(value.phase) || !isRemoteHost(value.host)
    || value.phase !== request.phase || value.host !== request.host) return { ok: false, reason: 'receipt-identity-mismatch' };
  if (value.ok !== true) return { ok: false, reason: typeof value.reason === 'string' && value.reason.trim() ? value.reason : 'remote-git-failed' };
  if (!isValidSha(value.resultHead) || !isValidSha(value.mergeSha)) {
    return { ok: false, reason: 'receipt-result-unmeasured' };
  }
  if (value.mergeSha.toLowerCase() !== request.main.toLowerCase()) return { ok: false, reason: 'remote-main-mismatch' };
  if (request.phase !== 'push') return { ok: true, resultHead: value.resultHead, mergeSha: value.mergeSha, remoteHeadVerification: 'pending-push' };
  // The caller must run ls-remote against request.repository and request.headRef after push.
  if (!isValidSha(observedRemoteHead)) return { ok: false, reason: 'post-push-ls-remote-unmeasured' };
  if (observedRemoteHead.toLowerCase() !== value.resultHead.toLowerCase()) return { ok: false, reason: 'post-push-head-mismatch' };
  return { ok: true, resultHead: value.resultHead, mergeSha: value.mergeSha, remoteHeadVerification: 'matched' };
}
