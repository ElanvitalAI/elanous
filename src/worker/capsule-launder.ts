/**
 * CAPSULE-REUSE-LAUNDER contract (0.4.5 P0 · WORKER-UNIFY).
 *
 * Unifies warm reuse (`subagent` · `child-harness` · `hand-tab` · `elanous-organ`),
 * elanous dormancy (`잔해 0`), and child-harness salvage/cleanup (#42087) under ONE
 * fail-closed contract:
 *   1. Clean all 7 residue classes in canonical policy order.
 *   2. Run an independent post-launder residue scan (`잔해 스캔 = 0`).
 *   3. Emit a structured `LaunderReceipt` (what was cleared + salvage paths + memory promotions).
 *   4. If ANY residue remains, memory budget fails hard limit, or cleanup step fails
 *      (after salvage), forbid reuse (`reusable: false`) and downgrade to `destroy`.
 */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  readCapsuleLaunderPolicy,
  type CapsuleKind,
  type CapsuleLaunderPolicy,
  type ResidueClass,
  type ReuseTransitionMode,
} from './capsule-launder-policy.js';

export type { CapsuleKind, CapsuleLaunderPolicy, ResidueClass, ReuseTransitionMode };

export interface RegistryStoreLike {
  getWorker(id: string): unknown;
  deleteWorker(id: string): boolean;
}

export interface ContextMemoInput {
  readonly messages?: string[];
  readonly workingMemos?: string[];
  readonly lessonCandidates?: string[];
  readonly memoPaths?: readonly string[];
  /** Explicit memory file to append JSONL promoted lessons if no custom callback is given. */
  readonly memoryPromotionPath?: string;
  readonly extractLessons?: () => readonly string[] | Promise<readonly string[]>;
  readonly promoteLessons?: (
    lessons: readonly string[],
    meta: { readonly capsuleId: string; readonly jobId: string; readonly at: string },
  ) => void | Promise<void>;
  readonly clearContext?: () => void | Promise<void>;
  readonly listRemainingContext?: () => readonly string[] | Promise<readonly string[]>;
}

export interface ProcessTarget {
  readonly pid: number;
  readonly pgid?: number;
}

export interface ProcessGroupInput {
  readonly targets?: readonly ProcessTarget[];
  readonly stopProcess?: (target: ProcessTarget) => void | Promise<void>;
  readonly listAlive?: () => readonly ProcessTarget[] | Promise<readonly ProcessTarget[]>;
}

export interface WorktreeInput {
  readonly path: string;
  readonly salvageRoot: string;
  readonly baseBranch?: string;
  readonly resetBranch?: string;
  readonly resetStrategy?: 'reset-main' | 'recreate';
  readonly createFreshWorktree?: () => void | Promise<void>;
}

export interface BoundPortTarget {
  readonly host: string;
  readonly port: number;
  readonly close?: () => void | Promise<void>;
  readonly isListening?: () => boolean | Promise<boolean>;
}

export interface ArtifactsInput {
  readonly tempPaths?: readonly string[];
  readonly cachePaths?: readonly string[];
  readonly socketPaths?: readonly string[];
  readonly ports?: readonly BoundPortTarget[];
}

export interface EnvSecretLeaseInput {
  readonly envKeys?: readonly string[];
  readonly leaseIds?: readonly string[];
  readonly envStore?: Record<string, string | undefined>;
  readonly secretFiles?: readonly string[];
  readonly revokeLease?: (leaseId: string) => void | Promise<void>;
  readonly listActiveLeases?: () => readonly string[] | Promise<readonly string[]>;
}

export interface BrowserMcpSessionsInput {
  readonly browserSessionIds?: readonly string[];
  readonly mcpConnectionIds?: readonly string[];
  readonly closeBrowserSession?: (id: string) => void | Promise<void>;
  readonly closeMcpConnection?: (id: string) => void | Promise<void>;
  readonly listOpenSessions?: () =>
    | { readonly browser: readonly string[]; readonly mcp: readonly string[] }
    | Promise<{ readonly browser: readonly string[]; readonly mcp: readonly string[] }>;
}

export interface RegistryClaimInput {
  readonly workerIds?: readonly string[];
  readonly claimKeys?: readonly string[];
  readonly store?: RegistryStoreLike;
  readonly releaseClaim?: (claimKey: string) => void | Promise<void>;
  readonly listRemainingClaims?: () => readonly string[] | Promise<readonly string[]>;
}

export interface MachineBudgetSnapshot {
  readonly observedRssMb?: number;
  readonly activeWarmCapsules?: number;
}

export interface LaunderTarget {
  readonly capsuleId: string;
  readonly kind: CapsuleKind;
  readonly jobId: string;
  readonly mode?: ReuseTransitionMode;
  /** Number of prior jobs already completed in this capsule before the upcoming reuse (0 on initial run). */
  readonly reuseCount?: number;
  readonly capsuleRoot?: string;
  readonly contextMemo?: ContextMemoInput;
  readonly processes?: ProcessGroupInput;
  readonly worktree?: WorktreeInput;
  readonly artifacts?: ArtifactsInput;
  readonly envSecrets?: EnvSecretLeaseInput;
  readonly sessions?: BrowserMcpSessionsInput;
  readonly registry?: RegistryClaimInput;
  readonly machineBudget?: MachineBudgetSnapshot;
  readonly destroyCapsule?: () => void | Promise<void>;
}

export interface ResidueFinding {
  readonly class: ResidueClass;
  readonly subject: string;
  readonly detail: string;
}

export interface MachineBudgetVerdict {
  readonly profile: 'single-machine-16gb';
  readonly withinBudget: boolean;
  readonly warnSoftRss: boolean;
  readonly machineRamMb: number;
  readonly observedRssMb: number | null;
  readonly capsuleHardRssMb: number;
  readonly activeWarmCapsules: number | null;
  readonly maxWarmCapsules: number;
  readonly reuseCount: number;
  readonly maxWarmReuses: number;
  readonly reasons: readonly string[];
}

export interface LaunderClearedSummary {
  readonly contextMemoCleared: number;
  readonly lessonsPromoted: number;
  readonly processesStopped: number;
  readonly worktreeReset: boolean;
  readonly tempPathsRemoved: number;
  readonly cachePathsRemoved: number;
  readonly socketPathsRemoved: number;
  readonly portsClosed: number;
  readonly envKeysCleared: number;
  readonly leasesRevoked: number;
  readonly secretFilesRemoved: number;
  readonly browserSessionsClosed: number;
  readonly mcpConnectionsClosed: number;
  readonly registryRowsDeleted: number;
  readonly claimsReleased: number;
}

export type LaunderVerdict =
  | 'reusable-clean'
  | 'dormant-clean'
  | 'destroyed-direct'
  | 'downgraded-to-destroy'
  | 'aborted-salvage-failed';

export interface LaunderReceipt {
  readonly schemaVersion: 1;
  readonly capsuleId: string;
  readonly kind: CapsuleKind;
  readonly mode: ReuseTransitionMode;
  readonly jobId: string;
  readonly reuseCount: number;
  readonly at: string;
  readonly verdict: LaunderVerdict;
  readonly reusable: boolean;
  readonly downgradedToDestroy: boolean;
  readonly dormancyClean: boolean;
  readonly residueClassesChecked: readonly ResidueClass[];
  readonly machineBudget: MachineBudgetVerdict;
  readonly memoryPromotions: readonly string[];
  readonly salvagedPaths: readonly string[];
  readonly cleared: LaunderClearedSummary;
  readonly residueFound: readonly ResidueFinding[];
  readonly stepErrors: readonly string[];
}

export interface LaunderOptions {
  readonly policy?: CapsuleLaunderPolicy;
  readonly policyFile?: string;
  readonly now?: () => Date;
}

class SalvageFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SalvageFailedError';
  }
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'capsule';
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Check single-machine 16GB profile constraints cleanly using policy YAML thresholds. */
export function checkSingleMachine16GbBudget(
  policy: CapsuleLaunderPolicy,
  snapshot: MachineBudgetSnapshot | undefined,
  reuseCount: number,
  mode: ReuseTransitionMode,
): MachineBudgetVerdict {
  const p = policy.singleMachine16gb;
  const reasons: string[] = [];
  const observedRssMb = snapshot?.observedRssMb ?? null;
  const activeWarmCapsules = snapshot?.activeWarmCapsules ?? null;

  let warnSoftRss = false;
  if (observedRssMb !== null) {
    if (!Number.isFinite(observedRssMb) || observedRssMb < 0) {
      reasons.push(`invalid-rss:${String(observedRssMb)}`);
    } else {
      if (observedRssMb > p.capsuleSoftRssMb) warnSoftRss = true;
      if (observedRssMb > p.capsuleHardRssMb) {
        reasons.push(`rss-exceeded:${observedRssMb}mb>${p.capsuleHardRssMb}mb`);
      }
    }
  }
  if (activeWarmCapsules !== null) {
    if (!Number.isInteger(activeWarmCapsules) || activeWarmCapsules < 0) {
      reasons.push(`invalid-warm-count:${String(activeWarmCapsules)}`);
    } else if (activeWarmCapsules > p.maxWarmCapsules) {
      reasons.push(`warm-capsules-exceeded:${activeWarmCapsules}>${p.maxWarmCapsules}`);
    }
  }
  if (mode === 'reuse-warm' && reuseCount >= p.maxWarmReuses) {
    reasons.push(`reuse-ceiling-reached:${reuseCount}>=${p.maxWarmReuses}`);
  }

  return {
    profile: 'single-machine-16gb',
    withinBudget: reasons.length === 0,
    warnSoftRss,
    machineRamMb: p.machineRamMb,
    observedRssMb,
    capsuleHardRssMb: p.capsuleHardRssMb,
    activeWarmCapsules,
    maxWarmCapsules: p.maxWarmCapsules,
    reuseCount,
    maxWarmReuses: p.maxWarmReuses,
    reasons,
  };
}

function gitCapture(cwd: string, args: readonly string[], env?: Record<string, string>): string {
  const res = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: env ? { ...process.env, ...env } : process.env,
  });
  if (res.status !== 0) {
    const msg = (res.stderr || res.stdout || `git exit ${String(res.status)}`).trim();
    throw new Error(`git ${args.join(' ')}: ${msg}`);
  }
  return res.stdout;
}

function hasAnyGitHead(cwd: string): boolean {
  const res = spawnSync('git', ['-C', cwd, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' });
  return res.status === 0;
}

function countUnpushedCommits(cwd: string, baseBranch: string): number {
  const res = spawnSync('git', ['-C', cwd, 'rev-list', '--count', `${baseBranch}..HEAD`], { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git rev-list ${baseBranch}..HEAD failed: ${(res.stderr || res.stdout).trim()}`);
  }
  const n = Number(res.stdout.trim());
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`invalid unpushed commit count: ${res.stdout.trim()}`);
  }
  return n;
}

function salvageWorktreeBeforeReset(
  worktree: WorktreeInput,
  capsuleId: string,
  jobId: string,
): { salvagedPaths: string[]; baseBranch: string } {
  const baseBranch = worktree.baseBranch ?? 'main';
  if (!existsSync(worktree.path)) {
    throw new SalvageFailedError(`worktree missing: ${worktree.path}`);
  }

  const salvagedPaths: string[] = [];
  const unpushed = hasAnyGitHead(worktree.path) ? countUnpushedCommits(worktree.path, baseBranch) : 0;
  const porcelain = gitCapture(worktree.path, ['status', '--porcelain']).trim();

  if (unpushed > 0 || porcelain.length > 0) {
    const salvageDir = join(worktree.salvageRoot, sanitizeSegment(capsuleId), sanitizeSegment(jobId));
    try {
      mkdirSync(salvageDir, { recursive: true });
    } catch (err) {
      throw new SalvageFailedError(`cannot create salvage dir ${salvageDir}: ${errorMessage(err)}`);
    }

    if (unpushed > 0) {
      try {
        const out = gitCapture(worktree.path, ['format-patch', '-o', salvageDir, `${baseBranch}..HEAD`]);
        const patches = out.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
        if (patches.length === 0 || patches.some((p) => !existsSync(p))) {
          throw new Error('format-patch produced no readable patch file');
        }
        salvagedPaths.push(...patches);
      } catch (err) {
        throw new SalvageFailedError(`format-patch failed: ${errorMessage(err)}`);
      }
    }

    if (porcelain.length > 0) {
      const tempIdxDir = mkdtempSync(join(tmpdir(), 'capsule-salvage-idx-'));
      const tempIdxFile = join(tempIdxDir, 'index');
      try {
        const gitIndex = join(worktree.path, '.git', 'index');
        if (existsSync(gitIndex)) copyFileSync(gitIndex, tempIdxFile);
        const env = { GIT_INDEX_FILE: tempIdxFile };
        gitCapture(worktree.path, ['add', '-A'], env);
        const diffArgs = hasAnyGitHead(worktree.path)
          ? ['diff', '--cached', '--binary', 'HEAD']
          : ['diff', '--cached', '--binary'];
        const diff = gitCapture(worktree.path, diffArgs, env);
        const diffPath = join(salvageDir, 'uncommitted.diff');
        writeFileSync(diffPath, diff, 'utf8');
        if (!existsSync(diffPath) || diff.length === 0) {
          throw new Error('uncommitted.diff was empty after staging dirty worktree');
        }
        salvagedPaths.push(diffPath);
      } catch (err) {
        throw new SalvageFailedError(`uncommitted diff salvage failed: ${errorMessage(err)}`);
      } finally {
        rmSync(tempIdxDir, { recursive: true, force: true });
      }
    }
  }

  return { salvagedPaths, baseBranch };
}

async function resetCleanWorktree(worktree: WorktreeInput, baseBranch: string): Promise<void> {
  if (worktree.resetStrategy === 'recreate' && worktree.createFreshWorktree) {
    rmSync(worktree.path, { recursive: true, force: true });
    await worktree.createFreshWorktree();
    return;
  }
  if (worktree.resetBranch) {
    gitCapture(worktree.path, ['checkout', '-B', worktree.resetBranch, baseBranch]);
  } else {
    gitCapture(worktree.path, ['checkout', '--detach', baseBranch]);
  }
  gitCapture(worktree.path, ['reset', '--hard', baseBranch]);
  gitCapture(worktree.path, ['clean', '-fdx']);
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function sendSignalBestEffort(target: ProcessTarget, signal: NodeJS.Signals): void {
  if (target.pgid && target.pgid > 0) {
    try { process.kill(-target.pgid, signal); } catch { /* ignore ESRCH */ }
  }
  try { process.kill(target.pid, signal); } catch { /* ignore ESRCH */ }
}

async function stopProcessTarget(
  target: ProcessTarget,
  policy: CapsuleLaunderPolicy,
  hook?: (target: ProcessTarget) => void | Promise<void>,
): Promise<void> {
  if (hook) {
    await hook(target);
    return;
  }
  if (!isPidAlive(target.pid)) return;
  sendSignalBestEffort(target, 'SIGTERM');
  const deadline = Date.now() + policy.singleMachine16gb.processStopGraceMs;
  while (isPidAlive(target.pid) && Date.now() < deadline) {
    await sleepMs(policy.singleMachine16gb.processStopPollMs);
  }
  if (isPidAlive(target.pid)) {
    sendSignalBestEffort(target, 'SIGKILL');
    await sleepMs(policy.singleMachine16gb.processStopPollMs);
  }
}

function isTcpPortListening(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection({ host, port });
    let settled = false;
    const finish = (alive: boolean) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(alive);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

function distillDefaultLessons(ctx: ContextMemoInput): string[] {
  const seen = new Set<string>();
  const add = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed) seen.add(trimmed);
  };
  for (const item of ctx.lessonCandidates ?? []) add(item);
  for (const line of [...(ctx.messages ?? []), ...(ctx.workingMemos ?? [])]) {
    const match = /^(?:lesson|교훈)\s*:\s*(.+)$/iu.exec(line.trim());
    if (match?.[1]) add(match[1]);
  }
  return [...seen];
}

/**
 * Independent post-launder probe checking all 7 residue classes.
 * Returns `[]` iff residue scan == 0 across every configured surface.
 */
export async function scanCapsuleResidue(
  target: LaunderTarget,
  options: LaunderOptions = {},
): Promise<ResidueFinding[]> {
  const policy = options.policy ?? readCapsuleLaunderPolicy(options.policyFile);
  const findings: ResidueFinding[] = [];

  // 1. context-memo
  const ctx = target.contextMemo;
  if (ctx) {
    if ((ctx.messages?.length ?? 0) > 0) {
      findings.push({ class: 'context-memo', subject: 'messages', detail: `${ctx.messages!.length} message(s) remaining` });
    }
    if ((ctx.workingMemos?.length ?? 0) > 0) {
      findings.push({ class: 'context-memo', subject: 'workingMemos', detail: `${ctx.workingMemos!.length} memo(s) remaining` });
    }
    if ((ctx.lessonCandidates?.length ?? 0) > 0) {
      findings.push({ class: 'context-memo', subject: 'lessonCandidates', detail: `${ctx.lessonCandidates!.length} un-cleared candidate(s)` });
    }
    if (ctx.listRemainingContext) {
      const remaining = await ctx.listRemainingContext();
      if (remaining.length > 0) {
        findings.push({ class: 'context-memo', subject: 'remainingContext', detail: `${remaining.length} runtime item(s) remaining` });
      }
    }
    for (const memoPath of ctx.memoPaths ?? []) {
      if (existsSync(memoPath)) {
        findings.push({ class: 'context-memo', subject: memoPath, detail: 'memo file still exists' });
      }
    }
  }

  // 2. process
  const procs = target.processes;
  if (procs) {
    if (procs.listAlive) {
      const alive = await procs.listAlive();
      for (const p of alive) {
        findings.push({ class: 'process', subject: `pid:${p.pid}`, detail: 'process hook reports still alive' });
      }
    } else {
      for (const p of procs.targets ?? []) {
        if (isPidAlive(p.pid)) {
          findings.push({ class: 'process', subject: `pid:${p.pid}`, detail: 'OS process still alive' });
        }
      }
    }
  }

  // 3. worktree
  const wt = target.worktree;
  if (wt) {
    if (!existsSync(wt.path)) {
      findings.push({ class: 'worktree', subject: wt.path, detail: 'worktree path missing after launder' });
    } else {
      try {
        const porcelain = gitCapture(wt.path, ['status', '--porcelain']).trim();
        if (porcelain.length > 0) {
          findings.push({ class: 'worktree', subject: wt.path, detail: `dirty worktree: ${porcelain.split(/\r?\n/u)[0]}` });
        }
        const base = wt.baseBranch ?? 'main';
        if (hasAnyGitHead(wt.path)) {
          const unpushed = countUnpushedCommits(wt.path, base);
          if (unpushed > 0) {
            findings.push({ class: 'worktree', subject: wt.path, detail: `${unpushed} unpushed commit(s) above ${base}` });
          }
        }
      } catch (err) {
        findings.push({ class: 'worktree', subject: wt.path, detail: `git probe failed: ${errorMessage(err)}` });
      }
    }
  }

  // 4. temp-cache-port-socket
  const art = target.artifacts;
  if (art) {
    for (const p of art.tempPaths ?? []) {
      if (existsSync(p)) findings.push({ class: 'temp-cache-port-socket', subject: p, detail: 'temp path still exists' });
    }
    for (const p of art.cachePaths ?? []) {
      if (existsSync(p)) findings.push({ class: 'temp-cache-port-socket', subject: p, detail: 'cache path still exists' });
    }
    for (const p of art.socketPaths ?? []) {
      if (existsSync(p)) findings.push({ class: 'temp-cache-port-socket', subject: p, detail: 'socket path still exists' });
    }
    for (const bound of art.ports ?? []) {
      const listening = bound.isListening
        ? await bound.isListening()
        : await isTcpPortListening(bound.host, bound.port, policy.singleMachine16gb.portProbeTimeoutMs);
      if (listening) {
        findings.push({ class: 'temp-cache-port-socket', subject: `${bound.host}:${bound.port}`, detail: 'port still listening' });
      }
    }
  }

  // 5. env-secret-lease
  const env = target.envSecrets;
  if (env) {
    const store = env.envStore ?? process.env;
    for (const key of env.envKeys ?? []) {
      if (store[key] !== undefined) {
        findings.push({ class: 'env-secret-lease', subject: key, detail: 'env key still set' });
      }
    }
    if (env.listActiveLeases) {
      const remaining = await env.listActiveLeases();
      for (const leaseId of remaining) {
        findings.push({ class: 'env-secret-lease', subject: leaseId, detail: 'secret lease still active' });
      }
    }
    for (const secretPath of env.secretFiles ?? []) {
      if (existsSync(secretPath)) {
        findings.push({ class: 'env-secret-lease', subject: secretPath, detail: 'secret file still exists' });
      }
    }
  }

  // 6. browser-mcp-session
  const sessions = target.sessions;
  if (sessions?.listOpenSessions) {
    const open = await sessions.listOpenSessions();
    for (const id of open.browser) {
      findings.push({ class: 'browser-mcp-session', subject: `browser:${id}`, detail: 'browser session still open' });
    }
    for (const id of open.mcp) {
      findings.push({ class: 'browser-mcp-session', subject: `mcp:${id}`, detail: 'MCP connection still open' });
    }
  }

  // 7. registry-claim
  const reg = target.registry;
  if (reg) {
    if (reg.store) {
      for (const workerId of reg.workerIds ?? []) {
        if (reg.store.getWorker(workerId) !== undefined) {
          findings.push({ class: 'registry-claim', subject: `worker:${workerId}`, detail: 'registry worker row still present' });
        }
      }
    }
    if (reg.listRemainingClaims) {
      const claims = await reg.listRemainingClaims();
      for (const key of claims) {
        findings.push({ class: 'registry-claim', subject: `claim:${key}`, detail: 'claim/lease still held' });
      }
    }
  }

  return findings;
}

async function destroyCapsuleInstance(target: LaunderTarget, policy: CapsuleLaunderPolicy): Promise<void> {
  if (target.processes?.targets?.length) {
    for (const proc of target.processes.targets) {
      try { await stopProcessTarget(proc, policy, target.processes.stopProcess); } catch { /* best-effort on destroy */ }
    }
  }
  if (target.artifacts?.ports?.length) {
    for (const bound of target.artifacts.ports) {
      try { await bound.close?.(); } catch { /* ignore */ }
    }
  }
  for (const s of target.sessions?.browserSessionIds ?? []) {
    try { await target.sessions?.closeBrowserSession?.(s); } catch { /* ignore */ }
  }
  for (const m of target.sessions?.mcpConnectionIds ?? []) {
    try { await target.sessions?.closeMcpConnection?.(m); } catch { /* ignore */ }
  }
  for (const leaseId of target.envSecrets?.leaseIds ?? []) {
    try { await target.envSecrets?.revokeLease?.(leaseId); } catch { /* ignore */ }
  }
  const envStore = target.envSecrets?.envStore ?? process.env;
  for (const key of target.envSecrets?.envKeys ?? []) delete envStore[key];
  for (const workerId of target.registry?.workerIds ?? []) {
    try { target.registry?.store?.deleteWorker(workerId); } catch { /* ignore */ }
  }
  for (const claim of target.registry?.claimKeys ?? []) {
    try { await target.registry?.releaseClaim?.(claim); } catch { /* ignore */ }
  }
  if (target.destroyCapsule) {
    await target.destroyCapsule();
  }
  if (target.capsuleRoot && existsSync(target.capsuleRoot)) {
    rmSync(target.capsuleRoot, { recursive: true, force: true });
  }
}

/**
 * Execute the mandatory warm-reuse / dormancy launder contract and emit a structured `LaunderReceipt`.
 * - `mode === 'destroy'` deletes the capsule directly.
 * - `mode === 'reuse-warm' | 'dormant'` launders all 7 residue classes, scans independently (`잔해 스캔 = 0`),
 *   and fails closed (`reusable: false` -> downgrade to `destroy`) whenever any residue remains.
 */
export async function launderCapsule(
  target: LaunderTarget,
  options: LaunderOptions = {},
): Promise<LaunderReceipt> {
  const policy = options.policy ?? readCapsuleLaunderPolicy(options.policyFile);
  if (!policy.capsuleKinds.includes(target.kind)) {
    throw new Error(`Unsupported capsule kind: ${target.kind}`);
  }
  const mode: ReuseTransitionMode = target.mode ?? 'reuse-warm';
  if (!policy.modes.includes(mode)) {
    throw new Error(`Unsupported launder mode: ${mode}`);
  }
  const reuseCount = target.reuseCount ?? 0;
  const now = options.now ?? (() => new Date());
  const at = now().toISOString();
  const machineBudget = checkSingleMachine16GbBudget(policy, target.machineBudget, reuseCount, mode);

  const zeroCleared: LaunderClearedSummary = {
    contextMemoCleared: 0,
    lessonsPromoted: 0,
    processesStopped: 0,
    worktreeReset: false,
    tempPathsRemoved: 0,
    cachePathsRemoved: 0,
    socketPathsRemoved: 0,
    portsClosed: 0,
    envKeysCleared: 0,
    leasesRevoked: 0,
    secretFilesRemoved: 0,
    browserSessionsClosed: 0,
    mcpConnectionsClosed: 0,
    registryRowsDeleted: 0,
    claimsReleased: 0,
  };

  if (mode === 'destroy') {
    await destroyCapsuleInstance(target, policy);
    return {
      schemaVersion: 1,
      capsuleId: target.capsuleId,
      kind: target.kind,
      mode,
      jobId: target.jobId,
      reuseCount,
      at,
      verdict: 'destroyed-direct',
      reusable: false,
      downgradedToDestroy: false,
      dormancyClean: false,
      residueClassesChecked: policy.residueClasses,
      machineBudget,
      memoryPromotions: [],
      salvagedPaths: [],
      cleared: zeroCleared,
      residueFound: [],
      stepErrors: [],
    };
  }

  const stepErrors: string[] = [];
  const memoryPromotions: string[] = [];
  let salvagedPaths: string[] = [];
  let baseBranchForWorktree = target.worktree?.baseBranch ?? 'main';

  // Salvage dirty commits/uncommitted diff BEFORE mutating git state; never destroy un-salvaged work on error.
  if (target.worktree) {
    try {
      const salvaged = salvageWorktreeBeforeReset(target.worktree, target.capsuleId, target.jobId);
      salvagedPaths = salvaged.salvagedPaths;
      baseBranchForWorktree = salvaged.baseBranch;
    } catch (err) {
      const msg = err instanceof SalvageFailedError ? err.message : errorMessage(err);
      return {
        schemaVersion: 1,
        capsuleId: target.capsuleId,
        kind: target.kind,
        mode,
        jobId: target.jobId,
        reuseCount,
        at,
        verdict: 'aborted-salvage-failed',
        reusable: false,
        downgradedToDestroy: false,
        dormancyClean: false,
        residueClassesChecked: policy.residueClasses,
        machineBudget,
        memoryPromotions,
        salvagedPaths,
        cleared: zeroCleared,
        residueFound: [],
        stepErrors: [msg],
      };
    }
  }

  let contextMemoCleared = 0;
  let processesStopped = 0;
  let worktreeReset = false;
  let tempPathsRemoved = 0;
  let cachePathsRemoved = 0;
  let socketPathsRemoved = 0;
  let portsClosed = 0;
  let envKeysCleared = 0;
  let leasesRevoked = 0;
  let secretFilesRemoved = 0;
  let browserSessionsClosed = 0;
  let mcpConnectionsClosed = 0;
  let registryRowsDeleted = 0;
  let claimsReleased = 0;

  // 1. context-memo: promote lessons to elanous memory, then empty context & memos
  if (target.contextMemo) {
    const ctx = target.contextMemo;
    try {
      const extracted = ctx.extractLessons ? await ctx.extractLessons() : distillDefaultLessons(ctx);
      if (extracted.length > 0) {
        if (ctx.promoteLessons) {
          await ctx.promoteLessons(extracted, { capsuleId: target.capsuleId, jobId: target.jobId, at });
        }
        if (ctx.memoryPromotionPath) {
          mkdirSync(dirname(ctx.memoryPromotionPath), { recursive: true });
          for (const lesson of extracted) {
            appendFileSync(
              ctx.memoryPromotionPath,
              `${JSON.stringify({ capsuleId: target.capsuleId, jobId: target.jobId, at, lesson })}\n`,
              'utf8',
            );
          }
        }
        memoryPromotions.push(...extracted);
      }
      const countBefore = (ctx.messages?.length ?? 0) + (ctx.workingMemos?.length ?? 0) + (ctx.lessonCandidates?.length ?? 0);
      if (ctx.messages) ctx.messages.length = 0;
      if (ctx.workingMemos) ctx.workingMemos.length = 0;
      if (ctx.lessonCandidates) ctx.lessonCandidates.length = 0;
      if (ctx.clearContext) await ctx.clearContext();
      for (const memoPath of ctx.memoPaths ?? []) {
        if (existsSync(memoPath)) {
          rmSync(memoPath, { recursive: true, force: true });
          contextMemoCleared += 1;
        }
      }
      contextMemoCleared += countBefore;
    } catch (err) {
      stepErrors.push(`context-memo:${errorMessage(err)}`);
    }
  }

  // 2. process: exact PID/PGID stop (0 orphans)
  if (target.processes) {
    for (const proc of target.processes.targets ?? []) {
      try {
        await stopProcessTarget(proc, policy, target.processes.stopProcess);
        processesStopped += 1;
      } catch (err) {
        stepErrors.push(`process:${proc.pid}:${errorMessage(err)}`);
      }
    }
  }

  // 3. worktree: reset cleanly to main or recreate after salvage succeeded
  if (target.worktree) {
    try {
      await resetCleanWorktree(target.worktree, baseBranchForWorktree);
      worktreeReset = true;
    } catch (err) {
      stepErrors.push(`worktree:${errorMessage(err)}`);
    }
  }

  // 4. temp-cache-port-socket
  if (target.artifacts) {
    for (const p of target.artifacts.tempPaths ?? []) {
      try {
        if (existsSync(p)) {
          rmSync(p, { recursive: true, force: true });
          tempPathsRemoved += 1;
        }
      } catch (err) {
        stepErrors.push(`temp:${p}:${errorMessage(err)}`);
      }
    }
    for (const p of target.artifacts.cachePaths ?? []) {
      try {
        if (existsSync(p)) {
          rmSync(p, { recursive: true, force: true });
          cachePathsRemoved += 1;
        }
      } catch (err) {
        stepErrors.push(`cache:${p}:${errorMessage(err)}`);
      }
    }
    for (const p of target.artifacts.socketPaths ?? []) {
      try {
        if (existsSync(p)) {
          rmSync(p, { recursive: true, force: true });
          socketPathsRemoved += 1;
        }
      } catch (err) {
        stepErrors.push(`socket:${p}:${errorMessage(err)}`);
      }
    }
    for (const bound of target.artifacts.ports ?? []) {
      try {
        await bound.close?.();
        portsClosed += 1;
      } catch (err) {
        stepErrors.push(`port:${bound.host}:${bound.port}:${errorMessage(err)}`);
      }
    }
  }

  // 5. env-secret-lease
  if (target.envSecrets) {
    const store = target.envSecrets.envStore ?? process.env;
    for (const leaseId of target.envSecrets.leaseIds ?? []) {
      try {
        await target.envSecrets.revokeLease?.(leaseId);
        leasesRevoked += 1;
      } catch (err) {
        stepErrors.push(`lease:${leaseId}:${errorMessage(err)}`);
      }
    }
    for (const key of target.envSecrets.envKeys ?? []) {
      if (store[key] !== undefined) {
        delete store[key];
        envKeysCleared += 1;
      }
    }
    for (const secretPath of target.envSecrets.secretFiles ?? []) {
      try {
        if (existsSync(secretPath)) {
          rmSync(secretPath, { recursive: true, force: true });
          secretFilesRemoved += 1;
        }
      } catch (err) {
        stepErrors.push(`secret-file:${secretPath}:${errorMessage(err)}`);
      }
    }
  }

  // 6. browser-mcp-session
  if (target.sessions) {
    for (const sessionId of target.sessions.browserSessionIds ?? []) {
      try {
        await target.sessions.closeBrowserSession?.(sessionId);
        browserSessionsClosed += 1;
      } catch (err) {
        stepErrors.push(`browser:${sessionId}:${errorMessage(err)}`);
      }
    }
    for (const connId of target.sessions.mcpConnectionIds ?? []) {
      try {
        await target.sessions.closeMcpConnection?.(connId);
        mcpConnectionsClosed += 1;
      } catch (err) {
        stepErrors.push(`mcp:${connId}:${errorMessage(err)}`);
      }
    }
  }

  // 7. registry-claim
  if (target.registry) {
    if (target.registry.store) {
      for (const workerId of target.registry.workerIds ?? []) {
        try {
          if (target.registry.store.deleteWorker(workerId)) registryRowsDeleted += 1;
        } catch (err) {
          stepErrors.push(`registry:${workerId}:${errorMessage(err)}`);
        }
      }
    }
    for (const claimKey of target.registry.claimKeys ?? []) {
      try {
        await target.registry.releaseClaim?.(claimKey);
        claimsReleased += 1;
      } catch (err) {
        stepErrors.push(`claim:${claimKey}:${errorMessage(err)}`);
      }
    }
  }

  // Mandatory independent post-launder probe (`잔해 스캔 = 0`)
  const residueFound = await scanCapsuleResidue(target, { policy });
  const cleanZero =
    residueFound.length === 0
    && stepErrors.length === 0
    && machineBudget.withinBudget;

  let downgradedToDestroy = false;
  let verdict: LaunderVerdict = mode === 'dormant' ? 'dormant-clean' : 'reusable-clean';
  if (!cleanZero) {
    downgradedToDestroy = true;
    verdict = 'downgraded-to-destroy';
    await destroyCapsuleInstance(target, policy);
  }

  return {
    schemaVersion: 1,
    capsuleId: target.capsuleId,
    kind: target.kind,
    mode,
    jobId: target.jobId,
    reuseCount,
    at,
    verdict,
    reusable: mode === 'reuse-warm' && cleanZero,
    downgradedToDestroy,
    dormancyClean: cleanZero,
    residueClassesChecked: policy.residueClasses,
    machineBudget,
    memoryPromotions,
    salvagedPaths,
    cleared: {
      contextMemoCleared,
      lessonsPromoted: memoryPromotions.length,
      processesStopped,
      worktreeReset,
      tempPathsRemoved,
      cachePathsRemoved,
      socketPathsRemoved,
      portsClosed,
      envKeysCleared,
      leasesRevoked,
      secretFilesRemoved,
      browserSessionsClosed,
      mcpConnectionsClosed,
      registryRowsDeleted,
      claimsReleased,
    },
    residueFound,
    stepErrors,
  };
}

/**
 * Shared contract entrypoint unifying elanous organ dormancy (`엘란 휴면(잔해 0)`) and
 * `#42087` cleanup stage under the identical 7-class launder + zero-residue gate.
 */
export async function launderForDormancy(
  target: Omit<LaunderTarget, 'mode'>,
  options: LaunderOptions = {},
): Promise<LaunderReceipt> {
  return launderCapsule({ ...target, mode: 'dormant' }, options);
}

export function formatLaunderReceiptSummary(receipt: LaunderReceipt): string {
  return [
    `capsule=${receipt.capsuleId}`,
    `kind=${receipt.kind}`,
    `mode=${receipt.mode}`,
    `verdict=${receipt.verdict}`,
    `reusable=${String(receipt.reusable)}`,
    `downgradedToDestroy=${String(receipt.downgradedToDestroy)}`,
    `dormancyClean=${String(receipt.dormancyClean)}`,
    `residue=${receipt.residueFound.length}`,
    `salvaged=${receipt.salvagedPaths.length}`,
    `lessons=${receipt.memoryPromotions.length}`,
  ].join(' · ');
}
