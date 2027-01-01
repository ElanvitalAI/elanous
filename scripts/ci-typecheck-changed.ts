/** Changed-file tsc gate with a visible ratchet for pre-existing test-only debt. */
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import {
  TYPECHECK_GATE_CONFIG,
  classifyTypecheckErrors,
  diffTypecheckDiagnostics,
  normalizeTypecheckPath,
  parseTypecheckErrors,
  readTestTypecheckBaseline,
  type TypecheckError,
} from '../src/typecheck-ratchet.js';
import { debug } from '../src/debug/log.js';
import { reverseImportAffectedRoots, type AffectedRoots } from '../src/self-implement/pwa-import-graph.js';
import {
  ROOT_PLACEHOLDER,
  baselineCacheEnabled,
  computeBaselineCacheKey,
  workingTreeInstallKey,
  lookupBaselineCache,
  storeBaselineCache,
  toPlaceholderPaths,
  type BaselineCacheOptions,
} from './tsc-baseline-cache.js';
import { TSC_OOM_RETRY_HEAP_MB, TSC_HEAP_MB, tscEnv } from '../src/typecheck-ratchet.js';
import { runIncrementalCachedTsc } from './tsc-incremental-cache.js';
import { placementRemoteHosts, type GateRemoteFlags } from '../src/self-implement/gate-remote.js';
import type { SlotCompiler, SlotKind } from '../src/kit/tsc-radius/index.js';
import { loadTscRadiusPolicy, resolveCompiler, withTscSlot } from '../src/kit/tsc-radius/live.js';
import { buildOverlay } from './land/tsc-dts-overlay.js';
import { ensureDts } from './land/tsc-dts-cache.js';

/** Inherited GIT_DIR / GIT_WORK_TREE would make `--cwd <other tree>` still read the launcher's repo. */
function gitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  return env;
}

/**
 * tsc 를 띄울 env — 호출자(runTsc)가 넘긴 env(= tscEnv · 20GB 힙)를 «바탕»으로 GIT_* 만 걷는다.
 * 🩸 2026-10-09: 이 자리가 `env: gitEnv()`(process.env 바탕)로 덮어 tscEnv 의 힙이 사라졌다 → 호스트 재게이트 tsc 가
 *   ≈4GB(V8 기본)에서 OOM · merge-ready 자식이 `host-regate-failed` 로 «실패» 기록(오늘 5건).
 */
export function tscExecEnv(callerEnv: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  return gitEnv(callerEnv ?? tscEnv());
}

/** git 조회용 — 명령 실패는 호출자가 빈 출력과 구분할 수 있게 전파한다. */
function sh(cmd: string, cwd = process.cwd()): string {
  // maxBuffer 64MB 명시 — 기본 1MB는 게이트 병합 상태(merge-main 뒤)의 3점 --name-only diff를 못 담는다.
  // 출처: #39891 r9 PREGATE-RED/39891-d90aa144e8b1-msb1-181719 — «git diff --name-only <base>...HEAD»가
  // spawnSync /bin/sh ENOBUFS로 죽어 «변경 파일 수집 실패» fail-closed(병합 상태 diff 실측 1,090,027바이트 계열).
  // 선례: runGitDiffQuery 64MB(#39985)·아래 tsc 실행부 64MB(2026-08-28).
  return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], cwd, env: gitEnv(), maxBuffer: 64 * 1024 * 1024 });
}

export type TscRun = { out: string; ran: boolean; why?: string; exitCode?: number };

export { TSC_HEAP_MB, TSC_OOM_RETRY_HEAP_MB, tscEnv } from '../src/typecheck-ratchet.js';
/** V8 힙 부족의 얼굴 — 「타입 에러」와 «다른 값»이다. */
const OOM = /heap out of memory|Ineffective mark-compacts near heap limit/;
// source: .rules/30-harness/testing-gates.md
const COMPILER_EXCERPT_LINES = 4;
// source: .rules/30-harness/testing-gates.md
const COMPILER_EXCERPT_CHARS = 300;

function formatCompilerOutputExcerpt(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';
  const joined = lines.slice(0, COMPILER_EXCERPT_LINES).join(' | ');
  const suffix = lines.length > COMPILER_EXCERPT_LINES ? ' | ...' : '';
  const combined = `${joined}${suffix}`;
  return combined.length > COMPILER_EXCERPT_CHARS
    ? `${combined.slice(0, COMPILER_EXCERPT_CHARS - 3)}...`
    : combined;
}

/** tsc 실행 결과 — 실행 여부와 진단 출력을 분리한다. */
export function runTsc(cmd: string, exec = execSync, headOutput?: string): TscRun {
  type Attempt = { out: string; error?: { status?: number | null; signal?: string | null; code?: string } };
  const run = (env: NodeJS.ProcessEnv): Attempt => {
    // A pregate group kill discards execSync's pipes. Let the head compiler write
    // directly to worker-owned storage. Baseline runs never receive this path.
    if (headOutput) {
      const fd = openSync(headOutput, 'w');
      try {
        exec(cmd, { stdio: ['ignore', fd, fd], env });
        return { out: readFileSync(headOutput, 'utf8') };
      } catch (error) {
        return { out: readFileSync(headOutput, 'utf8'), error: error as NonNullable<Attempt['error']> };
      } finally { closeSync(fd); }
    }
    try {
      const out = exec(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env, maxBuffer: 64 * 1024 * 1024 }) as unknown as string;
      return { out: String(out ?? '') };
    } catch (error: unknown) {
      const e = error as { status?: number | null; signal?: string | null; stdout?: string; stderr?: string; code?: string };
      return { out: `${e.stdout ?? ''}${e.stderr ?? ''}`, error: e };
    }
  };
  const result = (attempt: Attempt, env: NodeJS.ProcessEnv): TscRun => {
    const { out, error: e } = attempt;
    if (OOM.test(out)) return { out, ran: false, why: `tsc 가 V8 힙 부족(OOM)으로 죽었다 — 타입 에러가 아니다 (NODE_OPTIONS=${env.NODE_OPTIONS})` };
    if (!e) return { out, ran: true, exitCode: 0 };
    if (e.signal || e.code === 'ENOENT' || e.status === null || e.status === undefined) {
      return { out, ran: false, why: `tsc 실행 실패 (signal=${String(e.signal)} code=${String(e.code)} status=${String(e.status)})` };
    }
    if (e.status !== 1 && e.status !== 2) return { out, ran: false, why: `tsc 종료코드 ${e.status}` };
    if (/error TS\d+/.test(out) && parseTypecheckErrors(out).length === 0) {
      const excerpt = formatCompilerOutputExcerpt(out);
      return {
        out,
        ran: false,
        why: excerpt
          ? `tsc 가 에러를 냈으나 파서가 한 건도 읽지 못했다(형식 불일치): ${excerpt}`
          : 'tsc 가 에러를 냈으나 파서가 한 건도 읽지 못했다(형식 불일치)',
      };
    }
    if (!/error TS\d+/.test(out)) {
      const excerpt = formatCompilerOutputExcerpt(out);
      const baseWhy = `tsc 가 종료코드 ${e.status} 로 끝났는데 TS 진단이 한 건도 없다(래퍼 실패로 본다)`;
      return { out, ran: false, why: excerpt ? `${baseWhy}: ${excerpt}` : baseWhy };
    }
    return { out, ran: true, exitCode: e.status };
  };

  const initialEnv = tscEnv();
  const initial = run(initialEnv);
  if (!OOM.test(initial.out)) return result(initial, initialEnv);

  const retryEnv = {
    ...initialEnv,
    NODE_OPTIONS: `${(initialEnv.NODE_OPTIONS ?? '').replace(/--max-old-space-size(?:=|\s+)\d+/g, '').trim()} --max-old-space-size=${TSC_OOM_RETRY_HEAP_MB}`.trim(),
  };
  const retryResult = result(run(retryEnv), retryEnv);
  debug.log('harness.host-regate', 'tsc-oom-retry', {
    heapFrom: TSC_HEAP_MB,
    heapTo: TSC_OOM_RETRY_HEAP_MB,
    result: retryResult,
  });
  return retryResult;
}

export const MAIN_TYPECHECK_INTERVAL_MINUTES = 30;
export const MAIN_TYPECHECK_CRON = '*/30 * * * *';
export const MAIN_TYPECHECK_CONFIGS = ['tsconfig.pwa-env.json', 'apps/pwa/tsconfig.json'] as const;

export type MainTypecheckStatus = 'pass' | 'fail' | 'unmeasured';
export interface MainTypecheckIncident {
  id: string;
  commit: string;
  pr: number | null;
  diagnostics: TypecheckError[];
  openedAt: string;
}
export interface MainTypecheckResult {
  commit: string;
  status: MainTypecheckStatus;
  pr: number | null;
  diagnostics: TypecheckError[];
  incidentId: string | null;
  reason?: string;
  line: string;
  checkedAt: string;
}
export interface MainTypecheckLedger {
  schema: 1;
  commits: Record<string, MainTypecheckResult>;
  incidents: MainTypecheckIncident[];
}
export interface MainTypecheckCycleIo {
  cwd?: string;
  statePath?: string;
  now?: () => Date;
  host?: string;
  isHeadquarters?: (host: string, cwd: string) => boolean;
  head?: () => string;
  originatingPr?: (commit: string) => number | undefined;
  buildPwa?: () => TscRun;
  runTscCmd?: (command: string) => TscRun;
  log?: (line: string) => void;
}

type MainTypecheckCycleReturn = MainTypecheckResult & { reused?: boolean };

function mainTypecheckStatePath(cwd: string, io: MainTypecheckCycleIo): string {
  return io.statePath ?? process.env.ELANOUS_MAIN_TYPECHECK_STATE ?? join(homedir(), '.elanous', 'main-typecheck.json');
}

function readMainTypecheckLedger(path: string): MainTypecheckLedger {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schema: 1, commits: {}, incidents: [] };
    throw error;
  }
  const value = JSON.parse(raw) as Partial<MainTypecheckLedger> | null;
  if (value?.schema === 1 && value.commits && typeof value.commits === 'object' && !Array.isArray(value.commits) && Array.isArray(value.incidents)) return value as MainTypecheckLedger;
  throw new Error('main typecheck ledger has an unknown schema');
}

function writeMainTypecheckLedger(path: string, ledger: MainTypecheckLedger): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(ledger, null, 2)}
`);
  renameSync(temp, path);
}

function diagnosticKey(error: TypecheckError): string {
  return `${error.file}:${error.line}`;
}

function uniqueTypecheckErrors(errors: readonly TypecheckError[]): TypecheckError[] {
  const seen = new Set<string>();
  return errors.filter((error) => {
    const key = diagnosticKey(error);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function commitPrFromMessage(message: string): number | undefined {
  const match = message.match(/(?:PR\s*#|#)(\d{2,})/i);
  return match ? Number(match[1]) : undefined;
}

type MainTypecheckLockOwner = {
  pid: number;
  host: string;
  token: string;
  startedAt: string;
};

type LockAcquireResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'cycle-in-progress' }
  | { ok: false; reason: string; ioError: true };

type LockInspectResult =
  | { status: 'missing' }
  | { status: 'malformed' }
  | { status: 'owner'; owner: MainTypecheckLockOwner }
  | { status: 'io-error'; message: string };

function tryCreateOwnerLock(path: string, owner: MainTypecheckLockOwner): 'acquired' | 'exists' | { ioError: string } {
  let fd: number;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'exists';
    return { ioError: error instanceof Error ? error.message : String(error) };
  }
  try {
    writeSync(fd, `${JSON.stringify(owner)}\n`);
    return 'acquired';
  } catch (error: unknown) {
    try { unlinkSync(path); } catch { /* best-effort cleanup if owner write failed */ }
    return { ioError: error instanceof Error ? error.message : String(error) };
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
  }
}

function inspectLockOwner(path: string): LockInspectResult {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' };
    return { status: 'io-error', message: error instanceof Error ? error.message : String(error) };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<MainTypecheckLockOwner> | null;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof parsed.pid === 'number' &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.host === 'string' &&
      parsed.host.length > 0 &&
      typeof parsed.token === 'string' &&
      parsed.token.length > 0 &&
      typeof parsed.startedAt === 'string' &&
      parsed.startedAt.length > 0
    ) {
      return { status: 'owner', owner: parsed as MainTypecheckLockOwner };
    }
    return { status: 'malformed' };
  } catch {
    return { status: 'malformed' };
  }
}

function pidLiveness(pid: number): 'alive' | 'dead' | 'ambiguous' {
  if (!Number.isInteger(pid) || pid <= 0) return 'ambiguous';
  try {
    process.kill(pid, 0);
    return 'alive';
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return 'dead';
    if (code === 'EPERM') return 'alive';
    return 'ambiguous';
  }
}

function releaseOwnedLock(lockPath: string, token: string): void {
  const current = inspectLockOwner(lockPath);
  if (current.status === 'owner' && current.owner.token === token) {
    try { unlinkSync(lockPath); } catch { /* another cleanup already removed the lock */ }
  }
}

function acquireMainTypecheckLock(lockPath: string, host: string, startedAt: string): LockAcquireResult {
  const owner: MainTypecheckLockOwner = { pid: process.pid, host, token: randomUUID(), startedAt };
  const reclaimPath = `${lockPath}.reclaim`;
  // Two attempts handle a transient ENOENT when the previous owner releases between openSync and readFileSync.
  for (let attempt = 0; attempt < 2; attempt++) {
    const created = tryCreateOwnerLock(lockPath, owner);
    if (created === 'acquired') return { ok: true, token: owner.token };
    if (typeof created === 'object') return { ok: false, reason: `unable-to-measure:${created.ioError}`, ioError: true };

    const inspected = inspectLockOwner(lockPath);
    if (inspected.status === 'missing') continue;
    if (inspected.status === 'io-error') {
      return { ok: false, reason: `unable-to-measure:${inspected.message}`, ioError: true };
    }
    if (inspected.status === 'malformed') return { ok: false, reason: 'cycle-in-progress' };
    if (inspected.owner.host !== host) return { ok: false, reason: 'cycle-in-progress' };
    if (pidLiveness(inspected.owner.pid) !== 'dead') return { ok: false, reason: 'cycle-in-progress' };

    const reclaimOwner: MainTypecheckLockOwner = { pid: process.pid, host, token: randomUUID(), startedAt };
    const reclaimCreated = tryCreateOwnerLock(reclaimPath, reclaimOwner);
    if (reclaimCreated === 'exists') return { ok: false, reason: 'cycle-in-progress' };
    if (typeof reclaimCreated === 'object') {
      return { ok: false, reason: `unable-to-measure:${reclaimCreated.ioError}`, ioError: true };
    }
    try {
      const current = inspectLockOwner(lockPath);
      if (current.status === 'io-error') {
        return { ok: false, reason: `unable-to-measure:${current.message}`, ioError: true };
      }
      if (current.status === 'owner') {
        if (current.owner.token !== inspected.owner.token) {
          return { ok: false, reason: 'cycle-in-progress' };
        }
        try {
          unlinkSync(lockPath);
        } catch (error: unknown) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            return { ok: false, reason: `unable-to-measure:${error instanceof Error ? error.message : String(error)}`, ioError: true };
          }
        }
      } else if (current.status === 'malformed') {
        return { ok: false, reason: 'cycle-in-progress' };
      }
      const reacquired = tryCreateOwnerLock(lockPath, owner);
      if (reacquired === 'acquired') return { ok: true, token: owner.token };
      if (typeof reacquired === 'object') {
        return { ok: false, reason: `unable-to-measure:${reacquired.ioError}`, ioError: true };
      }
      return { ok: false, reason: 'cycle-in-progress' };
    } finally {
      releaseOwnedLock(reclaimPath, reclaimOwner.token);
    }
  }
  return { ok: false, reason: 'cycle-in-progress' };
}

/**
 * One non-gating main sweep. The scheduler owns the 30-minute cadence (MAIN_TYPECHECK_CRON);
 * this door owns the once-per-commit ledger, build-generated Next declarations, and incident rule.
 * A failed build/compiler is explicitly `unmeasured`, never a clean result and never a PR gate.
 */
export function runMainTypecheckCycle(io: MainTypecheckCycleIo = {}): MainTypecheckCycleReturn {
  const cwd = io.cwd ?? process.cwd();
  const now = (io.now ?? (() => new Date()))();
  const at = now.toISOString();
  const head = (io.head ?? (() => { try { return sh('git rev-parse HEAD', cwd); } catch { return ''; } }))().trim();
  if (!head) {
    const line = `[main-typecheck] commit=unknown status=unmeasured pr=unknown incidents=0 reason=commit-unavailable`;
    (io.log ?? console.log)(line);
    return { commit: 'unknown', status: 'unmeasured', pr: null, diagnostics: [], incidentId: null, reason: 'commit-unavailable', line, checkedAt: at };
  }
  const statePath = mainTypecheckStatePath(cwd, io);
  const lockPath = `${statePath}.lock`;
  const host = io.host ?? hostname();
  let lockToken: string | undefined;
  try {
    mkdirSync(dirname(statePath), { recursive: true });
    const lock = acquireMainTypecheckLock(lockPath, host, at);
    if (!lock.ok) {
      const line = `[main-typecheck] commit=${head} status=unmeasured pr=unknown incidents=0 reason=${lock.reason}`;
      (io.log ?? console.log)(line);
      return { commit: head, status: 'unmeasured', pr: null, diagnostics: [], incidentId: null, reason: lock.reason, line, checkedAt: at };
    }
    lockToken = lock.token;
    const ledger = readMainTypecheckLedger(statePath);
    const previous = ledger.commits[head];
    if (previous) return { ...previous, reused: true };

  const isHq = io.isHeadquarters ?? ((name, tree) => isHeadquartersTypecheckShell(name, tree));
  const pr = io.originatingPr?.(head)
    ?? (process.env.GITHUB_PR_NUMBER && /^\d+$/.test(process.env.GITHUB_PR_NUMBER) ? Number(process.env.GITHUB_PR_NUMBER) : undefined)
    ?? (() => { try { return commitPrFromMessage(sh(`git log -1 --format=%B ${head}`, cwd)); } catch { return undefined; } })();
  const diagnostics: TypecheckError[] = [];
  let status: MainTypecheckStatus = 'pass';
  let reason: string | undefined;
  if (isHq(host, cwd)) {
    status = 'unmeasured';
    reason = 'headquarters-shell';
  } else {
    const nextEnv = join(cwd, 'apps/pwa', 'next-env.d.ts');
    const build = (io.buildPwa ?? (() => {
      try {
        const out = execSync('bun run build', { cwd: join(cwd, 'apps/pwa'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv(), maxBuffer: 64 * 1024 * 1024 });
        return { out: String(out ?? ''), ran: existsSync(nextEnv), exitCode: 0, ...(existsSync(nextEnv) ? {} : { why: 'next build completed without apps/pwa/next-env.d.ts' }) };
      } catch (error: unknown) {
        const e = error as { stdout?: string; stderr?: string; status?: number | null; signal?: string | null };
        return { out: `${e.stdout ?? ''}${e.stderr ?? ''}`, ran: false, why: `next build unavailable (status=${String(e.status)} signal=${String(e.signal)})` };
      }
    }))();
    if (!build.ran) {
      status = 'unmeasured';
      reason = build.why ?? 'next-build-unavailable';
    } else if (!existsSync(nextEnv)) {
      status = 'unmeasured';
      reason = 'next-env.d.ts-unavailable';
    } else {
      const tscScript = resolveTscScript(cwd);
      const shellArg = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
      const defaultRun = (command: string): TscRun => {
        if (!tscScript) return { out: '', ran: false, why: 'TypeScript execution file unavailable' };
        return runTsc(command,
          ((command, options) => execSync(command, { ...options, cwd, env: tscExecEnv(options?.env) })) as typeof execSync);
      };
      for (const config of MAIN_TYPECHECK_CONFIGS) {
        const result = (io.runTscCmd ?? defaultRun)(`${shellArg(process.execPath)} ${tscScript ? shellArg(tscScript) : "'tsc'"} --noEmit -p ${config}`);
        if (!result.ran) { status = 'unmeasured'; reason = result.why ?? `typecheck-unavailable:${config}`; break; }
        diagnostics.push(...parseTypecheckErrors(result.out));
      }
      if (status !== 'unmeasured') {
        const unique = uniqueTypecheckErrors(diagnostics);
        diagnostics.splice(0, diagnostics.length, ...unique);
        status = unique.length === 0 ? 'pass' : 'fail';
      }
    }
    }
    if (status === 'fail' && pr === undefined) {
      status = 'unmeasured';
      reason = 'originating-pr-unavailable';
    }
    const incidentId = status === 'fail' ? `main-typecheck:${head}` : null;
    if (incidentId && !ledger.incidents.some((incident) => incident.id === incidentId)) {
    ledger.incidents.push({ id: incidentId, commit: head, pr: pr ?? null, diagnostics: [...diagnostics], openedAt: at });
  }
  const line = `[main-typecheck] commit=${head} status=${status} pr=${pr ?? 'unknown'} incidents=${incidentId ? 1 : 0}${reason ? ` reason=${reason}` : ''}`;
  const result: MainTypecheckResult = { commit: head, status, pr: pr ?? null, diagnostics, incidentId, ...(reason ? { reason } : {}), line, checkedAt: at };
  ledger.commits[head] = result;
    writeMainTypecheckLedger(statePath, ledger);
    (io.log ?? console.log)(line);
    return result;
  } catch (error: unknown) {
    const reason = `unable-to-measure:${error instanceof Error ? error.message : String(error)}`;
    const line = `[main-typecheck] commit=${head} status=unmeasured pr=unknown incidents=0 reason=${reason}`;
    (io.log ?? console.log)(line);
    return { commit: head, status: 'unmeasured', pr: null, diagnostics: [], incidentId: null, reason, line, checkedAt: at };
  } finally {
    if (lockToken) releaseOwnedLock(lockPath, lockToken);
  }
}

export type ChangedTsFiles = {
  files: Set<string>;
  base: string;
  baseSource: string;
  head?: string;
  diffFiles?: Set<string>;
  warnings?: string[];
  failures?: { command: string; why: string }[];
};

/** 선택한 base와 파일 수를 함께 보존한다. 0개도 base 기준 관측값이다.
 *  `cwd` 는 착지 트리다 — `pr land --cwd` 가 프로세스 cwd 가 아니라 그 트리를 재게 한다. */
export function changedTsFiles(run: (cmd: string) => string = sh, env: NodeJS.ProcessEnv = process.env, cwd = process.cwd(), baseRef?: string): ChangedTsFiles {
  let base: string;
  let baseSource: string;
  const pinned = baseRef ?? env.TSC_BASE_REF;
  if (pinned) {
    base = pinned;
    baseSource = baseRef ? 'baseRef' : 'TSC_BASE_REF';
  } else if (env.GITHUB_BASE_REF) {
    base = `origin/${env.GITHUB_BASE_REF}`;
    baseSource = 'GITHUB_BASE_REF';
  } else {
    let mergeBase = '';
    try { mergeBase = run('git merge-base HEAD origin/main').trim(); } catch { /* HEAD~1 fallback below */ }
    if (mergeBase) {
      base = mergeBase;
      baseSource = 'merge-base(origin/main)';
    } else {
      base = 'HEAD~1';
      baseSource = 'HEAD~1 fallback (origin/main merge-base unavailable)';
    }
  }

  const failures: { command: string; why: string }[] = [];
  // Revision reads are observational: an unreadable HEAD/base must not turn into a collection failure.
  const quietRevision = (command: string): string => { try { return run(command).trim(); } catch { return ''; } };
  const head = quietRevision('git rev-parse HEAD') || undefined;
  const warnings: string[] = [];
  // base==HEAD ⊕ HEAD 가 origin/main 의 조상(merge-base 가 HEAD 자신) — 아래 수집이 git diff --name-only HEAD
  // (커밋 안 된 변경) ⊕ git ls-files --others(untracked) 를 계속 모으므로 «변경을 셀 수 없다» 판정은
  // 그 수집 결과에 따라 갈린다. 결정만 여기서 미뤄 수집 뒤에 넣는다.
  let uncountableBase: { command: string; why: string } | undefined;
  if (head && quietRevision(`git rev-parse ${base}`) === head) {
    const main = quietRevision('git rev-parse origin/main');
    const merged = main ? quietRevision('git merge-base HEAD origin/main') : '';
    if (merged && merged !== head) {
      warnings.push(`base=${base} 가 HEAD 와 같은 커밋 — origin/main (${main})과 달라 merge-base 로 재계산`);
      base = merged;
      baseSource = 'recomputed merge-base(origin/main)';
    } else if ((merged === head && head) || (!merged && main && main !== head)) {
      uncountableBase = { command: `git rev-parse ${base}`, why: `base 가 HEAD(${head}) 와 같아 변경을 셀 수 없다 — TSC_BASE_REF 로 base 를 주라 (못 셌음 ≠ 0)` };
    }
  }

  const files = new Set<string>();
  const diffFiles = new Set<string>();
  // 커밋 안 된 변경 ⊕ untracked 를 내는 명령 — uncountableBase 판정의 분모다.
  const dirtyCommands = new Set(['git diff --name-only HEAD', 'git ls-files --others --exclude-standard']);
  let dirtyCount = 0;
  const commands = [`git diff --name-only ${base}...HEAD`, 'git diff --name-only HEAD', 'git ls-files --others --exclude-standard'];
  for (const command of commands) {
    const countsDirty = uncountableBase !== undefined && dirtyCommands.has(command);
    try {
      for (const line of run(command).split('\n')) {
        const file = line.trim().replace(/^\.\//, '');
        if (!file) continue;
        const ts = /\.tsx?$/.test(file);
        // A deleted .ts is not a compile candidate, so it must not count as «should have been collected».
        // existsSync is bound to the landing tree — process.cwd() would count the launcher's files.
        const present = existsSync(join(cwd, file));
        if ((!ts || present) && !diffFiles.has(file)) {
          diffFiles.add(file);
          if (countsDirty) dirtyCount += 1;
        }
        if (ts && present) files.add(file);
      }
    } catch (cause) {
      failures.push({ command, why: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  if (uncountableBase) {
    // 커밋 안 된 변경·untracked 를 1개라도 셌으면 그 수(N)와 baseSource 를 경고에 실어 판정을 지속한다 —
    // «못 셌음 ≠ 0» 실패는 둘 다 0일 때만 그대로 남긴다.
    if (dirtyCount > 0) warnings.push(`base=HEAD — 커밋 안 된 변경 ${dirtyCount} 개만 센다 (baseSource=${baseSource})`);
    else failures.push(uncountableBase);
  }
  return { files, base, baseSource, head, diffFiles, warnings, failures };
}

type RequiredExportField = { typeName: string; fieldName: string };
type RemovedExportedSymbol = { name: string; file?: string };
type AddedFunctionParameter = { name: string; from: number; to: number; file?: string };
type RequiredExportFieldCheck = {
  fields: RequiredExportField[];
  removedSymbols: RemovedExportedSymbol[];
  parameterIncreases: AddedFunctionParameter[];
  typeChanges?: Set<string>;
  failure?: string;
};
type ChangedPathResult = {
  fields: RequiredExportField[];
  paths?: Map<string, string>;
  failure?: string;
};
type LiteralUnionMember = { typeName: string; literal: string; propertyName?: string };
type LiteralUnionAddition = LiteralUnionMember & { file: string };
type LiteralUnionRemoval = LiteralUnionMember & { file: string };
type LiteralUnionReference = LiteralUnionRemoval & { referenceFile: string; line: number };
type LiteralUnionMemberCheck = { additions: LiteralUnionAddition[]; removals?: LiteralUnionReference[]; failure?: string };
type RepositorySources = ReadonlyMap<string, string>;
type Field = { optional: boolean; type: string; method?: boolean; methodTypes?: string[] };
type FunctionShape = { parameterCount: number };
type DeclarationShapes = Map<string, Map<string, Field>>;
type LiteralUnions = Map<string, Set<string>>;
type DiscriminantLiterals = Map<string, Map<string, Set<string>>>;
type ExportShape = {
  declarations: DeclarationShapes;
  exported: Set<string>;
  literalUnions: LiteralUnions;
  discriminantLiterals: DiscriminantLiterals;
  discriminantUnions: Set<string>;
  functions: Map<string, FunctionShape>;
  publicExported: Set<string>;
};

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  // computed name(`['required']`·`[7]`)은 정적 문자열·숫자 리터럴이면 그 값이 곧 필드 이름이다.
  // 동적 표현식(`[Symbol.iterator]`·`[key]`)은 이름을 정할 수 없어 제외한다.
  if (ts.isComputedPropertyName(name) && (ts.isStringLiteral(name.expression) || ts.isNumericLiteral(name.expression))) return name.expression.text;
  return undefined;
}

/** object type literal의 멤버를 낸다. 교차 타입(`Base & { … }`)은 각 구성요소를 재귀 순회해 모든
 * object literal의 멤버를 합친다. object가 하나도 없으면(순수 union·문자열·type reference) undefined 로
 * 미지원 문법임을 알린다 — 기존 비-object type alias 처리와 같은 결이다. */
function collectTypeMembers(type: ts.TypeNode | undefined): ts.TypeElement[] | undefined {
  if (!type) return undefined;
  if (ts.isTypeLiteralNode(type)) return [...type.members];
  if (ts.isParenthesizedTypeNode(type)) return collectTypeMembers(type.type);
  if (ts.isIntersectionTypeNode(type)) {
    const collected: ts.TypeElement[] = [];
    let sawObject = false;
    for (const part of type.types) {
      const partMembers = collectTypeMembers(part);
      if (partMembers) { sawObject = true; collected.push(...partMembers); }
    }
    return sawObject ? collected : undefined;
  }
  return undefined;
}

/** 직접 문자열 리터럴 union만 낸다. 괄호는 벗기고, 숫자·식별자·혼합 union은 제외한다. */
function collectStringLiteralUnion(type: ts.TypeNode | undefined): Set<string> | undefined {
  if (!type) return undefined;
  if (ts.isParenthesizedTypeNode(type)) return collectStringLiteralUnion(type.type);
  if (ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal)) return new Set([type.literal.text]);
  if (!ts.isUnionTypeNode(type)) return undefined;
  const literals = new Set<string>();
  for (const part of type.types) {
    const nested = collectStringLiteralUnion(part);
    if (!nested) return undefined;
    for (const literal of nested) literals.add(literal);
  }
  return literals.size > 0 ? literals : undefined;
}

/** object 타입 또는 object union의 각 갈래에서 문자열 리터럴 속성을 속성명별 존재 집합으로 모은다.
 * 단일 object·문자열 판별값 없는 object union은 빈 집합으로 표현해 base의 삭제를 비교할 수 있다. */
function collectDiscriminantLiterals(type: ts.TypeNode | undefined): Map<string, Set<string>> | undefined {
  if (!type) return undefined;
  const branches = ts.isUnionTypeNode(type) ? type.types : [type];
  const literals = new Map<string, Set<string>>();
  let sawObject = false;
  for (const branch of branches) {
    const members = collectTypeMembers(branch);
    if (!members) continue;
    sawObject = true;
    for (const member of members) {
      if (!ts.isPropertySignature(member) || !member.name || !member.type) continue;
      const name = propertyName(member.name);
      if (name === undefined || !ts.isLiteralTypeNode(member.type) || !ts.isStringLiteral(member.type.literal)) continue;
      const values = literals.get(name) ?? new Set<string>();
      values.add(member.type.literal.text);
      literals.set(name, values);
    }
  }
  return sawObject ? literals : undefined;
}

function assertParsed(source: string, fileName: string): void {
  const diagnostics = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.Latest },
    fileName,
    reportDiagnostics: true,
  }).diagnostics?.filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error) ?? [];
  if (diagnostics.length > 0) throw new Error(`TypeScript 파싱 실패: ${ts.flattenDiagnosticMessageText(diagnostics[0]!.messageText, '\n')}`);
}

function hasExportKeyword(node: ts.Node): boolean {
  return Boolean(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword));
}

function hasDefaultKeyword(node: ts.Node): boolean {
  return Boolean(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword));
}

/** 괄호·as·satisfies 는 값을 바꾸지 않으므로 반복해서 벗긴 뒤 함수 여부를 본다. */
function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  for (;;) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

/** `export const { foo, bar: baz, nested: { qux }, ...rest } = source` 의 실제 바인딩 이름을 재귀로 펼친다. */
function collectBindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const names: string[] = [];
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue;
    names.push(...collectBindingNames(element.name));
  }
  return names;
}

function functionDeclKey(statement: ts.FunctionDeclaration): string | undefined {
  return statement.name?.text ?? (hasDefaultKeyword(statement) ? 'default' : undefined);
}

/** A parameter a caller must pass: no `?`, no default value, not a rest parameter (what the emitted .d.ts marks as required). */
function isRequiredParameter(parameter: ts.ParameterDeclaration): boolean {
  return !parameter.questionToken && !parameter.initializer && !parameter.dotDotDotToken;
}

/**
 * REQUIRED parameter count. Adding an optional/default/rest parameter keeps every existing call valid, so it must not promote
 * the gate to a whole-repo check (12-04: #42586 expandHome(path, home = …) → 273 s full tsgo). A new required parameter, or an
 * optional one turned required, still raises the count and promotes.
 */
function functionLikeParameterCount(node: ts.Expression | ts.FunctionDeclaration | undefined): number | undefined {
  if (!node) return undefined;
  const unwrapped = ts.isFunctionDeclaration(node) ? node : unwrapExpression(node);
  if (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped) || ts.isFunctionDeclaration(unwrapped)) return unwrapped.parameters.filter(isRequiredParameter).length;
  return undefined;
}

function recordFunctionShape(functions: Map<string, FunctionShape>, name: string, parameterCount: number): void {
  const previous = functions.get(name);
  if (!previous || parameterCount > previous.parameterCount) functions.set(name, { parameterCount });
}

function recordLocalFunctionShape(
  localFunctions: Map<string, FunctionShape>,
  name: string,
  node: ts.Expression | ts.FunctionDeclaration | undefined,
): void {
  const parameterCount = functionLikeParameterCount(node);
  if (parameterCount === undefined) return;
  recordFunctionShape(localFunctions, name, parameterCount);
}

function bindPublicFunction(
  functions: Map<string, FunctionShape>,
  publicName: string,
  localFunctions: Map<string, FunctionShape>,
  localName: string | undefined,
  node?: ts.Expression | ts.FunctionDeclaration,
): void {
  const fromNode = functionLikeParameterCount(node);
  if (fromNode !== undefined) {
    recordFunctionShape(functions, publicName, fromNode);
    return;
  }
  const resolvedNames: string[] = [];
  if (localName) resolvedNames.push(localName);
  if (node && !ts.isFunctionDeclaration(node)) {
    const unwrapped = unwrapExpression(node);
    if (ts.isIdentifier(unwrapped) && !resolvedNames.includes(unwrapped.text)) resolvedNames.push(unwrapped.text);
  }
  for (const name of resolvedNames) {
    const local = localFunctions.get(name);
    if (local) {
      recordFunctionShape(functions, publicName, local.parameterCount);
      return;
    }
  }
}

function fieldType(member: ts.PropertySignature | ts.MethodSignature, file: ts.SourceFile): string {
  const type = ts.isMethodSignature(member)
    ? ts.factory.createFunctionTypeNode(member.typeParameters, member.parameters, member.type ?? ts.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword))
    : member.type;
  return type && ts.isFunctionTypeNode(type)
    ? ts.createPrinter().printNode(ts.EmitHint.Unspecified, type, file)
    : type?.getText(file) ?? '';
}

/** 선언 멤버와 export 상태를 독립 수집한다. interface declaration merging은 같은 이름의 모든 멤버를 합친다. */
function exportedShapes(source: string, fileName: string): ExportShape {
  assertParsed(source, fileName);
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const declarations: DeclarationShapes = new Map();
  const exported = new Set<string>();
  const publicExported = new Set<string>();
  const literalUnions: LiteralUnions = new Map();
  const discriminantLiterals: DiscriminantLiterals = new Map();
  const discriminantUnions = new Set<string>();
  const functions = new Map<string, FunctionShape>();
  const localFunctions = new Map<string, FunctionShape>();
  const overloadKeys = new Set<string>();
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && !statement.body) {
      const key = functionDeclKey(statement);
      if (key) overloadKeys.add(key);
    }
  }
  for (const statement of file.statements) {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      const typeName = statement.name.text;
      if (ts.isTypeAliasDeclaration(statement)) {
        const literals = collectStringLiteralUnion(statement.type);
        if (literals) literalUnions.set(typeName, literals);
        const discriminants = collectDiscriminantLiterals(statement.type);
        if (discriminants) discriminantLiterals.set(typeName, discriminants);
        if (ts.isUnionTypeNode(statement.type) && statement.type.types.length >= 2 && statement.type.types.every((branch) => collectTypeMembers(branch) !== undefined)) {
          discriminantUnions.add(typeName);
        }
      }
      const members = ts.isInterfaceDeclaration(statement)
        ? [...statement.members]
        : collectTypeMembers(statement.type);
      if (!members) continue;
      const fields = declarations.get(typeName) ?? new Map<string, Field>();
      for (const member of members) {
        if (!(ts.isPropertySignature(member) || ts.isMethodSignature(member)) || !member.name) continue;
        const name = propertyName(member.name);
        if (name !== undefined) {
          const optional = Boolean(member.questionToken);
          const type = fieldType(member, file);
          const previous = fields.get(name);
          if (ts.isMethodSignature(member) && previous?.method && previous.optional === optional) {
            previous.methodTypes?.push(type);
          } else {
            fields.set(name, {
              optional,
              type,
              method: ts.isMethodSignature(member),
              ...(ts.isMethodSignature(member) ? { methodTypes: [type] } : {}),
            });
          }
        }
      }
      declarations.set(typeName, fields);
    } else if (ts.isFunctionDeclaration(statement)) {
      const key = functionDeclKey(statement);
      if (!key) continue;
      // overload가 있으면 본문 없는 공개 시그니처만 비교한다. 구현 전용 매개변수는 API가 아니다.
      if (overloadKeys.has(key) && statement.body) continue;
      recordLocalFunctionShape(localFunctions, key, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) recordLocalFunctionShape(localFunctions, decl.name.text, decl.initializer);
      }
    }
  }
  for (const statement of file.statements) {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      if (hasExportKeyword(statement)) {
        exported.add(statement.name.text);
        // default export의 공개 이름은 로컬 선언명이 아니라 항상 `default`다.
        publicExported.add(hasDefaultKeyword(statement) ? 'default' : statement.name.text);
      }
    } else if (ts.isFunctionDeclaration(statement)) {
      const localName = statement.name?.text;
      const key = functionDeclKey(statement);
      if (hasExportKeyword(statement)) {
        if (hasDefaultKeyword(statement)) {
          publicExported.add('default');
          if (localName) exported.add(localName);
          if (!(key && overloadKeys.has(key) && statement.body)) {
            bindPublicFunction(functions, 'default', localFunctions, localName ?? key, statement);
          }
        } else if (localName) {
          exported.add(localName);
          publicExported.add(localName);
          if (!(overloadKeys.has(localName) && statement.body)) {
            bindPublicFunction(functions, localName, localFunctions, localName, statement);
          }
        }
      }
    } else if (ts.isClassDeclaration(statement)) {
      if (hasExportKeyword(statement)) {
        if (hasDefaultKeyword(statement)) {
          publicExported.add('default');
          if (statement.name) exported.add(statement.name.text);
        } else if (statement.name) {
          exported.add(statement.name.text);
          publicExported.add(statement.name.text);
        }
      }
    } else if (ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) {
      if (statement.name && ts.isIdentifier(statement.name) && hasExportKeyword(statement)) {
        exported.add(statement.name.text);
        publicExported.add(statement.name.text);
      }
    } else if (ts.isVariableStatement(statement) && hasExportKeyword(statement)) {
      for (const decl of statement.declarationList.declarations) {
        for (const bindingName of collectBindingNames(decl.name)) {
          exported.add(bindingName);
          publicExported.add(bindingName);
          bindPublicFunction(
            functions,
            bindingName,
            localFunctions,
            ts.isIdentifier(decl.name) ? bindingName : undefined,
            ts.isIdentifier(decl.name) ? decl.initializer : undefined,
          );
        }
      }
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      publicExported.add('default');
      const unwrapped = unwrapExpression(statement.expression);
      const localName = ts.isIdentifier(unwrapped) ? unwrapped.text : undefined;
      bindPublicFunction(functions, 'default', localFunctions, localName, statement.expression);
    } else if (ts.isExportDeclaration(statement) && statement.exportClause) {
      if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          const publicName = element.name.text;
          const localName = element.propertyName?.text ?? publicName;
          publicExported.add(publicName);
          if (!statement.moduleSpecifier) exported.add(localName);
          bindPublicFunction(functions, publicName, localFunctions, localName);
        }
      } else if (ts.isNamespaceExport(statement.exportClause)) {
        publicExported.add(statement.exportClause.name.text);
      }
    }
  }
  for (const fields of declarations.values()) {
    for (const field of fields.values()) {
      if (field.methodTypes) field.type = [...field.methodTypes].sort().join(' & ');
    }
  }
  return { declarations, exported, literalUnions, discriminantLiterals, discriminantUnions, functions, publicExported };
}

/** Export된 interface 또는 object type alias에서 새 필수 필드만 찾는다.
 * 삭제된 동일 타입 필드는 새 필드 하나만 rename으로 상쇄한다. */
export function requiredExportFieldsAdded(baseSource: string, headSource: string, fileName = 'changed.ts'): RequiredExportField[] {
  const before = exportedShapes(baseSource, fileName);
  const after = exportedShapes(headSource, fileName);
  const added: RequiredExportField[] = [];
  for (const typeName of after.exported) {
    const nextFields = after.declarations.get(typeName);
    if (!nextFields) continue;
    // 선언이 base에 없으면 새 타입이라 기존 사용처가 없으므로 승격하지 않는다.
    // 비공개 선언의 export 전환은 declarations에 남아 있어 이후 실제 추가 멤버를 계속 비교한다.
    const previousFields = before.declarations.get(typeName);
    if (!previousFields) continue;
    const removedTypeCounts = new Map<string, number>();
    for (const [fieldName, field] of previousFields) {
      if (!nextFields.has(fieldName)) removedTypeCounts.set(field.type, (removedTypeCounts.get(field.type) ?? 0) + 1);
    }
    for (const [fieldName, field] of nextFields) {
      if (field.optional || previousFields.has(fieldName)) continue;
      const renamed = removedTypeCounts.get(field.type) ?? 0;
      if (renamed > 0) {
        removedTypeCounts.set(field.type, renamed - 1);
        continue;
      }
      added.push({ typeName, fieldName });
    }
  }
  return added.sort((left, right) => `${left.typeName}.${left.fieldName}`.localeCompare(`${right.typeName}.${right.fieldName}`));
}

/** base에 있던 exported 심볼이 head에서 사라진 경우를 낸다. 이름 변경은 이 갈래로 잡힌다. */
export function removedExportedSymbols(baseSource: string, headSource: string, fileName = 'changed.ts'): RemovedExportedSymbol[] {
  const before = exportedShapes(baseSource, fileName);
  const after = exportedShapes(headSource, fileName);
  return [...before.publicExported].filter((name) => !after.publicExported.has(name)).sort().map((name) => ({ name }));
}

/** exported 함수의 필수 매개변수 개수가 늘어난 경우만 낸다(선택·기본값·rest 매개변수 추가는 호환이라 제외). 본문만 바뀐 동일 시그니처는 집지 않는다. */
export function addedExportedFunctionParameters(baseSource: string, headSource: string, fileName = 'changed.ts'): AddedFunctionParameter[] {
  const before = exportedShapes(baseSource, fileName);
  const after = exportedShapes(headSource, fileName);
  const added: AddedFunctionParameter[] = [];
  for (const name of after.publicExported) {
    const previous = before.functions.get(name);
    const next = after.functions.get(name);
    if (!previous || !next) continue;
    if (!before.publicExported.has(name)) continue;
    if (next.parameterCount > previous.parameterCount) added.push({ name, from: previous.parameterCount, to: next.parameterCount });
  }
  return added.sort((left, right) => left.name.localeCompare(right.name));
}

/** Export된 직접 문자열 리터럴 union type alias에서 head에만 있는 멤버를 낸다.
 * 같은 이름이 base와 head에 모두 있어야 하고, 줄어든 멤버·이름만 바뀐 경우는 세지 않는다. */
export function exportedLiteralUnionMembersAdded(baseSource: string, headSource: string, fileName = 'changed.ts'): LiteralUnionMember[] {
  const before = exportedShapes(baseSource, fileName);
  const after = exportedShapes(headSource, fileName);
  const added: LiteralUnionMember[] = [];
  for (const typeName of after.exported) {
    const nextLiterals = after.literalUnions.get(typeName);
    const previousLiterals = before.literalUnions.get(typeName);
    if (!nextLiterals || !previousLiterals) continue;
    const newcomers = [...nextLiterals].filter((literal) => !previousLiterals.has(literal)).sort();
    const removed = [...previousLiterals].filter((literal) => !nextLiterals.has(literal)).length;
    for (const literal of newcomers.slice(removed)) added.push({ typeName, literal });
  }
  return added.sort((left, right) => `${left.typeName}.${left.literal}`.localeCompare(`${right.typeName}.${right.literal}`));
}

/** Export된 직접 문자열 리터럴 union에서 순수 삭제된 멤버를 낸다. 같은 수의 추가는 rename으로 상쇄한다. */
export function exportedLiteralUnionMembersRemoved(baseSource: string, headSource: string, fileName = 'changed.ts'): LiteralUnionMember[] {
  const before = exportedShapes(baseSource, fileName);
  const after = exportedShapes(headSource, fileName);
  const removed: LiteralUnionMember[] = [];
  for (const typeName of after.exported) {
    const previousLiterals = before.literalUnions.get(typeName);
    const nextLiterals = after.literalUnions.get(typeName);
    if (!previousLiterals || !nextLiterals) continue;
    const deletions = [...previousLiterals].filter((literal) => !nextLiterals.has(literal)).sort();
    const additions = [...nextLiterals].filter((literal) => !previousLiterals.has(literal)).length;
    for (const literal of deletions.slice(additions)) removed.push({ typeName, literal });
  }
  return removed.sort((left, right) => `${left.typeName}.${left.literal}`.localeCompare(`${right.typeName}.${right.literal}`));
}

/** Export된 object 판별 union에서 속성별 문자열 리터럴의 순수 삭제만 낸다. 같은 속성의 동수 추가는 rename으로 상쇄한다. */
export function exportedDiscriminantUnionMembersRemoved(baseSource: string, headSource: string, fileName = 'changed.ts'): LiteralUnionMember[] {
  const before = exportedShapes(baseSource, fileName);
  const after = exportedShapes(headSource, fileName);
  const removed: LiteralUnionMember[] = [];
  for (const typeName of before.exported) {
    if (!after.exported.has(typeName) || !before.discriminantUnions.has(typeName)) continue;
    const previousProperties = before.discriminantLiterals.get(typeName);
    if (!previousProperties) continue;
    const nextProperties = after.discriminantLiterals.get(typeName) ?? new Map<string, Set<string>>();
    for (const [propertyName, previousValues] of previousProperties) {
      const nextValues = nextProperties.get(propertyName) ?? new Set<string>();
      const deletions = [...previousValues].filter((literal) => !nextValues.has(literal)).sort();
      const additions = [...nextValues].filter((literal) => !previousValues.has(literal)).length;
      for (const literal of deletions.slice(additions)) removed.push({ typeName, propertyName, literal });
    }
  }
  return removed.sort((left, right) => `${left.typeName}.${left.propertyName}.${left.literal}`.localeCompare(`${right.typeName}.${right.propertyName}.${right.literal}`));
}

function isTestTypeScriptFile(file: string): boolean {
  return /(^|\/)(test|tests|__tests__|spec|__specs__)(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/.test(file);
}

/** 저장소의 비시험 TypeScript 소스를 한 번만 읽는다. */
export function repositoryTypeScriptSources(root = process.cwd()): RepositorySources {
  const files = execFileSync('git', ['ls-files', '--', '*.ts', '*.tsx', '*.mts', '*.cts'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((file) => file && !isTestTypeScriptFile(file)).sort();
  return new Map(files.map((file) => [file, readFileSync(join(root, file), 'utf8')]));
}

/** 삭제 리터럴과 일치하는 비시험 소스의 문자열 리터럴 위치를 파일:줄로 낸다. */
export function literalUnionReferencesInSource(removals: readonly LiteralUnionRemoval[], changed: ReadonlySet<string>, sources: RepositorySources): LiteralUnionReference[] {
  const deletedByLiteral = new Map<string, LiteralUnionRemoval[]>();
  for (const removal of removals) deletedByLiteral.set(removal.literal, [...(deletedByLiteral.get(removal.literal) ?? []), removal]);
  const references: LiteralUnionReference[] = [];
  for (const [referenceFile, source] of [...sources].sort(([left], [right]) => left.localeCompare(right))) {
    if (changed.has(referenceFile) || isTestTypeScriptFile(referenceFile)) continue;
    const ast = ts.createSourceFile(referenceFile, source, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node)) {
        for (const removal of deletedByLiteral.get(node.text) ?? []) {
          references.push({ ...removal, referenceFile, line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1 });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  return references.sort((left, right) => `${left.file}:${left.typeName}:${left.literal}:${left.referenceFile}:${left.line}`.localeCompare(`${right.file}:${right.typeName}:${right.literal}:${right.referenceFile}:${right.line}`));
}

type GitFileReader = (ref: string, path: string) => { ok: boolean; out: string; why?: string; missing?: boolean };
type GitRunner = (command: string, args: string[], options: Parameters<typeof execFileSync>[2]) => unknown;

/** Git pathspec을 셸 문자열로 조립하지 않아 공백·특수문자·rename 전 경로도 안전하게 읽는다. */
export function readGitFile(ref: string, path: string, run: GitRunner = execFileSync): ReturnType<GitFileReader> {
  try {
    // Match other gate Git reads: the default 1 MiB buffer rejects large source files.
    return { ok: true, out: run('git', ['show', `${ref}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }) as string };
  } catch (error: unknown) {
    const e = error as { status?: number | null; stderr?: string; code?: string; message?: string };
    const why = (e.stderr ?? '').trim() || (e.code ? `git show 실행 실패 (${e.code}): ${e.message ?? ''}` : `git show 종료코드 ${String(e.status)}`);
    // git show는 객체/revision 오류와 path 부재 모두 128을 쓴다. path 부재 문면만 정상적인 새 파일로 허용한다.
    const missing = e.status === 128 && /Path ['"].+['"] does not exist in ['"]?.+['"]?|exists on disk, but not in|fatal: path .+ does not exist/i.test(why);
    return { ok: false, out: '', missing, why };
  }
};

function applyChangedPathStatus(out: string, paths: Map<string, string>): string | undefined {
  const tokens = out.split('\0');
  for (let index = 0; index < tokens.length - 1;) {
    const status = tokens[index++]!;
    if (!status) continue;
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = tokens[index++]; const newPath = tokens[index++];
      if (!oldPath || !newPath) return 'git rename diff 형식을 읽지 못했다';
      paths.set(newPath, paths.get(oldPath) ?? oldPath);
      paths.delete(oldPath);
    } else {
      const path = tokens[index++];
      if (!path) return 'git diff 경로를 읽지 못했다';
      if (!paths.has(path)) paths.set(path, path);
    }
  }
}

/**
 * 🩸 2026-11-24 출처: #39891 r4~r7(#140964·#141389) — changedPathPairs의 git diff 스폰이
 *    호스트 부하 시 신호 사망(«종료코드 null»)·«종료코드 0» 파이프/스폰 예외로 일회 실패해
 *    재시도 없이 fail-closed로 죽어 4회 연속 게이트 RED가 됐다. 한 조회를 같은 인자로 재시도한다.
 */
const GIT_DIFF_ATTEMPTS = 3;
const GIT_DIFF_RETRY_BACKOFF_MS = 200;

/** 동기 재시도 사이의 짧은 대기 — Atomics.wait 불가 환경이면 즉시 재시도한다. */
function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* 대기 실패 시 즉시 재시도 */
  }
}

type GitDiffQuery = { out?: string; failure?: string };

/** git diff 한 번 — throw를 즉시 실패로 올리지 않고 {out | failure}로 돌려준다. */
function runGitDiffQuery(run: GitRunner, args: string[]): GitDiffQuery {
  try {
    // maxBuffer 64MB 명시 — 기본 1MB는 게이트 병합 상태(merge-main 뒤)의 대형 3점 diff를 못 담는다.
    // 출처: #39891 r4~r8 5연속 «종료코드 null»(r8 PREGATE-RED/…-172118 재시도 3회 전부 동일 사망) —
    // 병합 상태 diff 실측 1,090,027바이트 > 기본 1,048,576 → 스폰 kill. 선례: 아래 tsc 실행부 64MB.
    return { out: String(run('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }) ?? '') };
  } catch (error: unknown) {
    const e = error as { status?: number | null; stdout?: string; stderr?: string };
    // exit 0으로 throw한 실행(파이프·스폰 예외)은 실제로는 성공했다 — stdout을 성공 출력으로 파싱한다.
    if (e.status === 0 && typeof e.stdout === 'string') return { out: e.stdout };
    return { failure: (e.stderr ?? '').trim() || `종료코드 ${String(e.status)}` };
  }
}

/** base→HEAD·staged·worktree 세 diff의 rename 사슬을 합쳐 현재 경로를 기준 revision 경로까지 보존한다. */
export function changedPathPairs(base: string, run: GitRunner = execFileSync): ChangedPathResult {
  try {
    const paths = new Map<string, string>();
    const commands = [
      ['diff', '--name-status', '-z', '--find-renames', `${base}...HEAD`],
      ['diff', '--name-status', '-z', '--find-renames', '--cached'],
      ['diff', '--name-status', '-z', '--find-renames'],
    ];
    for (const args of commands) {
      let out: string | undefined;
      let lastFailure: string | undefined;
      for (let attempt = 1; attempt <= GIT_DIFF_ATTEMPTS; attempt++) {
        const once = runGitDiffQuery(run, args);
        if (once.out !== undefined) {
          out = once.out;
          break;
        }
        lastFailure = once.failure;
        if (attempt < GIT_DIFF_ATTEMPTS) sleepSync(GIT_DIFF_RETRY_BACKOFF_MS);
      }
      // 세 시도 전부 throw했다 — stderr 본문을 그대로 failure에 보존해 fail-closed한다.
      if (out === undefined) return { fields: [], failure: `git 변경 경로 조회 실패(${GIT_DIFF_ATTEMPTS}회 재시도): ${lastFailure}` };
      const failure = applyChangedPathStatus(out, paths);
      if (failure) return { fields: [], failure };
    }
    return { fields: [], paths };
  } catch (error: unknown) {
    const e = error as { stderr?: string; status?: number };
    return { fields: [], failure: `git 변경 경로 조회 실패: ${(e.stderr ?? '').trim() || `종료코드 ${String(e.status)}`}` };
  }
}

const exportTypePrinter = ts.createPrinter({ removeComments: true });

/** Compare complete declarations so a diff inside a multiline type also counts. */
function exportedTypeDeclarations(source: string, fileName: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const localExports = new Map<string, string[]>();
  for (const statement of file.statements) {
    if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue;
    for (const specifier of statement.exportClause.elements) {
      const localName = (specifier.propertyName ?? specifier.name).text;
      const names = localExports.get(localName) ?? [];
      names.push(specifier.name.text);
      localExports.set(localName, names);
    }
  }
  const declarations: string[] = [];
  const add = (node: ts.Node, localName: string, directName?: string) => {
    const names = new Set(localExports.get(localName));
    if (directName !== undefined) names.add(directName);
    if (names.size === 0) return;
    const printed = exportTypePrinter.printNode(ts.EmitHint.Unspecified, node, file);
    declarations.push(JSON.stringify([[...names].sort(), printed]));
  };
  for (const statement of file.statements) {
    const direct = hasExportKeyword(statement);
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isEnumDeclaration(statement)) {
      add(statement, statement.name.text, direct ? (hasDefaultKeyword(statement) ? 'default' : statement.name.text) : undefined);
    } else if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
      for (const declaration of statement.declarationList.declarations) {
        let initializer = declaration.initializer;
        while (initializer && (ts.isParenthesizedExpression(initializer) || ts.isSatisfiesExpression(initializer))) {
          initializer = initializer.expression;
        }
        if (initializer && ts.isAsExpression(initializer) && ts.isTypeReferenceNode(initializer.type)
          && initializer.type.typeName.getText(file) === 'const') {
          for (const name of collectBindingNames(declaration.name)) add(declaration, name, direct ? name : undefined);
        }
      }
    }
  }
  return declarations.sort();
}

/** 현재 changed-file 목록을 기준 revision의 원본과 비교한다. 관측/파싱 실패는 fail-closed 결과로 보존한다. */
export function requiredExportFieldsInChanges(
  changed: ReadonlySet<string>,
  base: string,
  pathsResult: ChangedPathResult = changedPathPairs(base),
  readBase: GitFileReader = readGitFile,
  readHead = (file: string) => readFileSync(file, 'utf8'),
): RequiredExportFieldCheck {
  if (pathsResult.failure) return { fields: [], removedSymbols: [], parameterIncreases: [], failure: pathsResult.failure };
  const fields: RequiredExportField[] = [];
  const removedSymbols: RemovedExportedSymbol[] = [];
  const parameterIncreases: AddedFunctionParameter[] = [];
  const typeChanges = new Set<string>();
  for (const file of [...changed].sort()) {
    const oldPath = pathsResult.paths?.get(file) ?? file;
    const baseFile = readBase(base, oldPath);
    if (!baseFile.ok && !baseFile.missing) return { fields: [], removedSymbols: [], parameterIncreases: [], failure: `기준 revision 파일을 읽지 못했다(${oldPath}): ${baseFile.why}` };
    try {
      const baseSource = baseFile.ok ? baseFile.out : '';
      const headSource = readHead(file);
      fields.push(...requiredExportFieldsAdded(baseSource, headSource, file));
      if (baseFile.ok) {
        if (JSON.stringify(exportedTypeDeclarations(baseSource, file)) !== JSON.stringify(exportedTypeDeclarations(headSource, file))) {
          typeChanges.add(file);
        }
        removedSymbols.push(...removedExportedSymbols(baseSource, headSource, file).map((symbol) => ({ ...symbol, file })));
        parameterIncreases.push(...addedExportedFunctionParameters(baseSource, headSource, file).map((increase) => ({ ...increase, file })));
      }
    } catch (error: unknown) {
      return { fields: [], removedSymbols: [], parameterIncreases: [], failure: `${file} export 타입 판정 실패: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return { fields, removedSymbols, parameterIncreases, ...(typeChanges.size ? { typeChanges } : {}) };
}

/** 현재 changed-file 목록의 export 문자열 리터럴 union 멤버 증가를 관측한다.
 * 새 파일(base missing)은 비교하지 않는다. 조회·파싱 실패는 fail-closed 결과로 보존한다. */
export function exportedLiteralUnionMembersInChanges(
  changed: ReadonlySet<string>,
  base: string,
  pathsResult: ChangedPathResult = changedPathPairs(base),
  readBase: GitFileReader = readGitFile,
  readHead = (file: string) => readFileSync(file, 'utf8'),
  sources?: RepositorySources | (() => RepositorySources),
): LiteralUnionMemberCheck {
  if (pathsResult.failure) return { additions: [], failure: pathsResult.failure };
  const additions: LiteralUnionAddition[] = [];
  const removals: LiteralUnionRemoval[] = [];
  for (const file of [...changed].sort()) {
    const oldPath = pathsResult.paths?.get(file) ?? file;
    const baseFile = readBase(base, oldPath);
    if (!baseFile.ok && !baseFile.missing) return { additions: [], failure: `기준 revision 파일을 읽지 못했다(${oldPath}): ${baseFile.why}` };
    if (!baseFile.ok && baseFile.missing) continue;
    try {
      const headSource = readHead(file);
      additions.push(...exportedLiteralUnionMembersAdded(baseFile.out, headSource, file).map((member) => ({ ...member, file })));
      removals.push(...exportedLiteralUnionMembersRemoved(baseFile.out, headSource, file).map((member) => ({ ...member, file })));
      removals.push(...exportedDiscriminantUnionMembersRemoved(baseFile.out, headSource, file).map((member) => ({ ...member, file })));
    } catch (error: unknown) {
      return { additions: [], failure: `${file} 리터럴 union 판정 실패: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  if (removals.length === 0) return { additions };
  try {
    return { additions, removals: literalUnionReferencesInSource(removals, changed, typeof sources === 'function' ? sources() : sources ?? repositoryTypeScriptSources()) };
  } catch (error: unknown) {
    return { additions, failure: `저장소 리터럴 참조 탐색 실패: ${error instanceof Error ? error.message : String(error)}` };
  }
}

type ObservedExportFieldCheck = {
  fields: RequiredExportField[];
  removedSymbols?: RemovedExportedSymbol[];
  parameterIncreases?: AddedFunctionParameter[];
  typeChanges?: Set<string>;
  failure?: string;
};

export type BaselineDiagnostics = { diagnostics: TypecheckError[] } | { unavailable: string };

/**
 * Promotion uses a merge-base worktree because only a compiler run against that exact
 * revision distinguishes current caller breakage from inherited debt. A persistent
 * src/scripts baseline would fossilize debt, and importer-test-index is intentionally
 * test-focused rather than a complete exported-symbol importer graph.
 */
/**
 * ⛔ 기준 워크트리의 «절대 경로»를 실제 트리 것으로 되돌린다.
 * 진단 «문면 안»에 rootDir 등의 절대 경로가 실린다(TS6059 가 대표적) — 그대로 두면 워크트리에서 잰
 * 기존 진단이 실제 트리 것과 «영영 다른 키»가 되어 「원래 있던 것」이 「새로 생긴 것」으로 읽힌다.
 * 📏 2026-08-28 실측: 같은 TS6059 가 워크트리에선 rootDir '/private/var/folders/…', 실제 트리에선
 *   '/Users/…/pilot/monad-agent' 로 나와 부채 1건이 FAIL 로 올라왔다.
 * macOS 의 /var → /private/var 심링크 때문에 realpath 형태도 같이 치환한다.
 */
export function rebaseWorktreePaths(diagnostics: readonly TypecheckError[], worktree: string, cwd: string): TypecheckError[] {
  // ⛔ «긴 것부터» 치환한다. /var/... 를 먼저 바꾸면 /private/var/... 안에서 접두 '/private' 만 남아
  //    '/private' + cwd 라는 «없는 경로»가 만들어진다(실측 2026-08-28: 그 상태로 부채가 계속 FAIL 이었다).
  const roots = [...new Set([worktree, (() => { try { return realpathSync(worktree); } catch { return worktree; } })()])]
    .sort((left, right) => right.length - left.length);
  const rebase = (text: string): string => roots.reduce((acc, root) => acc.split(root).join(cwd), text);
  return diagnostics.map((diagnostic) => ({ ...diagnostic, line: rebase(diagnostic.line), file: rebase(diagnostic.file) }));
}

export type BaselineCacheIo = BaselineCacheOptions & { log?: (message: string) => void };

/**
 * 기준 worktree 임시 공간의 루트 — 운영자가 TMPDIR 을 못 박지 않았으면 «호스트 디스크»(/var/tmp)를 먼저 고른다.
 * 🩸 WSL-GATE-ENV(2026-10-17 · elanainuc-wsl): WSL 의 /tmp 는 20GiB tmpfs 인데 기준 checkout 하나로 끝날 수 있다
 *   (`src/self-implement/gate-remote.ts` remoteScript 가 같은 이유로 원격 자식에게 TMPDIR=/var/tmp 를 준다).
 *   이 게이트가 호스트에서 직접 돌 때(self gate --changed · pod) TMPDIR 이 비어 있으면 기준 측정이 같은 tmpfs 에
 *   걸리고, 공간이 차면 mkdtemp 가 ENOSPC 으로 죽는다 — 그 throw 는 readMergeBaseDiagnostics 의 try «밖»이라
 *   게이트가 판정 한 줄 없이 통째로 죽는다. minih 의 /tmp 는 디스크라 같은 head·base 도 0으로 지나간다
 *   (「wsl 환경 실패(minih 는 0)」 · introduced/preexisting 판정 불일치의 몸통).
 * ⛔ TMPDIR 이 이미 정해져 있으면 «그 값»을 그대로 쓴다(원격 러너·운영자 지정이 최우선 · 받은 env 기준). /var/tmp 가 없는 호스트는
 *   오늘 길(tmpdir())로 물러난다 — 이 선택은 진단 내용에 닿지 않는다(rebaseWorktreePaths 가 worktree 경로를
 *   실제 트리로 되돌리고, 캐시는 ROOT_PLACEHOLDER 로 저장한다).
 */
export function baselineWorkspaceRoot(env: NodeJS.ProcessEnv = process.env, present: (path: string) => boolean = existsSync): string {
  if (env.TMPDIR) return env.TMPDIR;
  return present('/var/tmp') ? '/var/tmp' : tmpdir();
}

/**
 * 같은 base 커밋 ⊕ 같은 명령 ⊕ 같은 설정 해시 ⊕ 같은 작업 트리 설치 키면 저장된 진단을 재사용한다(워크트리·tsc 0회).
 * 캐시의 어떤 실패도 던지지 않는다 — miss 로 떨어져 아래 측정이 그대로 돈다.
 */
function lookupCachedBaseline(key: string, command: string, cwd: string, cacheIo: BaselineCacheIo, installKey?: string): BaselineDiagnostics | undefined {
  const lookup = lookupBaselineCache(key, cacheIo);
  const result = lookup.result === 'hit' ? 'hit' : lookup.result === 'corrupt' ? 'corrupt' : 'miss';
  cacheIo.log?.(`[tsc-gate] typecheck baseline-cache ${result === 'hit' ? 'hit' : 'miss'} ${key.slice(0, 12)} installKey ${installKey?.slice(0, 12) ?? 'n/a'}`);
  debug.log('typecheck.gate', 'baseline-cache', { result, key, command, installKey: installKey ?? null });
  if (lookup.result !== 'hit') return undefined;
  return { diagnostics: rebaseWorktreePaths(lookup.diagnostics, ROOT_PLACEHOLDER, cwd) };
}

const GENERATED_BASELINE_CONFIG = /^tsconfig\.(?:gate-roots|gate-desktop|gate-source|pwa-env-roots)\.[^/\\]+\.json$/;

function extractProjectConfigArg(command: string): string | undefined {
  const match = /(?:^|\s)(?:-p|--project)(?:=|\s+)(?:'([^']+)'|"([^"]+)"|(\S+))/.exec(command);
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function readGeneratedBaselineConfig(command: string, cwd: string): { config: string; raw: string } | undefined {
  const config = extractProjectConfigArg(command);
  if (!config || !GENERATED_BASELINE_CONFIG.test(config)) return undefined;
  const src = join(cwd, config);
  if (!existsSync(src)) return undefined;
  try {
    return { config, raw: readFileSync(src, 'utf8') };
  } catch {
    return undefined;
  }
}

function materializeBaselineConfig(
  command: string,
  cwd: string,
  worktree: string,
): { skipEmpty?: true; unavailable?: string } {
  const config = extractProjectConfigArg(command);
  if (!config || !GENERATED_BASELINE_CONFIG.test(config)) return {};
  const src = join(cwd, config);
  const dst = join(worktree, config);
  if (existsSync(dst) || !existsSync(src)) return {};
  let raw: string;
  try {
    raw = readFileSync(src, 'utf8');
  } catch (error) {
    return { unavailable: `Generated config could not be read (${config}): ${error instanceof Error ? error.message : String(error)}` };
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch (error) {
    return { unavailable: `Generated config is invalid JSON (${config}): ${error instanceof Error ? error.message : String(error)}` };
  }
  if (Array.isArray(parsed.files)) {
    const existingFiles = parsed.files.filter((file): file is string => typeof file === 'string' && existsSync(join(worktree, file)));
    if (existingFiles.length === 0) return { skipEmpty: true };
    parsed = { ...parsed, files: existingFiles };
  }
  try {
    writeFileSync(dst, JSON.stringify(parsed, null, 2));
  } catch (error) {
    return { unavailable: `Generated config could not be written to baseline worktree (${config}): ${error instanceof Error ? error.message : String(error)}` };
  }
  return {};
}

export function readMergeBaseDiagnostics(base: string, command: string, cwd = process.cwd(), run = runTsc, cacheIo: BaselineCacheIo = {}, wait: 'required' | 0 = 'required'): BaselineDiagnostics {
  const pwaCheck = command.includes('apps/pwa/tsconfig.json');
  // Older PWA baselines were measured without app-local dependencies.
  // 마커는 반드시 «따옴표 한 단어»여야 한다: normalizeCommand 는 인용되지 않은 metachar(`[`·`]` 등)를 만나면
  // 커맨드 전체를 원문 그대로 돌려보내므로, 워크트리 절대 경로가 키에 그대로 남아 같은 base·다른 트리에서
  // hit 가 0 이 된다(적중 0/150 · 실측 2026-12-08). 따옴표는 파서만 위한 것이고 exec 되지 않는다.
  const pwaInstalled = existsSync(join(cwd, 'apps/pwa/node_modules'));
  const requestedConfig = extractProjectConfigArg(command);
  if (requestedConfig && GENERATED_BASELINE_CONFIG.test(requestedConfig) && !existsSync(join(cwd, requestedConfig))) {
    return { unavailable: `Affected config unavailable: ${requestedConfig} does not exist` };
  }
  const generated = readGeneratedBaselineConfig(command, cwd);
  const generatedTag = generated
    ? ` '[generated-config:${createHash('sha256').update(generated.raw).digest('hex')}]'`
    : '';
  const cacheCommand = `${command} '[matching PWA dependencies v2: ${pwaInstalled ? 'present' : 'absent'}]'${generatedTag}`;
  const cacheKey = baselineCacheEnabled(cacheIo.env ?? process.env) ? computeBaselineCacheKey(base, cacheCommand, cwd, cacheIo) : undefined;
  const installKey = cacheKey ? workingTreeInstallKey(cwd, cacheIo) : undefined;
  if (cacheKey) {
    const cached = lookupCachedBaseline(cacheKey, command, cwd, cacheIo, installKey);
    if (cached) return cached;
  }
  // ⛔ WSL-GATE-ENV: 임시 공간은 baselineWorkspaceRoot 가 고르고, 고른 루트가 못 쓰이면(권한·용량) 오늘 길로
  //    물러난다. mkdtemp 실패가 판정 없이 게이트를 통째로 죽이던 길(ENOSPC · try 밖 throw)을 없앤다.
  //    둘 다 못 쓰이면 던지지 않고 «기준을 못 얻었다»(unavailable)로 판정을 낸다.
  let workspace: string;
  try { workspace = mkdtempSync(join(baselineWorkspaceRoot(cacheIo.env ?? process.env), 'ci-typecheck-baseline-')); }
  catch {
    try { workspace = mkdtempSync(join(tmpdir(), 'ci-typecheck-baseline-')); }
    catch (error) { return { unavailable: `기준 임시 공간을 만들 수 없다: ${error instanceof Error ? error.message : String(error)}` }; }
  }
  const worktree = join(workspace, 'base');
  try {
    execFileSync('git', ['worktree', 'add', '--detach', worktree, base], { cwd, stdio: 'pipe', env: gitEnv() });
    const modules = join(cwd, 'node_modules');
    if (!existsSync(modules)) return { unavailable: `기준 worktree 의존성을 재사용할 수 없다(${modules} 없음)` };
    symlinkSync(modules, join(worktree, 'node_modules'));
    const pwaModules = join(cwd, 'apps/pwa/node_modules');
    if (existsSync(pwaModules)) {
      if (!existsSync(join(worktree, 'apps/pwa'))) return { unavailable: 'Baseline measurement mismatch: PWA directory is missing from the base worktree' };
      symlinkSync(pwaModules, join(worktree, 'apps/pwa/node_modules'));
    } else if (pwaCheck) {
      return { unavailable: 'PWA dependencies are missing from the target checkout' };
    }
    const materialized = materializeBaselineConfig(command, cwd, worktree);
    if (materialized.unavailable) return { unavailable: materialized.unavailable };
    if (materialized.skipEmpty) return { diagnostics: [] };
    const baselineCommand = command;
    const baselineExec = ((cmd: string, options?: Parameters<typeof execSync>[1]) =>
      // ⛔ maxBuffer 를 명시한다 — 기본 1MB 는 이 저장소의 전체 진단(1,300건 넘음)을 못 담아
      //    ENOBUFS 로 죽고, 그러면 「기준을 못 얻었다」로 떨어져 면제가 통째로 사라진다(실측 2026-08-28).
      execSync(cmd, { ...options, cwd: worktree, maxBuffer: 64 * 1024 * 1024, env: tscEnv() }) as string) as typeof execSync;
    // A baseline cache miss launches a compiler too; it must share the host ledger
    // with the head check. Injected test runners do not launch a real compiler.
    const kind: SlotKind = pwaCheck || command.includes('tsconfig.pwa-env.json') ? 'pwa-env' : 'gate-full';
    const compiler: SlotCompiler = /(?:^|[/\\])bun-check\.ts(?:['"\s]|$)/.test(command) ? 'bun' : /(?:^|[/\\])tsgo(?:['"\s]|$)/.test(command) ? 'tsgo' : 'tsc';
    const measuredRun = run === runTsc
      ? withTscSlot(kind, `pregate-base:${base.slice(0, 12)}`, () => run(baselineCommand, baselineExec), cacheIo.log, compiler, wait)
      : run(baselineCommand, baselineExec);
    const result: TscRun = 'refused' in measuredRun
      ? { ran: false, out: '', why: `baseline compiler slot 없음 — ${measuredRun.refused}` }
      : measuredRun;
    if (!result.ran) {
      const reason = result.why ?? '기준 worktree tsc 실행 실패';
      const excerpt = formatCompilerOutputExcerpt(result.out);
      // source: 내부 문서 `SIMKIT` — keep failure evidence bounded in the handoff.
      const truncated = result.out.trim().length > COMPILER_EXCERPT_CHARS ? ' … [truncated]' : '';
      return {
        unavailable: excerpt && !reason.includes(excerpt) ? `${reason}: ${excerpt}${truncated}` : reason,
      };
    }
    const measured = parseTypecheckErrors(result.out);
    if (cacheKey && !storeBaselineCache(cacheKey, command, toPlaceholderPaths(measured, worktree), cacheIo)) {
      debug.log('typecheck.gate', 'baseline-cache', { result: 'store-failed', key: cacheKey, command });
    }
    return { diagnostics: rebaseWorktreePaths(measured, worktree, cwd) };
  } catch (error) {
    return { unavailable: error instanceof Error ? error.message : String(error) };
  } finally {
    try { execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd, stdio: 'pipe', env: gitEnv() }); }
    catch { /* acquisition failure is rendered by the caller */ }
    rmSync(workspace, { recursive: true, force: true });
  }
}

export type GateIo = {
  changedTsFiles: () => ChangedTsFiles | Set<string>;
  requiredExportFields: (changed: ReadonlySet<string>, base: string) => RequiredExportField[] | ObservedExportFieldCheck;
  literalUnionMembers?: (changed: ReadonlySet<string>, base: string) => LiteralUnionMember[] | LiteralUnionMemberCheck;
  readBaselineDiagnostics?: (base: string, command: string) => BaselineDiagnostics;
  runTscCmd: (cmd: string) => TscRun;
  resolveTscScript?: (cwd: string) => string | undefined;
  /** Landing tree. Git, existsSync, tsc, and the test baseline are measured here — not in process.cwd(). */
  cwd?: string;
  /** Explicit base revision. Same rule as TSC_BASE_REF, without reading the process environment. */
  baseRef?: string;
  /** Source of TSC_GATE_ROOTS / ELANOUS_TSC_AFFECTED_ROOTS. Defaults to process.env. */
  env?: Partial<NodeJS.ProcessEnv>;
  /** Refuse an unbounded root program on the MBP seat before starting tsc. */
  forbidFullLocal?: boolean;
  /** Only pr land may measure a dependency-free target with the installed compiler. */
  allowMissingCheckoutDependencies?: boolean;
  /** Changed gate sources → themselves plus their direct importers. Defaults to the repository import-graph reader. */
  affectedRoots?: (cwd: string, changed: ReadonlySet<string>) => AffectedRoots;
  /** TSC-RADIUS: narrow the PWA env pass to the affected roots. Default = on for real runs, off under an injected runTscCmd (those seams pin commands). */
  narrowPwaEnv?: boolean;
  /** Test seam: the .d.ts overlay of an affected program (live: buildOverlay over the base main's declarations). */
  overlayFor?: (roots: readonly string[], extendsConfig: string, sourcePrefixes: readonly string[]) => { dir: string; config: string } | undefined;
  /** TSC-RADIUS: the tsgo script to judge with first (seam). Default = the pinned tsgo installed in the tree; none under injected runTscCmd. */
  tsgoScript?: string;
  /** The host slot door (seam). Default = the real ledger; none under an injected runTscCmd. */
  withSlot?: typeof withTscSlot;
  log: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
  exit: (code: number) => never;
};

const OUTSIDE_CHANGED_NAME_LIMIT = 5;

/** One observational line for diagnostics dropped because their files are outside the changed set. */
export function formatOutsideChangedWarning(outsideChanged: readonly { file: string; count: number }[]): string {
  const total = outsideChanged.reduce((sum, entry) => sum + entry.count, 0);
  const fileCount = outsideChanged.length;
  const names = outsideChanged.map((entry) => entry.file);
  const shown = names.slice(0, OUTSIDE_CHANGED_NAME_LIMIT);
  const nameText = shown.length < names.length
    ? `${shown.join(', ')} (${shown.length}/${fileCount})`
    : shown.join(', ');
  return `[tsc-gate] ⚠ 변경 파일 밖 진단 ${total}건이 파일 ${fileCount}개에서 버려짐: ${nameText}`;
}

function inspectTscResult(tsc: TscRun, changed: ReadonlySet<string>, baseline: ReadonlyMap<string, number>, error: (message: string) => void, warn: (message: string) => void, wholeRepository = false, excludedPrefixes: readonly string[] = [], includedPrefixes: readonly string[] = [], promotionBaseline?: BaselineDiagnostics, excludeTests = false, requireAllDiagnostics = false, touched: ReadonlySet<string> = changed): boolean {
  if (!tsc.ran) {
    error(`[tsc-gate] ⛔ 실행 판정 실패 — ${tsc.why}`);
    if (tsc.out.trim()) error(tsc.out.trim().slice(0, 2000));
    if (tsc.why?.includes('ENOENT') || tsc.why?.includes('종료코드 127') || /Module not found ["'].*typescript\/bin\/tsc/.test(tsc.out)) error('[tsc-gate] TypeScript 실행 파일을 확인하십시오 — 대상 트리 또는 설치본에서 bun install --frozen-lockfile 뒤 재실행하십시오.');
    error('[tsc-gate] FAIL — tsc 가 정상 실행됐음을 확인할 수 없다(통과로 읽지 않는다).');
    return false;
  }
  const diagnostics = parseTypecheckErrors(tsc.out).filter((diagnostic) =>
    !excludedPrefixes.some((prefix) => diagnostic.file.startsWith(prefix))
      && (!excludeTests || (!isTestTypeScriptFile(diagnostic.file)))
      && (includedPrefixes.length === 0 || includedPrefixes.some((prefix) => diagnostic.file.startsWith(prefix))),
  );
  const baselineDiagnostics = promotionBaseline && 'diagnostics' in promotionBaseline
    ? promotionBaseline.diagnostics.filter((diagnostic) =>
      !excludedPrefixes.some((prefix) => diagnostic.file.startsWith(prefix))
        && (!excludeTests || (!isTestTypeScriptFile(diagnostic.file)))
        && (includedPrefixes.length === 0 || includedPrefixes.some((prefix) => diagnostic.file.startsWith(prefix))),
    )
    : undefined;
  if (promotionBaseline && 'unavailable' in promotionBaseline && diagnostics.some(diagnostic => !touched.has(normalizeTypecheckPath(diagnostic.file)))) {
    error(`[tsc-gate] tsc-baseline-unmeasured — Baseline measurement unavailable: ${promotionBaseline.unavailable}. Diagnostics cannot be classified as new regressions.`);
    return false;
  }
  // A baseline-cache miss still measures the merge base (readMergeBaseDiagnostics). An
  // untouched importer-neighbor test whose errors are already on that base — or a neighbor
  // that is clean locally — is not a new RED, including when an exported-type change
  // promoted the check to the whole repository. A touched file keeps the touch-clean rule:
  // only its recorded baseline count is exempt, and a new error there still fails.
  const neighborDiff = baselineDiagnostics ? diffTypecheckDiagnostics(diagnostics, baselineDiagnostics) : undefined;
  const promotionDiff = wholeRepository ? neighborDiff : undefined;
  // The message-level diff misses a baseline row that only recorded file + code (the merge-base
  // reader keeps the code). An untouched neighbor with that same code is still existing debt.
  const debtKey = (diagnostic: TypecheckError) => `${normalizeTypecheckPath(diagnostic.file)}:${diagnostic.code ?? ''}`;
  // `changed` here is the judged scope, which includes untouched importer tests. Debt is
  // "untouched" only against the files the PR actually edited.
  const untouched = (file: string) => !touched.has(normalizeTypecheckPath(file));
  const baselineDebt = !promotionDiff && baselineDiagnostics
    ? new Set(baselineDiagnostics.filter((diagnostic) => untouched(diagnostic.file)).map(debtKey))
    : undefined;
  const baseDebt = !promotionDiff && neighborDiff
    ? new Set(diagnostics.filter((diagnostic) => untouched(diagnostic.file) && (neighborDiff.existing.some((existing) => existing.line === diagnostic.line) || baselineDebt?.has(debtKey(diagnostic)))).map((diagnostic) => diagnostic.line))
    : undefined;
  // Promotion already subtracted matching messages with multiplicity. A second
  // file/code exemption would hide new errors in untouched consumers.
  const classified = promotionDiff?.added ?? diagnostics.filter((diagnostic) => !baseDebt?.has(diagnostic.line));
  // Without the target declarations, even errors outside changed files can indicate a missing installation.
  const result = classifyTypecheckErrors(classified, wholeRepository || requireAllDiagnostics
    ? new Set(classified.map((diagnostic) => diagnostic.file)) : changed, requireAllDiagnostics ? new Map() : baseline);
  if (baseDebt && baseDebt.size > 0 && (!neighborDiff || neighborDiff.existing.length !== baseDebt.size || neighborDiff.existing.some((diagnostic) => !touched.has(normalizeTypecheckPath(diagnostic.file))))) {
    warn(`[tsc-gate] ⚠ 기준 캐시 없음 — 손대지 않은 이웃의 기존 진단 ${baseDebt.size}건은 새 RED가 아니다 (기준을 다시 쟀다).`);
  }
  if (promotionDiff?.existing.length) {
    const existingByFile = new Map<string, number>();
    for (const diagnostic of promotionDiff.existing) existingByFile.set(diagnostic.file, (existingByFile.get(diagnostic.file) ?? 0) + 1);
    warn(formatOutsideChangedWarning([...existingByFile.entries()].map(([file, count]) => ({ file, count })).sort((left, right) => left.file.localeCompare(right.file))));
  }
  const touchedBaseline = Object.fromEntries([...changed].filter((file) => baseline.has(file)).map((file) => [file, baseline.get(file)]));
  debug.log('typecheck.gate', 'ratchet', {
    changedFiles: [...changed], failing: result.failing.map((entry) => entry.line), exempted: result.exempted.map((entry) => entry.line),
    outsideChanged: result.outsideChanged,
    touchedBaseline, baselineFileCount: baseline.size, baselineErrorTotal: [...baseline.values()].reduce((sum, count) => sum + count, 0),
  }, { level: result.failing.length === 0 ? 'info' : 'warn' });
  if (result.exempted.length > 0) {
    warn(`[tsc-gate] ⚠ 기존 test 타입 부채 ${result.exempted.length}건 면제 (baseline 파일 ${new Set(result.exempted.map((entry) => entry.file)).size}개):`);
    for (const entry of result.exempted) warn('  ' + entry.line);
  }
  if (result.outsideChanged.length > 0) warn(formatOutsideChangedWarning(result.outsideChanged));
  if (result.failing.length === 0) return true;
  const failureScope = wholeRepository ? '저장소 전체 범위' : requireAllDiagnostics ? '대상 트리 타입 진단' : '변경 파일';
  error(`\n[tsc-gate] FAIL — ${failureScope}에 타입 에러 ${result.failing.length}건:`);
  for (const entry of result.failing) error('  ' + entry.line);
  error('\n건드린 src/scripts 파일과 baseline 밖 test 파일은 tsc 클린이어야 합니다(touch-clean).');
  return false;
}

/** Observation threshold only: a large affected program is still narrower than the whole repository. */
export const TSC_GATE_ROOT_LIMIT = 400;
/** Files tsconfig.gate.json compiles as roots (its `include`); other changed .ts files are never part of that program. */
const GATE_ROOT_SOURCE = /^(?:src|scripts|test|apps\/desktop\/src)\/.*\.ts$/;

export type RootPlan =
  | { mode: 'affected'; roots: string[]; changedCount: number }
  | { mode: 'full'; fallbackReason: string; roots?: number };

/** Narrow the root-config check to changed files ∪ direct importers, or say why the whole program must run. */
export function planRootCheck(input: {
  wholeRepository: boolean;
  rootChanged: ReadonlySet<string>;
  env: Partial<NodeJS.ProcessEnv>;
  cwd: string;
  affectedRoots: (cwd: string, changed: ReadonlySet<string>) => AffectedRoots;
}): RootPlan {
  if (input.wholeRepository) return { mode: 'full', fallbackReason: '승격(저장소 전체 검사)' };
  if (input.env.ELANOUS_TSC_AFFECTED_ROOTS === '0') return { mode: 'full', fallbackReason: 'ELANOUS_TSC_AFFECTED_ROOTS=0' };
  if (input.env.TSC_GATE_ROOTS === 'full') return { mode: 'full', fallbackReason: 'TSC_GATE_ROOTS=full' };
  const gateChanged = new Set([...input.rootChanged].filter((file) => GATE_ROOT_SOURCE.test(file)));
  if (gateChanged.size === 0) return { mode: 'full', fallbackReason: 'tsconfig.gate.json 루트에 드는 변경 파일 없음' };
  let computed: AffectedRoots;
  try { computed = input.affectedRoots(input.cwd, gateChanged); }
  catch (cause) { return { mode: 'full', fallbackReason: `루트 계산 실패: ${cause instanceof Error ? cause.message : String(cause)}` }; }
  if (computed.failure !== undefined) return { mode: 'full', fallbackReason: `루트 계산 실패: ${computed.failure}` };
  if (!computed.roots || [...gateChanged].some((file) => !computed.roots?.has(file))) {
    return { mode: 'full', fallbackReason: '루트 계산 실패: 변경 파일 누락' };
  }
  const roots = [...computed.roots].filter((file) => GATE_ROOT_SOURCE.test(file)).sort();
  return { mode: 'affected', roots, changedCount: gateChanged.size };
}
/** Target checkout first, then the installed CLI's top-level and nested dependencies. */
export function resolveTscScript(cwd: string, scriptsDir = import.meta.dir, present: (path: string) => boolean = existsSync): string | undefined {
  return [
    join(cwd, 'node_modules/typescript/bin/tsc'),
    join(scriptsDir, '../../typescript/bin/tsc'),
    join(scriptsDir, '../node_modules/typescript/bin/tsc'),
  ].find(present);
}

/** Identify missing target declarations; partial installations and PWA checks remain fail-closed. */
export function missingCheckoutTypeDependencies(cwd: string, needsPwa = false, present: (path: string) => boolean = existsSync): string[] {
  const missing: string[] = [];
  if (!present(join(cwd, 'node_modules'))) missing.push('node_modules');
  if (!present(join(cwd, 'node_modules/bun-types'))) missing.push('bun-types');
  if (needsPwa && !present(join(cwd, 'apps/pwa/node_modules'))) missing.push('apps/pwa/node_modules');
  return missing;
}

/** A killed check leaves its one-use configs behind, and a file git ignores keeps a finished folder from being removed. The next check takes away
 *  only such files: this script's own names, the process in the name gone, and an hour old, since a check in a container has a process number unknown here. */
export function clearDeadConfigs(cwd: string, now = Date.now()): string[] {
  const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH'; } };
  const cleared: string[] = [];
  let names: string[] = [];
  try { names = readdirSync(cwd); } catch { /* the folder cannot be read: the check itself will say so */ }
  for (const name of names) {
    const pid = Number(/^tsconfig\.(?:gate-roots|gate-desktop|gate-source|pwa-env-roots)\.(\d+)\.\d+\.json$/u.exec(name)?.[1]);
    try {
      if (!pid || now - statSync(join(cwd, name)).mtimeMs < 3_600_000 || !gone(pid)) continue;
      rmSync(join(cwd, name)); cleared.push(name);
    } catch { /* another check took this one first, or it cannot be removed: the others still go */ }
  }
  return cleared;
}

export function runGate(io: Partial<GateIo> = {}): void {
  const cwd = io.cwd ?? process.cwd();
  const targetGit: GitRunner = (command, args, options) => execFileSync(command, args, { ...options, cwd, env: gitEnv() });
  const targetPaths = (base: string) => changedPathPairs(base, targetGit);
  const targetFile = (ref: string, path: string) => readGitFile(ref, path, targetGit);
  const targetSource = (file: string) => readFileSync(join(cwd, file), 'utf8');
  const defaultChanged = () => changedTsFiles((cmd) => sh(cmd, cwd), process.env, cwd, io.baseRef);
  const evidenceDir = (io.env ?? process.env).ELANOUS_TSC_EVIDENCE_DIR;
  const headOutput = evidenceDir && join(evidenceDir, 'changed-tsc.head');
  const defaultRunTsc = (cmd: string) => runTsc(cmd,
    ((command, options) => execSync(command, { ...options, cwd, env: tscExecEnv(options?.env) })) as typeof execSync,
    headOutput && tsgoBin && cmd.includes(tsgoBin) ? headOutput + '.tsgo' : headOutput);
  const { changedTsFiles: getChanged = defaultChanged, runTscCmd = defaultRunTsc, log = (message: string) => console.log(message), warn = (message: string) => console.warn(message), error = (message: string) => console.error(message), exit = ((code: number) => process.exit(code)) as GateIo['exit'] } = io;
  const readBaselineDiagnostics = io.readBaselineDiagnostics ?? ((base: string, command: string) => readMergeBaseDiagnostics(base, command, cwd, runTsc, { log }, slotRefused ? 0 : 'required'));
  // Set 주입은 기존 테스트 심이며 기준 revision이 없다. 실제 ChangedTsFiles 경로만 Git 관측을 요구한다.
  const requiredExportFields = io.requiredExportFields ?? ((changed: ReadonlySet<string>, base: string) => base === 'injected test seam'
    ? { fields: [], removedSymbols: [], parameterIncreases: [] }
    : requiredExportFieldsInChanges(changed, base, targetPaths(base), targetFile, targetSource));
  const literalUnionMembers = io.literalUnionMembers ?? ((changed: ReadonlySet<string>, base: string) => base === 'injected test seam'
    ? { additions: [] }
    : exportedLiteralUnionMembersInChanges(changed, base, targetPaths(base), targetFile, targetSource, () => repositoryTypeScriptSources(cwd)));
  const changedResult = getChanged();
  const { files: changed, base, baseSource, head, diffFiles, warnings = [], failures = [] } = changedResult instanceof Set
    ? { files: changedResult, base: 'injected test seam', baseSource: 'injected test seam', head: 'injected test seam', diffFiles: new Set<string>(), warnings: [], failures: [] }
    : changedResult;
  for (const message of warnings) warn(`[tsc-gate] ⚠ ${message}`);
  const diffCount = diffFiles?.size;
  const diffTsCount = diffFiles && [...diffFiles].filter((file) => /\.tsx?$/.test(file)).length;
  log(`[tsc-gate] base=${base} (${baseSource}); 변경 .ts ${changed.size}개 관측. (head=${head ?? 'unknown'} · 전체 diff 파일 ${diffCount ?? 'unknown'}개 · diff .ts ${diffTsCount ?? 'unknown'}개)`);
  if (failures.length > 0) {
    error('[tsc-gate] ⛔ 변경 파일 수집 실패:');
    for (const { command, why } of failures) error(`  ${command}: ${why}`);
    error('[tsc-gate] FAIL — "변경 파일 없음"과 "변경 파일을 수집하지 못함"은 다른 값이다(fail-closed).');
    exit(1);
    return;
  }
  const dead = clearDeadConfigs(cwd);
  if (dead.length) log(`[tsc-gate] 끝나지 못한 검사의 임시 설정 ${dead.length}개를 치웠다.`);
  if (changed.size === 0) {
    if (!(changedResult instanceof Set) && (!head || diffCount === undefined || diffTsCount === undefined || diffTsCount > 0)) {
      error(`[tsc-gate] FAIL — 변경 파일 수집 불일치: 전체 diff 파일 ${diffCount ?? 'unknown'}개 · diff .ts ${diffTsCount ?? 'unknown'}개 · 수집 .ts 0개 (못 셌음 ≠ 0).`);
      exit(1);
      return;
    }
    log(`[tsc-gate] PASS — 변경된 .ts 파일 없음 · base=${base} · head=${head} · 전체 diff 파일 ${diffCount}개 · diff .ts ${diffTsCount}개 · 수집 .ts 0개; tsc 실행 없이 통과.`);
    return;
  }
  // Keep desktop edits in the affected program without promoting the entire repository.
  // (DESKTOP-BROWSER-SPACES-HANDOFF: a desktop-only policy field promoted to full tsc and timed out at 900 s on gcp3/gcp4.)
  const promotionCandidates = new Set([...changed].filter((file) => !file.startsWith('apps/desktop/')));
  const fieldCheck = requiredExportFields(promotionCandidates, base);
  const requiredFields = Array.isArray(fieldCheck) ? fieldCheck : fieldCheck.fields;
  if (!Array.isArray(fieldCheck) && fieldCheck.failure) {
    error(`[tsc-gate] ⛔ 필수 export 필드 판정 실패 — ${fieldCheck.failure}`);
    error('[tsc-gate] FAIL — "후보 없음"과 "판정하지 못함"은 다른 값이다(fail-closed).');
    exit(1);
    return;
  }
  let removedSymbols: RemovedExportedSymbol[] = [];
  let parameterIncreases: AddedFunctionParameter[] = [];
  if (!Array.isArray(fieldCheck)) {
    if (fieldCheck.removedSymbols === undefined || fieldCheck.parameterIncreases === undefined) {
      error('[tsc-gate] ⛔ 필수 export 필드 판정 실패 — 승격 방아쇠 관측이 없다(unknown은 0건이 아니다)');
      error('[tsc-gate] FAIL — "후보 없음"과 "판정하지 못함"은 다른 값이다(fail-closed).');
      exit(1);
      return;
    }
    removedSymbols = fieldCheck.removedSymbols;
    parameterIncreases = fieldCheck.parameterIncreases;
  }
  const literalCheck = literalUnionMembers(changed, base);
  const literalAdditions = Array.isArray(literalCheck) ? literalCheck : literalCheck.additions;
  if (!Array.isArray(literalCheck) && literalCheck.failure) {
    warn(`[tsc-gate] ⚠ 리터럴 union 판정 실패 — ${literalCheck.failure} (관측만 · 비차단)`);
  }
  if (literalAdditions.length > 0) {
    warn(`[tsc-gate] ⚠ export 문자열 리터럴 union 멤버 추가 ${literalAdditions.length}건 (관측만 · 비차단):`);
    for (const addition of literalAdditions) {
      const file = 'file' in addition && typeof addition.file === 'string' ? addition.file : undefined;
      warn(`  ${file ? `${file}: ` : ''}${addition.typeName} += '${addition.literal}'`);
    }
  }
  const literalRemovals = Array.isArray(literalCheck) ? [] : literalCheck.removals ?? [];
  if (literalRemovals.length > 0) {
    warn(`[tsc-gate] ⚠ export 문자열 리터럴 union 멤버 삭제 뒤 남은 참조 ${literalRemovals.length}건 (검토할 자리 · 관측만 · 비차단):`);
    for (const removal of literalRemovals) warn(`  ${removal.referenceFile}:${removal.line}: ${removal.typeName} -= '${removal.literal}' (${removal.file})`);
  }
  const pwaChanged = new Set([...changed].filter((file) => file.startsWith('apps/pwa/')));
  const desktopChanged = new Set([...changed].filter((file) => file.startsWith('apps/desktop/src/')));
  const rootChanged = new Set([...changed].filter((file) => !pwaChanged.has(file) && !file.startsWith('apps/desktop/')));
  let wholeRepository = requiredFields.length > 0 || removedSymbols.length > 0 || parameterIncreases.length > 0;
  const typeChanges = Array.isArray(fieldCheck) ? undefined : fieldCheck.typeChanges;
  const typeSeeds = new Set([...(typeChanges ?? [])].filter((file) => GATE_ROOT_SOURCE.test(file)));
  let typeImporters: string[] = [];
  let wideningFallback: string | undefined;
  let rootPlan = planRootCheck({
    wholeRepository, rootChanged: new Set([...rootChanged, ...desktopChanged]), env: io.env ?? process.env, cwd,
    affectedRoots: (root, files) => {
      const result = io.affectedRoots?.(root, files) ?? reverseImportAffectedRoots(root, files, {}, typeSeeds);
      if (result.roots) {
        typeImporters = [...(result.typeImporters ?? [])].filter((file) => GATE_ROOT_SOURCE.test(file) && !rootChanged.has(file));
      }
      return result;
    },
  });
  if (typeSeeds.size > 0 && !wholeRepository) {
    try {
      if (rootPlan.mode === 'full') wideningFallback = rootPlan.fallbackReason;
      else {
        const limit = loadTscRadiusPolicy().radius.hubMaxRoots;
        if (typeImporters.length > limit) wideningFallback = `importer count exceeds policy limit ${limit}`;
      }
    } catch (cause) {
      wideningFallback = `could not read importer limit: ${String(cause)}`;
    }
    log(`[tsc-gate] changed-tsc widened=${rootPlan.mode === 'full' ? 'unknown' : typeImporters.length} reason=exported-type-change${wideningFallback ? `; full tsc: ${wideningFallback}` : ''}`);
    if (wideningFallback) {
      wholeRepository = true;
      rootPlan = { mode: 'full', fallbackReason: wideningFallback };
    }
  }
  if (io.forbidFullLocal && wholeRepository) {
    error('[tsc-gate] FAIL — mbp 로 전체 tsc 승격을 실행하지 않는다. --remote 로 다시 재라 (원격 불가=미측정).');
    exit(1);
    return;
  }
  // 앱 파일은 각 앱 설정만 소유한다. 전체 승격은 root 설정만 저장소 전체로 올리고,
  // PWA 설정은 언제나 자기 소유 범위만 판정해 진단이 중복 귀속되지 않게 한다.
  // Desktop source belongs to the root program only. Keep Next's environment separate.
  const rootExcludes = ['apps/pwa/**'];
  const rootExcludedPrefixes = ['apps/pwa/'];
  const envExcludedPrefixes = ['apps/pwa/', 'apps/desktop/'];
  const rootScope = wholeRepository ? new Set(['**']) : new Set([...rootChanged, ...desktopChanged, ...typeImporters]);
  // The root import graph cannot prove that the PWA project has no affected consumers.
  // Use the PWA config's full diagnostic delta while keeping the root check scoped.
  const hasChangedRootExports = [...(typeChanges ?? [])].some((file) => rootChanged.has(file));
  const fullPwaScope = wholeRepository || hasChangedRootExports;
  const pwaScope = fullPwaScope ? new Set(['apps/pwa/**']) : pwaChanged;
  const nonTestRootChanged = new Set([...rootChanged].filter((file) => !isTestTypeScriptFile(file)));
  const pwaEnvScope = wholeRepository ? new Set(['**']) : new Set([...nonTestRootChanged, ...typeImporters.filter((file) => !isTestTypeScriptFile(file) && !file.startsWith('test/'))]);
  const runsPwaEnv = nonTestRootChanged.size > 0;
  if (requiredFields.length > 0) log(`[tsc-gate] 필수 export 필드 추가 감지 — 저장소 전체 검사로 승격: ${requiredFields.map(({ typeName, fieldName }) => `${typeName}.${fieldName}`).join(', ')}.`);
  if (removedSymbols.length > 0) log(`[tsc-gate] exported 심볼 사라짐 감지 — 저장소 전체 검사로 승격: ${removedSymbols.map(({ name }) => name).join(', ')}.`);
  if (parameterIncreases.length > 0) log(`[tsc-gate] exported 함수 필수 매개변수 증가 감지 — 저장소 전체 검사로 승격: ${parameterIncreases.map(({ name, from, to }) => `${name}(${from}→${to})`).join(', ')}.`);
  if (!wholeRepository) log(`[tsc-gate] 변경 .ts ${changed.size}개 검사 (touch-clean 정책).`);
  const runsPwa = fullPwaScope || pwaChanged.size > 0;
  const observedScopes = [
    { config: TYPECHECK_GATE_CONFIG, checkedFiles: [...rootScope], excludes: rootExcludes },
    ...(runsPwa ? [{ config: 'apps/pwa/tsconfig.json', checkedFiles: [...pwaScope], excludes: [] as string[] }] : []),
    ...(runsPwaEnv ? [{ config: 'tsconfig.pwa-env.json', checkedFiles: [...pwaEnvScope], excludes: ['apps/pwa/**', 'apps/desktop/**', 'docs/**', '**/*.test.ts', 'test/**'] }] : []),
  ];
  const promotionTriggers = [
    ...(requiredFields.length > 0 ? ['required-export-field'] : []),
    ...(removedSymbols.length > 0 ? ['removed-exported-symbol'] : []),
    ...(parameterIncreases.length > 0 ? ['added-function-parameter'] : []),
    ...(wideningFallback ? ['exported-type-importers'] : []),
    ...(hasChangedRootExports ? ['pwa-exported-type-consumers'] : []),
  ];
  debug.log('typecheck.gate', 'scope', {
    changedFiles: [...changed],
    executions: observedScopes,
    promotionTriggers,
    requiredExportFieldCount: requiredFields.length,
    removedExportedSymbolCount: removedSymbols.length,
    addedFunctionParameterCount: parameterIncreases.length,
  }, { level: 'info' });
  log(`[tsc-gate] root 설정 범위 ${rootScope.size}개 관측 (apps/pwa/** 제외).`);
  if (runsPwa) log(`[tsc-gate] PWA 설정 범위 ${pwaScope.size}개 관측.`);
  // K-OP-039: partial installations without PWA dependencies produce fake type errors.
  // A checkout with no root node_modules can instead be measured by the installed compiler;
  // missing root/PWA declarations and configuration diagnostics must not become a clean pass.
  const missing = missingCheckoutTypeDependencies(cwd, runsPwa || wholeRepository);
  const installedCompilerCanMeasure = io.allowMissingCheckoutDependencies === true && !io.runTscCmd && missing.includes('node_modules')
    && missing.includes('bun-types') && missing.every((dependency) =>
      dependency === 'node_modules' || dependency === 'bun-types' || dependency === 'apps/pwa/node_modules');
  if (missing.length > 0 && !installedCompilerCanMeasure) {
    const quotedCwd = `'${cwd.replaceAll("'", "'\\''")}'`;
    const install = `cd ${quotedCwd} && bun install --frozen-lockfile${missing.includes('apps/pwa/node_modules') ? ' && (cd apps/pwa && bun install --frozen-lockfile)' : ''}`;
    error(`[tsc-gate] ⛔ 대상 트리 타입 의존성 없음: ${missing.join(', ')} — ${install}`);
    error('[tsc-gate] FAIL — 대상 의존성을 확인하지 못했다(설치본 tsc 존재 ≠ 대상 타입 검사 가능).');
    exit(1);
    return;
  }
  // The .bin shim uses `#!/usr/bin/env node`. A LaunchAgent can have Bun but no
  // node on PATH, so invoke the installed compiler with this process's absolute
  // runtime instead. A missing dependency must fail the gate, never fetch via npx.
  // Preserve the target checkout's compiler version when available. The
  // installed CLI may resolve TypeScript from a sibling top-level node_modules
  // or its own nested node_modules; verify each path before starting a child.
  const tscScript = (io.resolveTscScript ?? resolveTscScript)(cwd);
  if (!tscScript) {
    error('[tsc-gate] ⛔ TypeScript 실행 파일 없음 — 대상 트리 또는 설치본에 bun install --frozen-lockfile 뒤 재실행하십시오.');
    error('[tsc-gate] FAIL — tsc 를 실행하지 못했다(의존성 없음 ≠ 진단 0건).');
    exit(1);
    return;
  }
  const shellArg = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const tscBin = `${shellArg(process.execPath)} ${shellArg(tscScript)}`;
  const baseline = readTestTypecheckBaseline(cwd);
  const rootCommand = `${tscBin} --noEmit -p ${TYPECHECK_GATE_CONFIG}`;
  const pwaCommand = `${tscBin} --noEmit -p apps/pwa/tsconfig.json`;
  const pwaEnvCommand = `${tscBin} --noEmit -p tsconfig.pwa-env.json`;
  const cacheDir = (io.env ?? process.env).ELANOUS_TSC_CACHE_DIR;
  const cacheEnabled = !!cacheDir && !io.runTscCmd && base !== 'injected test seam';
  // TSC-RADIUS slot ledger (graphs/policies/tsc-radius.yaml): every real tsc of this gate holds a per-host slot sized by its kind, so
  // pregate · land preflight · fleet children on one host never start more typecheck than its RAM holds (12-04 gcp4 OOM · 39 tsc).
  // An injected runTscCmd (unit seams) runs without the ledger.
  const slotKind = (config: string): SlotKind => config === TYPECHECK_GATE_CONFIG || config.startsWith('tsconfig.gate-desktop.') ? 'gate-full'
    : config === 'tsconfig.pwa-env.json' || config === 'apps/pwa/tsconfig.json' ? 'pwa-env' : 'affected';
  // One full wait per gate: a refusal already waited wait_sec, so later compilers and configs ask once and do not queue again
  // (12-22 minih: 5 GB never came free, and one gate queued for 44 min, 600 s at a time).
  let slotRefused = false;
  const inSlot = (config: string, cmd: string, compiler: SlotCompiler) => {
    const r = (io.withSlot ?? withTscSlot)(slotKind(config), `pregate:${(head ?? 'head').slice(0, 12)}`, () => runTscCmd(cmd), log, compiler, slotRefused ? 0 : 'required');
    if ('refused' in r) slotRefused = true;
    return r;
  };
  const slottedRun = (config: string) => (cmd: string): TscRun => {
    if (io.runTscCmd && !io.withSlot) return runTscCmd(cmd);
    const r = inSlot(config, cmd, 'tsc');
    return 'refused' in r ? { out: '', ran: false, why: `tsc slot 없음 — ${r.refused} (호스트 RAM 상한 · 다른 호스트로 다시)` } : r;
  };
  // TSC-RADIUS judge: tsgo (graphs/policies/tsc-radius.yaml `compiler:` · pinned version installed in this tree) runs first; a tsgo
  // PASS is the verdict (measured 3–5× faster at half the RAM). A tsgo FAIL / no verdict is confirmed by tsc — so a red gate always
  // reads tsc's diagnostics, and tsgo-only diagnostics never block. tsc-only diagnostics on a tsgo PASS are left to the daily main
  // full-tsc safety net. Unit seams (injected runTscCmd / resolveTscScript) keep the tsc-only path.
  const tsgoScript = io.tsgoScript ?? (io.runTscCmd || io.resolveTscScript ? undefined : (() => {
    try { const judge = resolveCompiler(cwd, loadTscRadiusPolicy()); return judge.compiler.name === 'tsgo' ? judge.script : (log(`[tsc-gate] 판정 컴파일러 = tsc (${judge.compiler.fallback})`), undefined); }
    catch { return undefined; }
  })());
  const tsgoBin = tsgoScript ? `${shellArg(process.execPath)} ${shellArg(tsgoScript)}` : undefined;
  // Promotion baselines (whole-repository runs) are read LAZILY and with the SAME compiler as the run they judge: a tsgo PASS never
  // waits for a tsc base run (12-04: «escalated to whole-repo check» then 900 s timeouts on #42374 · #41946 — the tsc base run alone
  // is ~176 s · 28 GB on an idle host).
  type Promotion = (bin: string) => BaselineDiagnostics | undefined;
  type JudgedRun = TscRun & { promotionBaseline?: BaselineDiagnostics };
  const lazyPromotion = (command: string, enabled: boolean): Promotion | undefined => {
    if (!enabled) return undefined;
    const memo = new Map<string, BaselineDiagnostics>();
    return (bin) => {
      const cmd = `${bin}${command.slice(tscBin.length)}`;
      if (!memo.has(cmd)) memo.set(cmd, readBaselineDiagnostics(base, cmd));
      return memo.get(cmd);
    };
  };
  const checkedTsc = (command: string, config: string, scope: ReadonlySet<string>, excluded: readonly string[], included: readonly string[], promotion?: Promotion, excludeTests = false): JudgedRun => {
    // Keep tsgo evidence during confirmation, never carry a previous program's
    // unconfirmed diagnostics into a later root/PWA check.
    if (headOutput && !io.runTscCmd) {
      rmSync(headOutput, { force: true });
      rmSync(headOutput + '.tsgo', { force: true });
    }
    // An affected run has a base too, and its errors outside the changed files are still not this PR's (the last verdict below drops them).
    const fullScope = promotion !== undefined && promotion !== affectedBase, isBun = tsgoScript?.endsWith('bun-check.ts') === true;
    let bunRed: JudgedRun | undefined;
    // BASE-ONLY-WHEN-RED (12-24: a scene of two files waited 15 minutes for the 27 GB check of the whole base, and its own check had no error): the
    // base only takes errors away, so a head that passes without it passes with it. It is measured when an error of the head is left.
    const judged = (run: TscRun, readBase: () => BaselineDiagnostics | undefined): { passed: boolean; promotionBaseline?: BaselineDiagnostics; said: string[] } => {
      const said: string[] = [];
      const passes = (base?: BaselineDiagnostics) => { said.length = 0; return inspectTscResult(run, scope, baseline, (m) => said.push(m.trim()), () => {}, fullScope, excluded, included, base, excludeTests, installedCompilerCanMeasure, changed); };
      if (!run.ran || passes()) return { passed: run.ran, said };
      const promotionBaseline = readBase();
      return { passed: promotionBaseline ? passes(promotionBaseline) : false, promotionBaseline, said };
    };
    if (tsgoBin && command.includes(tscBin)) {
      const fastCommand = command.replace(tscBin, tsgoBin);
      const fast = io.runTscCmd && !io.withSlot ? runTscCmd(fastCommand) : (() => {
        const r = inSlot(config, fastCommand, isBun ? 'bun' : 'tsgo');
        return 'refused' in r ? { out: '', ran: false, why: `tsgo slot 없음 — ${r.refused}` } as TscRun : r;
      })();
      const { passed: fastPassed, promotionBaseline: fastBaseline, said } = judged(fast, () => promotion?.(tsgoBin));
      if (fastPassed) {
        log(`[tsc-gate] 판정 = tsgo PASS (${config})`);
        return { ...fast, promotionBaseline: fastBaseline };
      }
      if (isBun && fast.ran) bunRed = { ...fast, promotionBaseline: fastBaseline };
      for (const line of said.filter((m) => /error TS\d+/.test(m)).slice(0, 3)) log(`[tsc-gate] tsgo 진단: ${line.slice(0, 240)}`);
      log(`[tsc-gate] tsgo ${fast.ran ? 'FAIL' : `못 잼(${fast.why ?? '?'})`} (${config}) → tsc 로 확정한다.`);
    }
    const measured = checkedTscOnly(command, config, scope, excluded, included, fullScope, undefined, excludeTests);
    // No room for tsc (27 GB where `bun check` took 4): the lines `bun check` gave are the answer. «Not measured» would block the same push and
    // tell nobody what to repair. Over ten commits of main it missed nothing tsc said.
    if (bunRed && !measured.ran && measured.why?.startsWith('tsc slot 없음')) { log(`[tsc-gate] tsc 자리 없음 → bun check 의 진단으로 판정한다 (${config})`); return bunRed; }
    // An injected runner returns before the caller can attach the baseline, so the verdict
    // below would otherwise judge the head diagnostics with no merge-base comparison.
    return { ...measured, promotionBaseline: judged(measured, () => promotion?.(tscBin)).promotionBaseline };
  };
  const checkedTscOnly = (command: string, config: string, scope: ReadonlySet<string>, excluded: readonly string[], included: readonly string[], fullScope: boolean, promotionBaseline?: BaselineDiagnostics, excludeTests = false): TscRun => {
    if (!cacheEnabled || config.startsWith('tsconfig.gate-source.')) return slottedRun(config)(command);
    return runIncrementalCachedTsc({
      cwd, base, head, changed, config, command, cacheDir: cacheDir!, run: slottedRun(config), log,
      decision: (result) => result.ran && inspectTscResult(result, scope, baseline, () => {}, () => {}, fullScope, excluded, included, promotionBaseline, excludeTests, installedCompilerCanMeasure, changed),
    });
  };
  const rootPromotion = lazyPromotion(rootCommand, wholeRepository);
  const pwaPromotion = lazyPromotion(pwaCommand, fullPwaScope);
  const pwaEnvPromotion = lazyPromotion(pwaEnvCommand, wholeRepository && runsPwaEnv);
  if (io.forbidFullLocal && rootPlan.mode === 'full') {
    error(`[tsc-gate] FAIL — mbp 로 전체 tsc 를 실행하지 않는다 (${rootPlan.fallbackReason}). --remote 로 다시 재라 (원격 불가=미측정).`);
    exit(1);
    return;
  }
  let rootsConfig: string | undefined;
  if (rootPlan.mode === 'affected') {
    rootsConfig = cacheEnabled ? 'tsconfig.gate-roots.incremental.json' : `tsconfig.gate-roots.${process.pid}.${Date.now()}.json`;
    try {
      // `include` is replaced (not merged) so only the listed roots plus ambient declarations enter the program.
      writeFileSync(join(cwd, rootsConfig), JSON.stringify({ extends: `./${TYPECHECK_GATE_CONFIG}`, include: ['src/**/*.d.ts', 'scripts/**/*.d.ts', 'test/**/*.d.ts', 'apps/desktop/src/**/*.d.ts'], files: rootPlan.roots }, null, 2), { flag: 'wx' });
    } catch (cause) {
      if (rootsConfig && (cause as NodeJS.ErrnoException).code !== 'EEXIST') {
        try { rmSync(join(cwd, rootsConfig), { force: true }); }
        catch { /* The full-program fallback still runs if cleanup is unavailable. */ }
      }
      rootsConfig = undefined;
      rootPlan = { mode: 'full', fallbackReason: `임시 tsconfig 쓰기 실패: ${cause instanceof Error ? cause.message : String(cause)}`, roots: rootPlan.roots.length };
    }
  }
  // The full config includes desktop declarations only. Add touched sources without pulling in
  // every optional desktop dependency and test on hosts that install only the root package.
  if (rootPlan.mode === 'full' && desktopChanged.size) {
    rootsConfig = `tsconfig.gate-desktop.${process.pid}.${Date.now()}.json`;
    writeFileSync(join(cwd, rootsConfig), JSON.stringify({ extends: `./${TYPECHECK_GATE_CONFIG}`, files: [...desktopChanged] }), { flag: 'wx' });
  }
  log(`[tsc-gate] root-plan ${JSON.stringify({ mode: rootPlan.mode, roots: rootPlan.mode === 'affected' ? rootPlan.roots.length : rootPlan.roots ?? null, promoted: rootPlan.mode === 'full', reason: rootPlan.mode === 'full' ? rootPlan.fallbackReason : rootPlan.roots.length > TSC_GATE_ROOT_LIMIT ? 'large-affected-kept' : null })}`);
  if (rootPlan.mode === 'affected') {
    log(`[tsc-gate] 영향 루트 ${rootPlan.roots.length}개 (변경 ${rootPlan.changedCount} + importer·전역 선언 ${rootPlan.roots.length - rootPlan.changedCount}) — 임시 tsconfig 로 root 검사.`);
    if (rootPlan.roots.length > TSC_GATE_ROOT_LIMIT) warn(`[tsc-gate] ⚠ 영향 루트 ${rootPlan.roots.length}개 > 관측선 ${TSC_GATE_ROOT_LIMIT} — 전체 승격 사유가 없어 영향 루트 검사를 유지한다.`);
    debug.log('typecheck.gate', 'roots', { mode: 'affected', roots: rootPlan.roots.length, fallbackReason: null }, { level: 'info' });
  } else {
    log(`[tsc-gate] 영향 루트 ${rootPlan.roots ?? '?'}개(전체로 폴백: ${rootPlan.fallbackReason})`);
    debug.log('typecheck.gate', 'roots', { mode: 'full', roots: rootPlan.roots ?? null, fallbackReason: rootPlan.fallbackReason }, { level: 'info' });
  }
  // TSC-RADIUS .d.ts overlay (scripts/land/tsc-dts-overlay.ts): an affected program reads its roots as source and every other src/scripts
  // module as the .d.ts of the base main (cached per host · ancestor reuse · one emit per main) — the land preflight measured 45–55 s →
  // ~3 s with it. Real runs only (no injected runTscCmd / resolveTscScript); no cache → the program in place, as before.
  const overlayFor = io.overlayFor ?? (() => {
    if (io.runTscCmd || io.resolveTscScript || rootPlan.mode !== 'affected' || !/^[0-9a-f]{40}$/.test(base)) return undefined;
    try {
      const policy = loadTscRadiusPolicy();
      const judge = resolveCompiler(cwd, policy);
      const dts = ensureDts(base, cwd, cwd, judge, policy, log);
      if (!dts) return undefined;
      log(`[tsc-gate] overlay dts=${dts.kind}:${dts.main.slice(0, 12)}+${dts.extraRoots.length}`);
      return (roots: readonly string[], extendsConfig: string, sourcePrefixes: readonly string[]) => {
        try { return buildOverlay(cwd, dts, roots, policy, { extendsConfig, sourcePrefixes }); }
        catch (cause) { log(`[tsc-gate] overlay 만들기 실패 — 제자리 프로그램으로 (${String(cause).slice(0, 120)})`); return undefined; }
      };
    } catch (cause) { log(`[tsc-gate] overlay 없음 — 제자리 프로그램으로 (${String(cause).slice(0, 120)})`); return undefined; }
  })();
  const inOverlay = (ov: { dir: string; config: string }) => `cd ${shellArg(ov.dir)} && ${tscBin} --noEmit -p ${ov.config}`;
  // TSC-RED-FROM-SOURCE: a .d.ts drops what the source says about literals (a returned 'a' | 'b' does not widen there), so an overlay
  // can report an error the program does not have (12-22 #49848: TS2769, 0 in the source). Its RED is confirmed on the files it names,
  // read with all their imports from source, by tsc: every RED here is tsc's, and tsgo may miss an error tsc has. Only a RED pays for
  // this; a source run that cannot be measured is not a verdict.
  const confirmFromSource = (overlayRun: JudgedRun, extendsConfig: string, ambient: readonly string[], scope: ReadonlySet<string>, excluded: readonly string[], excludeTests = false): JudgedRun => {
    const quiet = () => {};
    if (!overlayRun.ran || inspectTscResult(overlayRun, scope, baseline, quiet, quiet, false, excluded, [], overlayRun.promotionBaseline, excludeTests, installedCompilerCanMeasure, changed)) return overlayRun;
    const files = [...new Set(parseTypecheckErrors(overlayRun.out).map((d) => normalizeTypecheckPath(d.file)))].filter((file) => scope.has(file) && existsSync(join(cwd, file)));
    if (!files.length) return overlayRun;
    const config = `tsconfig.gate-source.${process.pid}.${Date.now()}.json`;
    log(`[tsc-gate] .d.ts 로 읽은 RED — 파일 ${files.length}개를 원본으로 다시 잰다 (${extendsConfig}).`);
    writeFileSync(join(cwd, config), JSON.stringify({ extends: `./${extendsConfig}`, include: ambient, files }, null, 2), { flag: 'wx' });
    try {
      const source = { ...checkedTscOnly(`${tscBin} --noEmit -p ${config}`, config, scope, excluded, [], false, undefined, excludeTests), promotionBaseline: overlayRun.promotionBaseline };
      const cleared = source.ran && inspectTscResult(source, scope, baseline, quiet, quiet, false, excluded, [], source.promotionBaseline, excludeTests, installedCompilerCanMeasure, changed);
      log(`[tsc-gate] 원본 확인 = ${!source.ran ? '못 잼' : cleared ? '오류 0건 — .d.ts 로 읽어 생긴 가짜였다' : '오류 있음'}: ${files.slice(0, 5).join(', ')}`);
      debug.log('typecheck.gate', 'confirm-from-source', { files, ran: source.ran, cleared }, { level: 'info' });
      return source;
    } finally { rmSync(join(cwd, config), { force: true }); }
  };
  let rootTsc: TscRun & { promotionBaseline?: BaselineDiagnostics };
  const rootOverlay = rootPlan.mode === 'affected' ? overlayFor?.(rootPlan.roots, TYPECHECK_GATE_CONFIG, ['test/']) : undefined;
  // A baseline-cache miss on an affected run still measures the merge base, with the same
  // command the head check uses. An untouched importer-neighbor test the widened program
  // pulls in is then not a new RED when those errors already exist on the base.
  const rootCommandForHead = rootOverlay ? inOverlay(rootOverlay) : rootsConfig ? `${tscBin} --noEmit -p ${rootsConfig}` : rootCommand;
  // The incremental config name is stable, so the merge-base command can be named before the
  // head config exists. A one-shot config name includes the clock and must wait for rootsConfig.
  const affectedBaseCommand = cacheEnabled
    ? `${tscBin} --noEmit -p tsconfig.gate-roots.incremental.json`
    : rootsConfig ? `${tscBin} --noEmit -p ${rootsConfig}` : rootCommand;
  const affectedBase = !wholeRepository && rootPlan.mode === 'affected'
    ? lazyPromotion(affectedBaseCommand, true)
    : undefined;
  try { rootTsc = checkedTsc(rootCommandForHead,
    rootOverlay ? 'tsconfig.overlay.json' : rootsConfig ?? TYPECHECK_GATE_CONFIG, rootScope, rootExcludedPrefixes, [], rootPromotion ?? affectedBase);
    if (rootOverlay) rootTsc = confirmFromSource(rootTsc, TYPECHECK_GATE_CONFIG, ['src/**/*.d.ts', 'scripts/**/*.d.ts', 'test/**/*.d.ts', 'apps/desktop/src/**/*.d.ts'], rootScope, rootExcludedPrefixes); }
  finally {
    if (rootsConfig) rmSync(join(cwd, rootsConfig), { force: true });
    if (rootOverlay) rmSync(rootOverlay.dir, { recursive: true, force: true });
  }
  let unmeasured = !rootTsc.ran;
  const reportError = (message: string) => { if (message.includes('tsc-baseline-unmeasured')) unmeasured = true; error(message); };
  let passed = inspectTscResult(rootTsc, rootScope, baseline, reportError, warn, wholeRepository, rootExcludedPrefixes, [], rootTsc.promotionBaseline, false, installedCompilerCanMeasure, changed);
  if (runsPwa) {
    if (hasChangedRootExports) log('[tsc-gate] Checking all PWA diagnostics against base for changed root exports.');
    log(`[tsc-gate] PWA 변경 ${pwaChanged.size}개 관측 — apps/pwa/tsconfig.json 검사.`);
    const pwaTsc = checkedTsc(pwaCommand, 'apps/pwa/tsconfig.json', pwaScope, [], ['apps/pwa/'], pwaPromotion);
    unmeasured = unmeasured || !pwaTsc.ran;
    passed = inspectTscResult(pwaTsc, pwaScope, baseline, reportError, warn, fullPwaScope, [], ['apps/pwa/'], pwaTsc.promotionBaseline, false, installedCompilerCanMeasure, changed) && passed;
  }
  if (runsPwaEnv) {
    log(`[tsc-gate] PWA env 패스 — 루트 비시험 ${nonTestRootChanged.size}개 (Next ProcessEnv 선언 포함).`);
    // TSC-RADIUS: the PWA env pass judges only the changed non-test files (pwaEnvScope), so its program needs only the same affected
    // roots as the root pass (minus tests) ⊕ the Next ProcessEnv mirror — not every .ts of the repository (measured 12-04 aws1: PR body).
    // Narrowed only when the root pass is affected AND every changed non-test file is one of its roots (a file outside src/scripts/test
    // has no import graph here → whole pass).
    const envRoots = (io.narrowPwaEnv ?? !io.runTscCmd) && rootPlan.mode === 'affected' && !wholeRepository &&[...nonTestRootChanged].every((file) => rootPlan.mode === 'affected' && rootPlan.roots.includes(file))
      ? rootPlan.roots.filter((file) => !isTestTypeScriptFile(file) && !file.startsWith('test/')) : undefined;
    let pwaEnvConfig: string | undefined;
    if (envRoots) {
      pwaEnvConfig = cacheEnabled ? 'tsconfig.pwa-env-roots.incremental.json' : `tsconfig.pwa-env-roots.${process.pid}.${Date.now()}.json`;
      try { writeFileSync(join(cwd, pwaEnvConfig), JSON.stringify({ extends: './tsconfig.pwa-env.json', include: ['types/next-process-env-mirror.d.ts', 'src/**/*.d.ts', 'scripts/**/*.d.ts'], files: envRoots }, null, 2), { flag: 'wx' }); }
      catch { pwaEnvConfig = undefined; }
    }
    if (pwaEnvConfig) log(`[tsc-gate] PWA env 범위 = 영향 루트 ${envRoots!.length}개 (저장소 전체 대신).`);
    let pwaEnvTsc: TscRun & { promotionBaseline?: BaselineDiagnostics };
    const envOverlay = pwaEnvConfig && envRoots ? overlayFor?.(envRoots, 'tsconfig.pwa-env.json', []) : undefined;
    try { pwaEnvTsc = checkedTsc(envOverlay ? inOverlay(envOverlay) : pwaEnvConfig ? `${tscBin} --noEmit -p ${pwaEnvConfig}` : pwaEnvCommand, envOverlay ? 'tsconfig.overlay.json' : pwaEnvConfig ?? 'tsconfig.pwa-env.json', pwaEnvScope, envExcludedPrefixes, [], pwaEnvPromotion, true);
      if (envOverlay) pwaEnvTsc = confirmFromSource(pwaEnvTsc, 'tsconfig.pwa-env.json', ['types/next-process-env-mirror.d.ts', 'src/**/*.d.ts', 'scripts/**/*.d.ts'], pwaEnvScope, envExcludedPrefixes, true); }
    finally {
      if (pwaEnvConfig) rmSync(join(cwd, pwaEnvConfig), { force: true });
      if (envOverlay) rmSync(envOverlay.dir, { recursive: true, force: true });
    }
    unmeasured = unmeasured || !pwaEnvTsc.ran;
    passed = inspectTscResult(pwaEnvTsc, pwaEnvScope, baseline, reportError, warn, wholeRepository, envExcludedPrefixes, [], pwaEnvTsc.promotionBaseline, true, installedCompilerCanMeasure, changed) && passed;
  }
  if (passed && installedCompilerCanMeasure && missing.includes('apps/pwa/node_modules')) {
    const quotedCwd = `'${cwd.replaceAll("'", "'\\''")}'`;
    error(`[tsc-gate] ⛔ 대상 트리 타입 의존성 없음: apps/pwa/node_modules — cd ${quotedCwd} && bun install --frozen-lockfile && (cd apps/pwa && bun install --frozen-lockfile)`);
    error('[tsc-gate] FAIL — PWA 의존성이 없는 트리의 진단 0건은 통과가 아니다.');
    exit(1);
    return;
  }
  if (passed) { log(typeSeeds.size ? '[tsc-gate] PASS — No new type errors in checked files.' : '[tsc-gate] PASS — 변경 파일에 신규 타입 에러 없음.'); return; }
  // ⛔⭐⭐ T67 — ***마지막 줄은 언제나 「판정」이어야 한다.*** 사람도 도구도 마지막 줄을 읽는다.
  //   🩸 2026-09-11 실측(🅕 보고): 타입 에러 3건이 있는데 `tail -1` 이 «경고»를 집어
  //      「PASS」로 읽혔고, 시험 23개가 터진 뒤에야 드러났다. ⇒ 종료 코드는 «옳았고»
  //      깨진 것은 «가독 계약»이라 CI 는 안 놓치고 «사람만» 놓쳤다.
  //   ⛔ 판정은 `inspectTscResult` «안»에서 먼저 찍히고, 그 뒤로 면제·승격 경고가 더 찍힌다.
  //      그 순서를 뒤집으면 진단 맥락이 판정과 떨어진다 — 그래서 «옮기지 않고 다시 찍는다».
  //   ⚠️ 문면은 «범위 중립»이어야 한다 — 승격되면 범위가 「저장소 전체」다.
  //      여기서 「변경 파일에」라고 못 박으면 승격 판정을 «틀리게» 말한다(시험이 그것을 잡았다).
  // ⛔ 2026-09-23 (🅢·🅕 독립 확증) — tsc 가 «못 돌았으면»(OOM 등) 마지막 줄이 「타입 에러가 있다」면 거짓이다.
  //   「못 쟀다」를 「있다」로 읽혀 사람이 없는 에러를 찾으러 간다. 판정은 같은 FAIL(exit 1)이되 «문면»을 가른다.
  error(unmeasured
    ? '[tsc-gate] FAIL — tsc 를 «못 쟀다»(타입 에러 유무 모름 · OOM 이면 게이트가 이미 준 힙(TSC_HEAP_MB) «위로» NODE_OPTIONS=--max-old-space-size 를 올려 다시).'
    : '[tsc-gate] FAIL — 타입 에러가 있다 (범위·파일·건수는 위 [tsc-gate] FAIL 줄).');
  exit(1);
}

// ⛔⭐⭐ 이 게이트는 «인자를 받지 않는다» — 기준은 언제나 merge-base(origin/main) 다.
//   🩸 2026-09-10: 🅕 가 반증 명령으로 `--base <커밋>` 을 적었고 🅣 가 그대로 돌렸는데,
//      파싱하는 자리가 «없어서» 조용히 삼켜졌다. 산출은 「변경 .ts 0개 — 통과」였다.
//      ⇒ ***틀린 답이 아니라 «다른 질문의 맞는 답»이 나왔고, 그것이 답으로 읽힐 뻔했다.***
//   ⭐ 그래서 막는 자리는 «여기»뿐이다 — 인-프로세스 호출자(`pr-cli.ts`·`seams.ts`)는
//      argv 를 안 넘기고, 만약 여기서 `process.argv` 를 «읽으면» 형제 게이트가 경고한 그 사고가 난다
//      (`elanous pr land` 의 인자를 자기 인자로 읽는다 — `src/cli/pr-cli.ts` 의 `args: []` 주석).
/** HQ-TYPECHECK-GUARD-FROM-LEDGER (대표 12-21 07:3x «리터럴 모두 제거»): «this machine is the HQ» = the world ledger's `hq` row names
 *  this machine (its HQ identity · src/hq/hq.ts hqLocalHostName, or its OS host name) — never a machine-name pattern. 12-21: a checkout
 *  outside the seat tree on the HQ was judged «not HQ» by the name/path rule, its remote fell back to local and a full tsgo ran on the
 *  HQ (34 GB). Unreadable facts = not known as HQ (the shared HQ workspace path still protects). Live; `isHq` injectable. */
export function liveIsHqMachine(host: string): boolean {
  const short = (n: string) => n.toLowerCase().replace(/\.$/, '').replace(/\.local$/, '').split('.')[0] ?? '';
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rf = require('../src/kit/resource-facts/facts.js') as typeof import('../src/kit/resource-facts/facts.js');
    const hq = new Set(rf.resourceFacts().hosts.filter(h => h.hq === true).map(h => short(h.host)));
    if (!hq.size) return false;
    if (hq.has(short(host))) return true;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const me = (require('../src/hq/hq.js') as typeof import('../src/hq/hq.js')).hqLocalHostName();
    return hq.has(short(me));
  } catch { return false; }
}

/** HQ shells need protection: the ledger's HQ machine (any checkout on it) or the shared HQ workspace. Cloud runners (`.internal`)
 *  measure their own temporary checkout under elanous-hq/work. */
export function isHeadquartersTypecheckShell(host: string, cwd: string, isHq: (host: string) => boolean = liveIsHqMachine): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  let checkoutPath = cwd;
  try { checkoutPath = realpathSync(cwd); } catch { /* Keep the supplied path when it is not a local checkout. */ }
  // Cloud runners can execute PR gates from temporary checkouts under elanous-hq/work too. Their FQDNs end
  // in `.internal`; treating the checkout path as the machine identity made them recursively dispatch TSC
  // back to another host, which then tried to push from a read-only runner checkout.
  if (/(?:^|\.)internal$/i.test(name)) return false;
  if (isHq(host)) return true;
  return /(?:^|\/)elanous-hq\/(?:seats|work)\//.test(checkoutPath);
}

/** HQ/seat shells route through a remote worker; gate Pods, remote workers, and CI measure their checkout locally. */
export function forbidFullTypecheckOnLocal(env: NodeJS.ProcessEnv, host: string, cwd: string, isHq?: (host: string) => boolean): boolean {
  if (env.KUBERNETES_SERVICE_HOST || env.ELANOUS_GATE_REMOTE_CHILD === '1') return false;
  return isHeadquartersTypecheckShell(host, cwd, isHq);
}

export const defaultTypecheckRemote = forbidFullTypecheckOnLocal;

/** CLOUD-HQ-FORMAL: the tsc host the resource facts route first (role gate · available · never the HQ) — no office default. */
export const routedTypecheckHost = (): string | undefined => placementRemoteHosts('tsc', 'ci-typecheck-changed')[0];

export function typecheckDispatchFlags(flags: GateRemoteFlags, env: NodeJS.ProcessEnv, host: string, cwd: string, routed: () => string | undefined = routedTypecheckHost, isHq?: (host: string) => boolean): GateRemoteFlags {
  if (!defaultTypecheckRemote(env, host, cwd, isHq)) return flags;
  if (flags.local) return { ...flags, error: 'HQ heavy typecheck cannot run with --local; omit it to route to ELANOUS_TYPECHECK_REMOTE (default: the routed tsc host · eln world facts get hosts.tsc).' };
  if (flags.remote !== undefined) return flags;
  const remote = env.ELANOUS_TYPECHECK_REMOTE?.trim() || routed();
  return remote ? { ...flags, remote } : { ...flags, error: 'HQ heavy typecheck: no tsc host is routable (every gate host unavailable in resource facts) — set ELANOUS_TYPECHECK_REMOTE or bring a gate host back.' };
}

// ── WSL-GATE-ENV (0.2.36) — base 환경 해석 · 원격 push 실패 «원인» 보고 ─────────────────────────
//   🩸 wsl·minih 가 «같은 head·base» 를 쟀는데 introduced·preexisting 이 갈렸고, 남는 출력은
//      `push-failed rc=128: …` 한 줄이었다. 그 한 줄로는 «미러 쓰기 권한» 인지 «base 가 달랐다» 인지
//      읽을 수 없었고, base env 가 원격에 무엇으로 전달됐는지도 어디에도 찍히지 않았다.
//   ⇒ (1) 원격 디스패치마다 base env 를 `ref@sha` 로 «풀어서» 한 줄 찍는다 — 두 호스트가 같은 줄을
//        찍는 것이 교차 측정의 전제다. (2) push 실패는 rc·문면으로 «권한/자격증명» 과 «그 밖»을 가르고
//        처방을 같이 찍는다. (3) base ref 를 이 트리에서 풀 수 없으면 원격을 «띄우지 않고» 멈춘다 —
//        다른 base 로 잰 판정을 두 호스트가 «같다»고 믿게 만든 것이 이 칸의 사고였다.
//   ⛔ 로컬 경로(--local · Pod · CI)의 출력·원장 형식은 건드리지 않는다 — 아래 줄은 원격 디스패치 안에서만 나온다.
const BASE_ENV_KEYS = ['NODE_OPTIONS', 'TSC_BASE_REF', 'TSC_HEAP_MB'] as const;

export interface RemoteBaseEnv {
  /** 원격으로 push 해 sha 로 받아야 하는 ref. TSC_BASE_REF 가 없으면 비어 있다(merge-base 는 HEAD 의 조상이라 HEAD 와 함께 간다). */
  refs: string[];
  /** 무엇을 base 로 골랐나 — TSC_BASE_REF 의 ref 이름, 없으면 `merge-base(origin/main)`. */
  baseLabel: string;
  /** base 를 이 트리에서 푼 sha — 두 호스트가 같은 값을 찍어야 교차 측정이 성립한다. */
  baseSha?: string;
  /** 원격 명령에 전달하는 env 키들. */
  keys: string[];
  /** 원격 명령 앞에 붙일 `KEY=VALUE`. TSC_BASE_REF 는 «항상» 이 트리에서 고정한 sha 로 넘긴다
   *  (ref 는 dispatch 가 push 한 sha · 없으면 merge-base sha) — 원격이 제 origin/main 으로 다시 풀지 않는다. */
  forward: (sha: (ref: string) => string) => string[];
  /** 이 트리에서 base 를 sha 로 고정할 수 없을 때의 사유 — 있으면 원격 디스패치를 멈춘다. */
  failure?: string;
}

const firstErrorLine = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown)).split('\n')[0].trim();

export function remoteBaseEnv(
  env: NodeJS.ProcessEnv,
  resolve: (ref: string) => string = (ref) => execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' }).trim(),
  mergeBase: () => string = () => execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], { encoding: 'utf8' }).trim(),
): RemoteBaseEnv {
  const baseRef = env.TSC_BASE_REF;
  let baseSha: string | undefined;
  let failure: string | undefined;
  if (baseRef) {
    try { baseSha = resolve(baseRef) || undefined; } catch (thrown) {
      failure = `TSC_BASE_REF=${baseRef} 를 이 트리에서 sha 로 풀 수 없다 (${firstErrorLine(thrown) || 'git rev-parse 실패'})`;
    }
    if (!baseSha && !failure) failure = `TSC_BASE_REF=${baseRef} 를 이 트리에서 sha 로 풀 수 없다 (git rev-parse 빈 출력)`;
  } else {
    // TSC_BASE_REF 가 없으면 원격 쪽 기본(merge-base(origin/main))을 «여기서» 미리 풀어 sha 로 못 박는다 —
    //   원격 미러의 origin/main 은 이 트리와 다를 수 있다(같은 head 인데 base 가 갈린 이 칸의 사고 · 리뷰 r1 must-fix).
    try { baseSha = mergeBase() || undefined; } catch (thrown) {
      failure = `merge-base(HEAD, origin/main) 을 이 트리에서 풀 수 없다 (${firstErrorLine(thrown) || 'git merge-base 실패'})`;
    }
    if (!baseSha && !failure) failure = 'merge-base(HEAD, origin/main) 을 이 트리에서 풀 수 없다 (git merge-base 빈 출력)';
  }
  const passKeys = BASE_ENV_KEYS.filter((key) => key !== 'TSC_BASE_REF' && env[key]);
  return {
    refs: baseRef ? [baseRef] : [],
    baseLabel: baseRef || 'merge-base(origin/main)',
    baseSha,
    keys: ['TSC_BASE_REF', ...passKeys],
    forward: (sha) => [`TSC_BASE_REF=${baseRef ? sha(baseRef) : baseSha}`, ...passKeys.map((key) => `${key}=${env[key]}`)],
    failure,
  };
}

/** 두 호스트가 같은 head·base 를 쟀는지 «눈으로» 비교할 수 있는 한 줄. 호스트 이름만 다르다. */
export function describeRemoteBaseEnv(env: RemoteBaseEnv, host: string): string {
  const base = `${env.baseLabel}@${env.baseSha ?? '미해석'}`;
  return `[tsc-gate] base env [${host}] — base=${base} · refs=${env.refs.length} · forward=${env.keys.join(',') || '없음'}`;
}

export type RemoteInfraCause = 'base-env' | 'push-permission' | 'push-failed' | 'other';

export interface RemoteDiagnosis { cause: RemoteInfraCause; message: string; hints: string[] }

/** push 거부 문면에서 «미러 쓰기 권한·자격증명» 을 가리키는 신호. */
export const PUSH_PERMISSION_SIGNAL = /permission denied|publickey|could not read (?:Username|Password)|authentication failed|host key verification failed|access denied|terminal prompts disabled/i;

export const BASE_ENV_HINTS = [
  'base 는 두 호스트가 «같은 커밋» 이어야 한다 — 위 base= 줄에서 @뒤 sha 가 같은지 먼저 본다.',
  'TSC_BASE_REF 는 양쪽 트리에 존재하는 ref(또는 sha)로 준다 — 한쪽에만 있는 브랜치면 introduced 가 갈린다.',
];

export function baseEnvDiagnosis(env: RemoteBaseEnv, host: string): RemoteDiagnosis | undefined {
  if (!env.failure) return undefined;
  return { cause: 'base-env', message: `${env.failure} — ${host} 를 띄우지 않는다`, hints: BASE_ENV_HINTS };
}

export function formatRemoteDiagnosis(diagnosis: RemoteDiagnosis): string[] {
  return [
    `[tsc-gate] ⛔ 원격 판정 실패 원인 [${diagnosis.cause}] — ${diagnosis.message}`,
    ...diagnosis.hints.map((hint) => `[tsc-gate]   ${hint}`),
  ];
}

export function diagnoseRemoteOutcome(
  outcome: { kind: 'ran' | 'busy' | 'infra'; reason?: string },
  host: string,
  env: RemoteBaseEnv,
): RemoteDiagnosis | undefined {
  const base = baseEnvDiagnosis(env, host);
  if (base) return base;
  if (outcome.kind !== 'infra') return undefined;
  const reason = outcome.reason ?? '';
  const push = /^push-failed rc=(\d+)/.exec(reason);
  if (!push) return {
    cause: 'other',
    message: `원격 판정 인프라 실패 — ${reason}`,
    hints: [`같은 head·base 인데 이 호스트에서만 실패하면 위 base env 줄을 호스트끼리 비교한다.`],
  };
  const rc = Number(push[1]);
  if (rc === 128 && PUSH_PERMISSION_SIGNAL.test(reason)) return {
    cause: 'push-permission',
    message: `원격 push 거부 rc=128 — ${host} 미러에 쓰기 권한/자격증명이 없다`,
    hints: [
      `호스트 접근부터 확인: ssh -o BatchMode=yes ${host} true (rc=0 이어야 한다 — 아니면 키·호스트 항목 문제다)`,
      `미러 쓰기 확인: ssh ${host} -- 'test -w <mirror>.git' — 권한이 없으면 ELANOUS_GATE_REMOTE_MIRROR 로 쓰기 가능한 미러를 준다`,
      'push 는 자격증명이 없으면 «터미널 프롬프트 없이» 죽는다 — 대화형 ssh 로 한 번 손으로 push 해 rc 를 본다.',
    ],
  };
  return {
    cause: 'push-failed',
    message: `원격 push 실패 rc=${rc} — ${host}`,
    hints: [`push 출력: ${reason}`, '미러 경로·디스크 여유를 확인하고, 반복되면 같은 트리에서 손으로 push 해 원문을 남긴다.'],
  };
}

/** A subagent's checkout carries the mark in its git folder. One it made below its own has no mark of its own, so every checkout above is asked. */
function inBodyFolder(repo: string): boolean {
  for (let at = repo; at !== dirname(at); at = dirname(at)) {
    if (!existsSync(join(at, '.git'))) continue;
    const git = spawnSync('git', ['-C', at, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8', env: gitEnv() });
    if (git.status === 0 && existsSync(join(git.stdout.trim(), 'capsule-hooks', 'types-elsewhere'))) return true;
  }
  return false;
}

if (import.meta.main) void (async () => {
  if (process.env.ELANOUS_MAIN_TYPECHECK_CYCLE === '1') {
    // Main's 30-minute trigger sets this environment marker; it is deliberately not a CLI gate flag.
    runMainTypecheckCycle();
    process.exitCode = 0;
    return;
  }
  // GATE-REMOTE (10-06): the only accepted arguments are the dispatch flags `--remote [host]` / `--local` — they choose
  //   «where» the same commit is measured, never «what» (the base stays merge-base(origin/main) on both sides).
  const { extractGateRemoteFlags, dispatchHeavyCheck } = await import('../src/self-implement/gate-remote.js');
  const flags = extractGateRemoteFlags(process.argv.slice(2));
  const cliArgs = flags.rest;
  if (cliArgs.length > 0 || flags.error) {
    if (flags.error) console.error(`[tsc-gate] ⛔ ${flags.error}`);
    if (cliArgs.length > 0) console.error(`[tsc-gate] ⛔ 이 게이트는 인자를 받지 않는다(--remote/--local 제외) — 준 인자 ${cliArgs.length}개를 «조용히 삼키지 않고» 막는다: ${cliArgs.join(' ')}`);
    console.error('[tsc-gate]   기준은 언제나 merge-base(origin/main) 다. 다른 기준으로 재려면 «그 트리에 서서» 돌려라:');
    console.error('[tsc-gate]     git worktree add --detach <경로> <커밋> && cd <경로> && bun run scripts/ci-typecheck-changed.ts');
    console.error('[tsc-gate]   ⇒ 그러면 merge-base 가 그때와 «같아진다». 이것이 재현의 유일한 길이다.');
    process.exit(2);
  }
  const repo = sh('git rev-parse --show-toplevel').trim();
  // BODY-TYPES-ELSEWHERE: in the folder of a subagent no compiler starts, whoever asked for it. Exit 0 lets its work go on; it is no verdict.
  if (inBodyFolder(repo)) {
    console.log('[tsc-gate] NOT MEASURED HERE — the types of this commit are checked once on a check host after you hand it over. Go on with your work.');
    process.exit(0);
  }
  const onMbp = forbidFullTypecheckOnLocal(process.env, hostname(), repo);
  const dispatchFlags = typecheckDispatchFlags(flags, process.env, hostname(), repo);
  if (dispatchFlags.error) {
    console.error(`[tsc-gate] ⛔ ${dispatchFlags.error}`);
    console.error('[tsc-gate] FAIL — HQ heavy check was not started locally.');
    process.exit(2);
  }
  const baseEnv = remoteBaseEnv(process.env);
  // 원격만 재는 자리에서 base ref 를 «이 트리에서» 못 풀면, 두 호스트가 «다른 base» 로 잰 판정을
  //   «같은 답»처럼 찍게 된다 — 그래서 띄우지 않고 멈춘다(원인과 처방을 남긴다). --local 은 그대로 간다.
  if (baseEnv.failure && dispatchFlags.remote !== undefined && !flags.local) {
    for (const line of formatRemoteDiagnosis(baseEnvDiagnosis(baseEnv, dispatchFlags.remote === true ? '기본 원격' : dispatchFlags.remote)!)) console.error(line);
    console.error('[tsc-gate]   ⇒ 원격을 띄우지 않는다. base 를 양쪽 호스트가 «같이» 푸는 ref/sha 로 고친 뒤 다시 돌려라.');
    // Keep piped stderr observable to spawned callers before the async entry point returns.
    process.exitCode = 2;
    return;
  }
  // exitCode, not exit(): piped stdout/stderr drain before the process ends.
  process.exitCode = await dispatchHeavyCheck({
    tool: 'ci-typecheck-changed', repo, flags: dispatchFlags, explicitRemoteOnly: dispatchFlags.remote !== undefined,
    // CHECK-REMOTE-HOST-VIA-PLACEMENT: on the HQ a failed remote moves to the next placement candidate and never runs here
    // (a --remote the person named is honoured as is · still never a local run on the HQ)
    ...(onMbp ? { ...(flags.remote === undefined ? { candidates: () => placementRemoteHosts('tsc', 'ci-typecheck-changed') } : {}), noLocalFallback: true } : {}),
    stableCheckout: true, installPwa: true,
    remoteArgv: (sha) => { const vars = baseEnv.forward(sha); return [...(vars.length ? ['env', ...vars] : []), 'bun', 'run', 'scripts/ci-typecheck-changed.ts', '--local']; },
    refs: baseEnv.refs,
    // 원격 판정이 «무엇으로» 났는지 호스트마다 같은 문면으로 남긴다 — 교차 측정의 대조 줄.
    onRemoteOutcome: (outcome, host) => {
      console.error(describeRemoteBaseEnv(baseEnv, host));
      const diagnosis = diagnoseRemoteOutcome(outcome, host, baseEnv);
      if (diagnosis) for (const line of formatRemoteDiagnosis(diagnosis)) console.error(line);
    },
    runLocal: () => { runGate({ forbidFullLocal: onMbp }); return 0; },
  });
})();
