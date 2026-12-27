// ── git-fs worktree ops ──
//
// Thin wrappers around `git worktree add / remove / list`. The TUI
// (dashboard + slash + LLM tool) pairs these with setSessionCwd so
// entering a worktree promotes its path to the session's active
// project root — SWD coupling.
//
// Claude-code's EnterWorktreeTool (src/tools/EnterWorktreeTool) is
// the pattern; we trim the hook-based fallback (sandboxed envs)
// because elanous's primary surface runs native git.

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { dlopen, FFIType } from 'bun:ffi';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync, rmSync, rmdirSync, symlinkSync, lstatSync, unlinkSync, renameSync, readlinkSync, statSync, openSync, readSync, closeSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { gitCommand } from '../platform/git-command.js';
import { findGitDir } from './locate.js';
import { isTransientGitError, MAX_GIT_RETRY_ATTEMPTS, runGitWithRetry } from './retry.js';
import { runGitCommand, type GitProcessHost } from './runner.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import { getUserConfig } from '../user-config/reader.js';
import { GATE_DEPS_DIR, GATE_DEPS_TREES, projectDepsManifest } from '../task-orchestrator/surfaces/pod-gate-deps.js';

const GIT_TIMEOUT_MS = 30_000;
/** 얕은 클론(Pod `git clone --depth 50` · docker/harness/job.yaml)에서 base 를 가져올 깊이 — 클론과 같은 값.
 *  ⛔ 깊이 없이 얕은 저장소로 다른 브랜치를 fetch 하면 그 브랜치의 «전 이력»을 받는다(실측 193s vs 4s · 30s 에 SIGTERM). */
const SHALLOW_BASE_FETCH_DEPTH = 50;
const BASE_FETCH_COALESCE_WINDOW_MS = 30_000;
const BASE_FETCH_LOCK_WAIT_MS = GIT_TIMEOUT_MS + 5_000;
// FLEET-REPAIR-NO-COMMIT (12-19 · 21:1x): a gate host started 8 repair capsules at once on one shallow fleet repo — four waited one
// holder's window (35 s) in total for the repository-wide fetch lock, threw «fetch lock unavailable» and the capsule crashed with no
// commit. The shallow gate never falls back to an unlocked fetch, so it waits while the queue moves: the wait restarts whenever the lock
// changes hands, and one holder's wait covers the most a holder can keep the lock — every Git call it makes under the lock (the fetch with
// its transient retries, then rev-parse FETCH_HEAD · update-ref origin/<branch> · rev-parse <base>) ends within GIT_TIMEOUT_MS, plus the
// retry backoff. A holder past that is stuck, and the waiter reports it instead of waiting forever.
const LOCKED_FOLLOW_UP_GIT_CALLS = 3;
export const SHALLOW_HOLDER_MAX_MS = (MAX_GIT_RETRY_ATTEMPTS + LOCKED_FOLLOW_UP_GIT_CALLS) * GIT_TIMEOUT_MS
  + 80 * (MAX_GIT_RETRY_ATTEMPTS * (MAX_GIT_RETRY_ATTEMPTS - 1)) / 2;
export const SHALLOW_BASE_FETCH_LOCK_WAIT_MS = SHALLOW_HOLDER_MAX_MS + BASE_FETCH_LOCK_WAIT_MS;
const WORKTREE_ADD_TIMEOUT_MS = 5 * 60_000;
const WORKTREE_ADD_TIMEOUT_PER_TRACKED_FILE_MS = 600_000 / 25_000;
const WORKTREE_ADD_TIMEOUT_MAX_MS = 15 * 60_000;
const TRACKED_FILE_COUNT_MAX_BUFFER = 16 * 1024 * 1024;

export interface WorktreeAddDeps {
  git?: GitProcessHost;
  spawn?: (command: string, args: string[], options: { cwd: string; encoding: 'utf8'; timeout: number; maxBuffer: number }) => SpawnSyncReturns<string>;
  installDependencies?: (cwd: string, timeoutMs: number) => { status: number | null; stderr?: string | null; error?: Error };
  countTrackedFiles?: (repoRoot: string, ref?: string) => number | null;
  sharedDependencyStoreRoot?: string;
}

function countTrackedFiles(repoRoot: string, ref?: string): number | null {
  const args = ref ? ['ls-tree', '-r', '-z', '--name-only', ref] : ['ls-files', '-z'];
  const result = spawnSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: TRACKED_FILE_COUNT_MAX_BUFFER,
  });
  if (result.status !== 0 || result.error) return null;
  const output = result.stdout ?? '';
  if (output.length === 0) return 0;
  let count = 0;
  for (const character of output) if (character === '\0') count++;
  return count;
}

type WorktreeAddTimeout = { ms: number; trackedFileCount: number | null; source: 'config' | 'tracked-files' | 'fallback' };

function worktreeAddTimeoutForTrackedFileCount(trackedFileCount: number | null): WorktreeAddTimeout {
  if (trackedFileCount === null || !Number.isSafeInteger(trackedFileCount) || trackedFileCount < 0) {
    return { ms: WORKTREE_ADD_TIMEOUT_MS, trackedFileCount: null, source: 'fallback' };
  }
  const scaledMs = Math.ceil(trackedFileCount * WORKTREE_ADD_TIMEOUT_PER_TRACKED_FILE_MS);
  return { ms: Math.min(WORKTREE_ADD_TIMEOUT_MAX_MS, Math.max(WORKTREE_ADD_TIMEOUT_MS, scaledMs)), trackedFileCount, source: 'tracked-files' };
}

export function worktreeAddTimeoutSec(seconds: number | undefined): number | undefined {
  return typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 2_147_483
    ? seconds : undefined;
}

export function worktreeAddTimeoutForRepo(
  repoRoot: string,
  countTrackedFilesForRepo: (repoRoot: string, ref?: string) => number | null = countTrackedFiles,
  trackedFileRef?: string,
): WorktreeAddTimeout {
  const seconds = worktreeAddTimeoutSec(getUserConfig().harness?.worktreeAddTimeoutSec);
  if (seconds !== undefined) {
    return { ms: seconds * 1000, trackedFileCount: null, source: 'config' };
  }
  return worktreeAddTimeoutForTrackedFileCount(countTrackedFilesForRepo(repoRoot, trackedFileRef));
}

function worktreeAddFailureLines(stderr: string): { lastProgress: string | null; details: string[] } {
  let lastProgress: string | null = null;
  const details: string[] = [];
  for (const line of stderr.split(/[\r\n]+/).map((value) => value.trim()).filter(Boolean)) {
    if (/^(?:Updating files|Checking out files|Receiving objects|Resolving deltas):\s*\d+%/.test(line)) {
      lastProgress = line;
    } else if (!/^Preparing worktree\b/.test(line)) {
      details.push(line);
    }
  }
  return { lastProgress, details: details.slice(-3) };
}

/** Git metadata left by an interrupted operation in one checkout. */
/** ⚠️ 공개인 이유(무인 리뷰 질의) — `GitResidueObservation.residues` 의 **원소 타입**이라,
 *  이걸 내리면 그 배열을 소비하는 쪽(`dev-pipeline`)이 원소를 이름으로 못 부른다. 관측 계약의
 *  일부라 공개로 둔다. ⛔ 정의 모듈 밖 직접 소비처가 아직 없다는 지적은 사실이고, 그것이
 *  이 타입을 내릴 근거는 아니다(계약은 소비 시점보다 먼저 선언된다). */
export type GitResidueKind = 'cherry-pick' | 'revert' | 'sequencer' | 'merge' | 'rebase' | 'bisect' | 'index-lock';

export type GitResidueObservation =
  | { state: 'observed'; residues: GitResidueKind[] }
  | { state: 'unreadable' };

export interface GitResidueObserverDeps {
  lstat(path: string): void;
  readFile(path: string): string;
}

const DEFAULT_GIT_RESIDUE_OBSERVER_DEPS: GitResidueObserverDeps = {
  lstat: (path) => { lstatSync(path); },
  readFile: (path) => readFileSync(path, 'utf8'),
};

/**
 * Git's on-disk markers for an operation that has stopped before completion.
 * All are per-worktree state: Git places them in the checkout's `gitDir`, not
 * in `commonGitDir`. `REBASE_HEAD` is deliberately absent because the durable
 * rebase control state is `rebase-merge` or `rebase-apply`; `AUTO_MERGE`,
 * `MERGE_MSG`, and `SQUASH_MSG` are auxiliary files, not state on their own.
 * Bisect is included because BISECT_START is Git's persistent resume/abort
 * marker; its companion BISECT_* files are derived state under that marker.
 */
const GIT_RESIDUE_MARKERS = [
  { path: 'CHERRY_PICK_HEAD', kind: 'cherry-pick' },
  { path: 'REVERT_HEAD', kind: 'revert' },
  { path: 'sequencer', kind: 'sequencer' },
  { path: 'MERGE_HEAD', kind: 'merge' },
  { path: 'rebase-merge', kind: 'rebase' },
  { path: 'rebase-apply', kind: 'rebase' },
  { path: 'BISECT_START', kind: 'bisect' },
  { path: 'index.lock', kind: 'index-lock' },
] as const satisfies readonly { path: string; kind: GitResidueKind }[];

function isAbsent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/** Read this checkout's Git control metadata without invoking Git or writing state. */
export function observeGitResidue(repoPath: string, deps: GitResidueObserverDeps = DEFAULT_GIT_RESIDUE_OBSERVER_DEPS): GitResidueObservation {
  try {
    const located = findGitDir(repoPath);
    if (!located) return { state: 'unreadable' };
    const residues: GitResidueKind[] = [];
    for (const marker of GIT_RESIDUE_MARKERS) {
      const markerPath = join(located.gitDir, marker.path);
      try {
        deps.lstat(markerPath);
      } catch (error) {
        if (isAbsent(error)) continue;
        return { state: 'unreadable' };
      }
      let kind = marker.kind;
      if (marker.path === 'sequencer') {
        try {
          const firstCommand = deps.readFile(join(located.gitDir, 'sequencer', 'todo')).trim().split(/\s+/, 1)[0];
          kind = firstCommand === 'pick' ? 'cherry-pick' : 'sequencer';
        } catch (error) {
          if (!isAbsent(error)) return { state: 'unreadable' };
        }
      }
      if (!residues.includes(kind)) residues.push(kind);
    }
    return { state: 'observed', residues };
  } catch {
    return { state: 'unreadable' };
  }
}

export const LIVE_INDEX_LOCK_MAX_AGE_MS = 5 * 60_000;

/** 잔여 때문에 막혔다는 것을 **타입으로** 말한다 — 호출자가 다른 정리 실패와 가를 수 있어야
 *  하고(공유 동작 보존), 멈춘 이유·관측이 산출물까지 살아 남아야 한다(관측 수용 기준). */
export class GitResidueBlockedError extends Error {
  readonly observation: GitResidueObservation;
  readonly worktreePath: string;
  constructor(reason: string, observation: GitResidueObservation, worktreePath: string) {
    super(reason);
    this.name = 'GitResidueBlockedError';
    this.observation = observation;
    this.worktreePath = worktreePath;
  }
}

export type GitResidueGate =
  | { allowed: true; observation: Extract<GitResidueObservation, { state: 'observed' }> }
  | { allowed: false; observation: GitResidueObservation; reason: string };

/** Consume a single read-only residue observation, allowing only a freshly-written index lock. */
export function gateGitResidue(repoPath: string, now = Date.now(), observation = observeGitResidue(repoPath)): GitResidueGate {
  if (observation.state === 'unreadable') {
    return { allowed: false, observation, reason: 'git residue unreadable' };
  }
  const blocking = observation.residues.filter((kind) => {
    if (kind !== 'index-lock') return true;
    const gitDir = findGitDir(repoPath)?.gitDir;
    if (!gitDir) return true;                      // 뿌리를 못 찾으면 판정 불가 → 막는다
    try {
      return now - lstatSync(join(gitDir, 'index.lock')).mtimeMs >= LIVE_INDEX_LOCK_MAX_AGE_MS;
    } catch (error) {
      // ⛔ **사라진 잠금을 막으면 오탐이다**(무인 리뷰 must-fix). 관측과 이 재확인 사이에
      //   정상 git 작업이 끝나 `index.lock` 을 지우는 것은 **흔한 정상 경로**다. 그때
      //   `ENOENT` 가 나는데, 초판은 그것을 `catch → true`(차단)로 삼켰다.
      //   ⇒ 부재는 **해소**다. 나머지 오류(권한 등)만 판정 불가로 보고 막는다.
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
      return true;
    }
  });
  return blocking.length === 0
    ? { allowed: true, observation }
    : { allowed: false, observation, reason: `git residue blocks operation: ${blocking.join(', ')}` };
}

/** 동기 슬립(spawnSync 기반·재시도 백오프용). */
function sleepSyncMs(ms: number): void {
  if (ms <= 0) return;
  spawnSync('sleep', [(ms / 1000).toFixed(3)], { timeout: ms + 1000 });
}

/** Slug for a branch name → safe on-disk directory name. Claude-code
 *  allows `feature/foo` as a branch; we flatten that to `feature-foo`
 *  for the directory so nested dirs don't appear inside .worktrees/. */
export function worktreeDirName(branch: string): string {
  return branch.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^-+|-+$/g, '');
}

/** Root directory where elanous stores a repository's per-branch worktrees.
 *  This is pure path derivation; creation remains the responsibility of createWorktree.
 *
 *  ⛔⭐⭐⭐ `worktreeRoot` 는 **필수**다 — 폴백을 «일부러» 없앴다(리뷰 3R must-fix ②).
 *  종전엔 선택 인자라 안 넘기면 조용히 «형제 배치»로 떨어졌고, 그래서
 *  ***「소비처가 뿌리를 안 넘겼다」가 컴파일러에게 보이지 않았다.*** 소스 스캔으로 그것을 세려던
 *  두 판이 모두 Goodhart 로 판정됐다(별칭·래퍼·복합 인자를 못 본다).
 *  ⇒ 🩹 그래서 **타입이 판정하게** 한다 — 누락은 이제 «컴파일 에러»다.
 *  ⚠️ 옛 «형제» 배치가 필요한 자리는 `dirname(repoRoot)` 를 «명시»로 넘긴다 — 헬퍼를 따로 두지 않는다
 *     (리뷰 4R: 소비처가 테스트뿐인 공개 export 는 표면만 넓힌다). */
export function worktreeParentDir(repoRoot: string, worktreeRoot: string): string {
  return join(worktreeRoot, worktreeRepoScope(repoRoot), `${basename(repoRoot)}.worktrees`);
}

/** 전역 뿌리 아래에서 저장소를 가르는 «중간 폴더» 이름.
 *
 *  ⛔⭐⭐⭐ 왜 필요한가 — 리뷰 5R must-fix ①. 📏 이 기계 실측:
 *  `/Users/…/source/{axon,elan,pilot,project,temp,test}/monad-agent` — ***여섯이 전부 같은 basename***.
 *  형제 배치에선 부모 디렉터리가 그 여섯을 갈랐지만, 전역 뿌리로 모으면 **한 경로를 공유**한다.
 *  ⇒ 🚨 생성이 충돌하고, 더 나쁘게는 ***정리가 남의 저장소 worktree 를 지운다.***
 *
 *  ⛔⭐ 왜 «중간 폴더»이고 `<name>-<hash>.worktrees` 가 «아닌가**: 이 저장소에는
 *  `…/monad-agent.worktrees` 라는 **경로 문자열을 전제하는 소비처**가 있다
 *  (`src/nexus/api/terminals.ts` 의 `parts.indexOf('monad-agent.worktrees')`).
 *  이름에 해시를 «섞으면» 그 자리가 조용히 깨진다. 한 겹을 «앞에» 두면 마지막 마디가 보존된다.
 *  ⇒ 🩹 `<뿌리>/<중간 폴더>/<저장소>.worktrees/<브랜치>` — 대표 이 처음 말한 그 배치이기도 하다. */
export function worktreeRepoScope(repoRoot: string): string {
  // ⛔⭐⭐ `resolve` «만»으로는 안 된다 — 심링크를 안 푼다. macOS 의 `/var` → `/private/var` 처럼
  //   ***같은 저장소가 두 표기를 가지면 해시가 갈려 «다른 중간 폴더»가 된다***(실측: 이 수리 전
  //   `EnterWorktree from inside an existing worktree` 가 그 이유로 실패했다).
  //   ⇒ 실경로로 정규화한다. 경로가 아직 없으면(계획 단계) `resolve` 로 물러선다.
  let resolved = resolve(repoRoot);
  try { resolved = realpathSync(resolved); } catch { /* 없는 경로 — resolve 값 유지 */ }
  // FNV-1a 32bit — 암호용이 아니라 «경로를 가르는» 용도라 짧고 결정론적이면 된다.
  let hash = 0x811c9dc5;
  for (let i = 0; i < resolved.length; i++) {
    hash ^= resolved.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // 사람이 「어느 트리인지」 읽을 수 있게 부모 디렉터리 이름을 앞에 둔다(예: `pilot-1a2b3c4d`).
  const parentName = basename(dirname(resolved)) || 'repo';
  return `${parentName.replace(/[^a-zA-Z0-9._-]/g, '-')}-${hash.toString(16).padStart(8, '0')}`;
}


/** `elanous dev`가 `--base` 생략을 호출자 HEAD와 구별해 전달하는 내부 ref 표식. */
export const DEFAULT_BRANCH_WORKTREE_BASE = 'elanous:default-branch';

/** Worktree dependency-link outcome, separated by action so callers can observe fail-soft setup. */
export interface WorktreeDependencyLinkResult {
  linked: string[];
  skippedMissingSource: string[];
  skippedExistingTarget: string[];
  skippedLockMismatch: string[];
  skippedUnshareableSource: string[];
  failed: Array<{ path: string; reason: string }>;
}

export interface WorktreeDependencyLinkDeps {
  symlink?: (target: string, path: string, type: 'dir') => void;
  sharedStoreRoot?: string;
  copyTree?: (source: string, destination: string) => void;
  /** Deterministic lock-protocol seams for simulation tests. */
  testHooks?: {
    lockWaitMs?: number;
    afterLockQuarantined?: (lockPath: string) => void;
    beforeRecoveryGateQuarantineRename?: (gatePath: string) => void;
    onRecoveryGateWait?: (gatePath: string) => void;
  };
}

function worktreeDependencyStoreRoot(override?: string): string {
  return override ?? process.env.ELANOUS_WORKTREE_DEPS_DIR ?? join(elanousStateRoot(), 'worktree-deps');
}

function worktreeDependencyRepoScope(repoRoot: string): string {
  let identity = resolve(repoRoot);
  try { identity = realpathSync(findGitDir(repoRoot)?.commonGitDir ?? repoRoot); } catch { /* use resolved repo root */ }
  return createHash('sha256').update(identity).digest('hex').slice(0, 16);
}

function dependencyLockfile(root: string, relativePath: string): string {
  const rootPath = resolve(root);
  let current = resolve(rootPath, dirname(relativePath));
  while (current === rootPath || current.startsWith(`${rootPath}${sep}`)) {
    const candidate = join(current, 'bun.lock');
    if (existsSync(candidate)) return candidate;
    if (current === rootPath) break;
    current = dirname(current);
  }
  return join(rootPath, 'bun.lock');
}

/** The one tree whose app has workspace packages of its own (apps/pwa/package.json `workspaces`). */
const WEB_DEPENDENCY_PATH = 'apps/pwa/node_modules';

/** Whether a manifest depends on a package in any way · unreadable = yes, so nothing is shared on a guess. */
function manifestDeclares(manifestPath: string, name: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some(kind => name in ((manifest[kind] ?? {}) as object));
  } catch { return true; }
}

/** The link an installer makes for a workspace package of the web app (`node_modules/@scope/name` → `../../src/…`). The copy keeps the
 *  link as it is, so there it points at nothing and an import of that name fails at once instead of reading another checkout's source.
 *  Shared only while nothing depends on the package, and only when no other package lies between the app and it. */
function isUnusedWorkspaceLink(directory: string, path: string, resolvedLink: string): boolean {
  const name = relative(directory, path).split(sep).join('/');
  if (!/^(?:@[^/]+\/)?[^/@.][^/]*$/u.test(name)) return false;
  try {
    const home = realpathSync(dirname(directory));
    if (!resolvedLink.startsWith(`${home}${sep}`) || relative(home, resolvedLink).split(sep).includes('node_modules')) return false;
    for (let at = dirname(resolvedLink); at !== home; at = dirname(at)) if (existsSync(join(at, 'package.json'))) return false;
    return (JSON.parse(readFileSync(join(resolvedLink, 'package.json'), 'utf8')) as { name?: unknown }).name === name
      && !manifestDeclares(join(home, 'package.json'), name);
  } catch { return false; }
}

/** Workspace links a shared copy kept (they point at nothing there) that this work folder's own manifest depends on. */
function neededWorkspaceLinks(store: string, manifestPath: string): string[] {
  const names = readdirSync(store).flatMap(name => name.startsWith('@') ? readdirSync(join(store, name)).map(child => `${name}/${child}`) : [name]);
  return names.filter(name => lstatSync(join(store, name)).isSymbolicLink() && !existsSync(join(store, name)) && manifestDeclares(manifestPath, name));
}

function hasExternalDependencySymlink(directory: string, workspaceLinks: boolean): boolean {
  let root: string;
  try { root = realpathSync(directory); } catch { return false; }
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop()!;
    let entries: Dirent[];
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { return true; }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          // cp -R preserves absolute links verbatim, including links back into
          // the mutable source tree. A shared copy must not retain that alias.
          if (isAbsolute(readlinkSync(path))) return true;
          const resolvedLink = realpathSync(path);
          if (resolvedLink !== root && !resolvedLink.startsWith(`${root}${sep}`) 
            && !(workspaceLinks && isUnusedWorkspaceLink(directory, path, resolvedLink))) return true;
        } catch { return true; }
      } else if (entry.isDirectory()) pending.push(path);
    }
  }
  return false;
}

const WORKTREE_DEPENDENCY_LOCK_WAIT_MS = 15 * 60_000;
const WORKTREE_DEPENDENCY_ORPHAN_LOCK_GRACE_MS = 30_000;

function dependencyStoreLockIsStale(lockPath: string): boolean {
  let lockStat;
  try {
    lockStat = lstatSync(lockPath);
    if (!lockStat.isDirectory()) return false;
  } catch { return false; }
  if (Date.now() - lockStat.mtimeMs <= WORKTREE_DEPENDENCY_ORPHAN_LOCK_GRACE_MS) return false;

  let owner: { pid?: unknown } | undefined;
  try {
    owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8')) as { pid?: unknown };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    // An absent/partially-written owner marker can be reclaimed only after the
    // directory grace period above. Permission and other I/O failures stay shut.
    if (code !== 'ENOENT' && !(error instanceof SyntaxError)) return false;
  }
  const pid = owner?.pid;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException)?.code === 'ESRCH'; }
}

function releaseOwnedDependencyLock(lockPath: string, token: string): void {
  try {
    const owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8')) as { token?: unknown };
    if (owner.token === token) rmSync(lockPath, { recursive: true, force: true });
  } catch { /* never remove a lock whose ownership cannot be proven */ }
}

const RECOVERY_GATE_FLOCK_EX_NB = 2 | 4;
const RECOVERY_GATE_FLOCK_UN = 8;
let recoveryGateFlockFn: ((fd: number, op: number) => number) | null | undefined;

function loadRecoveryGateFlock(): ((fd: number, op: number) => number) | null {
  if (recoveryGateFlockFn !== undefined) return recoveryGateFlockFn;
  if (process.platform !== 'darwin' && process.platform !== 'linux') return (recoveryGateFlockFn = null);
  try {
    const lib = dlopen(process.platform === 'darwin' ? 'libSystem.B.dylib' : 'libc.so.6', {
      flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    });
    return (recoveryGateFlockFn = (fd, op) => lib.symbols.flock(fd, op) as number);
  } catch {
    return (recoveryGateFlockFn = null);
  }
}

function tryWithRecoveryGateFlock<T>(gatePath: string, action: () => T, onContended: () => T): T {
  const flock = loadRecoveryGateFlock();
  if (!flock) return action();
  // Keep the flock inode in place: unlinking it would let a contender lock a new
  // inode while the current holder still serializes reclamation on the old one.
  const fd = openSync(`${gatePath}.flock`, 'a+', 0o600);
  if (flock(fd, RECOVERY_GATE_FLOCK_EX_NB) !== 0) {
    closeSync(fd);
    return onContended();
  }
  try { return action(); }
  finally {
    try { flock(fd, RECOVERY_GATE_FLOCK_UN); } finally { closeSync(fd); }
  }
}

/** Atomically move an aged orphan directory away; callers revalidate after the rename. */
function quarantineStaleDependencyLock(
  lockPath: string,
  beforeQuarantineRename?: (lockPath: string) => void,
): string | null {
  if (!dependencyStoreLockIsStale(lockPath)) return null;
  beforeQuarantineRename?.(lockPath);
  const quarantinePath = `${lockPath}.stale-${process.pid}-${randomUUID()}`;
  try { renameSync(lockPath, quarantinePath); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'EEXIST' || code === 'ENOTEMPTY') return null;
    throw error;
  }
  // Recheck the atomically moved directory before discarding it. If a competing
  // claimant replaced the observed lock between inspection and rename, restore
  // it when possible and leave all data intact.
  if (!dependencyStoreLockIsStale(quarantinePath)) {
    try { renameSync(quarantinePath, lockPath); }
    catch { /* preserve the moved lock in quarantine rather than deleting it */ }
    return null;
  }
  return quarantinePath;
}

function reapStaleDependencyRecoveryGateLocked(
  gatePath: string,
  beforeQuarantineRename?: (gatePath: string) => void,
): boolean {
  const quarantinePath = quarantineStaleDependencyLock(gatePath, beforeQuarantineRename);
  if (!quarantinePath) return false;
  rmSync(quarantinePath, { recursive: true, force: true });
  return true;
}

/** Atomically quarantine and remove a stale recovery gate whose owner has died. */
function reapStaleDependencyRecoveryGate(
  gatePath: string,
  beforeQuarantineRename?: (gatePath: string) => void,
): boolean {
  return tryWithRecoveryGateFlock(
    gatePath,
    () => reapStaleDependencyRecoveryGateLocked(gatePath, beforeQuarantineRename),
    () => false,
  );
}

/** Acquire an atomic gate that serializes stale-lock recovery with every new lock claimant. */
function acquireDependencyRecoveryGate(
  gatePath: string,
  beforeQuarantineRename?: (gatePath: string) => void,
): string | null {
  return tryWithRecoveryGateFlock(
    gatePath,
    () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          mkdirSync(gatePath);
          const token = randomUUID();
          writeFileSync(join(gatePath, 'owner.json'), JSON.stringify({ pid: process.pid, startedAt: Date.now(), token }), { flag: 'wx' });
          return token;
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
          if (!reapStaleDependencyRecoveryGateLocked(gatePath, beforeQuarantineRename)) return null;
        }
      }
      return null;
    },
    () => null,
  );
}

function dependencyRecoveryGateExists(lockPath: string): boolean {
  try { lstatSync(`${lockPath}.recovery`); return true; }
  catch (error) { return (error as NodeJS.ErrnoException)?.code !== 'ENOENT'; }
}

/** Atomically quarantine an aged orphan while the recovery gate excludes other claimants. */
function recoverDependencyStoreLock(
  lockPath: string,
  afterLockQuarantined?: (lockPath: string) => void,
  beforeRecoveryGateQuarantineRename?: (gatePath: string) => void,
): boolean {
  if (!dependencyStoreLockIsStale(lockPath)) return false;
  const gatePath = `${lockPath}.recovery`;
  const token = acquireDependencyRecoveryGate(gatePath, beforeRecoveryGateQuarantineRename);
  if (!token) return false;
  try {
    // A contender may have installed a fresh owner while this process acquired
    // the gate. Recheck under the gate before changing the claim path.
    if (!dependencyStoreLockIsStale(lockPath)) return false;
    const quarantinePath = quarantineStaleDependencyLock(lockPath);
    if (!quarantinePath) return false;
    afterLockQuarantined?.(lockPath);
    rmSync(quarantinePath, { recursive: true, force: true });
    return true;
  } finally {
    // A failed recovery leaves quarantined contents available for inspection.
    releaseOwnedDependencyLock(gatePath, token);
  }
}

/**
 * Where a dependency tree lives inside the shared store. The last segment must stay `node_modules`: Bun/Node resolve a
 * package by walking up from its REAL path looking for directories named `node_modules`, so a flat
 * `apps__pwa__node_modules` store dir hid every sibling package (11-27 TA: `next build` → «Cannot find module
 * 'styled-jsx/package.json'» on every harness main-sync PWA build). `apps/pwa/node_modules` → `apps__pwa/node_modules`.
 */
export function sharedDependencyStoreEntry(relativePath: string): string {
  const parts = relativePath.split('/').filter(Boolean);
  const last = parts.pop() ?? relativePath;
  return parts.length ? join(parts.join('__'), last) : last;
}

function isManagedDependencyLink(target: string, repoRoot: string, relativePath: string, storeRoot: string): boolean {
  try {
    if (!lstatSync(target).isSymbolicLink()) return false;
    const link = readlinkSync(target);
    const resolved = resolve(dirname(target), link);
    const direct = resolve(repoRoot, relativePath);
    if (resolved === direct || resolved === resolve(storeRoot, worktreeDependencyRepoScope(repoRoot), createHash('sha256').update(readFileSync(dependencyLockfile(repoRoot, relativePath))).digest('hex'), sharedDependencyStoreEntry(relativePath))) return true;
    const scopePrefix = `${resolve(storeRoot, worktreeDependencyRepoScope(repoRoot))}${sep}`;
    // the legacy flat name (apps__pwa__node_modules) is still ours — it is detached and replaced, never preserved
    return resolved.startsWith(scopePrefix)
      && (resolved.endsWith(`${sep}${sharedDependencyStoreEntry(relativePath)}`) || basename(resolved) === relativePath.replaceAll('/', '__'));
  } catch { return false; }
}

function detachManagedDependencyLink(target: string, repoRoot: string, relativePath: string, storeRoot: string): boolean {
  try {
    if (!lstatSync(target).isSymbolicLink()) return true;
    if (!isManagedDependencyLink(target, repoRoot, relativePath, storeRoot)) return false;
    unlinkSync(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
}

/** Serialize creation of one lock-scoped copy; aged orphan locks are atomically recovered. */
function withWorktreeDependencyStoreLock<T>(
  storePath: string,
  action: () => T,
  testHooks: WorktreeDependencyLinkDeps['testHooks'] = {},
): T {
  const lockPath = `${storePath}.lock`;
  const recoveryPath = `${lockPath}.recovery`;
  // a nested store entry (apps__pwa/node_modules) needs its parent before the lock dir can be created
  mkdirSync(dirname(storePath), { recursive: true });
  const deadline = Date.now() + (testHooks.lockWaitMs ?? WORKTREE_DEPENDENCY_LOCK_WAIT_MS);
  const token = randomUUID();
  for (;;) {
    if (dependencyRecoveryGateExists(lockPath)) {
      testHooks.onRecoveryGateWait?.(recoveryPath);
      if (reapStaleDependencyRecoveryGate(recoveryPath, testHooks.beforeRecoveryGateQuarantineRename)) continue;
      if (Date.now() >= deadline) throw new Error(`timed out waiting for dependency-store recovery gate: ${recoveryPath}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      continue;
    }
    try {
      mkdirSync(lockPath);
      writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({ pid: process.pid, startedAt: Date.now(), token }), { flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (recoverDependencyStoreLock(lockPath, testHooks.afterLockQuarantined, testHooks.beforeRecoveryGateQuarantineRename)) continue;
      if (Date.now() >= deadline) throw new Error(`timed out waiting for dependency-store lock: ${lockPath}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  // A recovery gate may have appeared after the initial check but before our
  // mkdir. Keep the newly-created lock idle until that recovery transaction ends.
  while (dependencyRecoveryGateExists(lockPath)) {
    testHooks.onRecoveryGateWait?.(recoveryPath);
    if (reapStaleDependencyRecoveryGate(recoveryPath, testHooks.beforeRecoveryGateQuarantineRename)) continue;
    if (Date.now() >= deadline) {
      releaseOwnedDependencyLock(lockPath, token);
      throw new Error(`timed out waiting for dependency-store recovery gate: ${recoveryPath}`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  try { return action(); }
  finally { releaseOwnedDependencyLock(lockPath, token); }
}

/** Hashing a sealed store takes seconds, and 52 s from a cold disk (12-22): eight capsules on two threads all waited for it. The answer is
 *  written beside the store, so every process and thread of the host shares it while the completion marker is the same file. */
const VERIFIED_STORE_MS = 60 * 60_000;
function storeVerifiedAt(path: string, sealed: string): boolean {
  try {
    const seen = JSON.parse(readFileSync(path, 'utf8')) as { sealed?: unknown; at?: unknown }, age = Date.now() - Number(seen.at);
    return seen.sealed === sealed && age >= 0 && age < VERIFIED_STORE_MS;
  } catch { return false; }
}

function ensureSharedDependencyStoreCopy(
  source: string,
  directSource: string,
  copyTree: (source: string, destination: string) => void,
  testHooks: WorktreeDependencyLinkDeps['testHooks'] = {},
  workspaceLinks = false,
): 'ready' | 'unshareable' {
  return withWorktreeDependencyStoreLock(source, () => {
    const marker = `${source}.complete.json`, verified = `${source}.verified.json`;
    const manifest = join(dirname(directSource), 'package.json');
    let verifiedReady = false, sealed = '', trusted = false;
    try {
      const expected = JSON.parse(readFileSync(marker, 'utf8')) as { digest?: unknown };
      const stat = lstatSync(marker);
      sealed = `${stat.ino}:${stat.mtimeMs}:${expected.digest}`;
      trusted = storeVerifiedAt(verified, sealed);
      verifiedReady = lstatSync(source).isDirectory() && typeof expected.digest === 'string'
        && (trusted || digestDependencyTree(source) === expected.digest)
        && missingManifestDependencies(source, manifest).length === 0;
    } catch { /* a missing, malformed, or unreadable completion marker requires rebuilding */ }
    if (verifiedReady) {
      if (!trusted) {
        try { writeFileSync(verified, JSON.stringify({ sealed, at: Date.now() })); }
        catch { /* receipt write is best-effort; the store is already verified */ }
      }
      return 'ready';
    }
    rmSync(verified, { force: true });
    removeDependencyTree(source);
    rmSync(marker, { force: true });
    if (hasExternalDependencySymlink(directSource, workspaceLinks)) return 'unshareable';
    // The store is keyed by the lockfile, but the source tree is whatever was last installed there: a checkout whose
    // lockfile moved on without a reinstall would seal a stale tree (read-only) under the new key, and every worktree's
    // build then fails writing into it. Share only a tree that carries every package its manifest declares.
    const missing = missingManifestDependencies(directSource, manifest);
    if (missing.length > 0) {
      debug.log('git-fs.worktree', 'dependencies.source-stale', { source: directSource, missing: missing.slice(0, 8), count: missing.length }, { level: 'warn' });
      return 'unshareable';
    }
    const staging = `${source}.building-${process.pid}`;
    removeDependencyTree(staging);
    mkdirSync(dirname(source), { recursive: true });
    try {
      copyTree(realpathSync(directSource), staging);
      const digest = digestDependencyTree(staging);
      makeDependencyTreeReadOnly(staging);
      renameSync(staging, source);
      writeFileSync(marker, JSON.stringify({ digest }), { flag: 'wx' });
    } catch (error) {
      removeDependencyTree(staging);
      removeDependencyTree(source);
      rmSync(marker, { force: true });
      throw error;
    }
    return 'ready';
  }, testHooks);
}

/** Packages the manifest beside a dependency tree declares (dependencies ⊕ devDependencies) that the tree lacks · no manifest = none. */
export function missingManifestDependencies(nodeModules: string, manifestPath: string): string[] {
  let manifest: { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as typeof manifest; } catch { return []; }
  const names = [...new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {})])];
  return names.filter((name) => !existsSync(join(nodeModules, name, 'package.json')));
}

/** Reads through one small buffer: hashing a whole store with one string per file held several GB of the capsule host's memory.
 *  Base64 of a chunk whose length is a multiple of three equals that part of the whole file's base64, so stored digests stay valid. */
export function digestDependencyTree(root: string, chunkBytes = 3 * 16_384): string {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(chunkBytes);
  const updateFile = (path: string): void => {
    const fd = openSync(path, 'r');
    try {
      for (;;) {
        let filled = 0;
        while (filled < buffer.length) {
          const read = readSync(fd, buffer, filled, buffer.length - filled, null);
          if (!read) break;
          filled += read;
        }
        if (filled) hash.update(buffer.toString('base64', 0, filled));
        if (filled < buffer.length) return;
      }
    } finally { closeSync(fd); }
  };
  const visit = (path: string, relative: string): void => {
    const stat = lstatSync(path);
    hash.update(`${relative}\0${stat.mode & ~0o222}\0`);
    if (stat.isSymbolicLink()) hash.update(`link:${readlinkSync(path)}\0`);
    else if (stat.isDirectory()) {
      hash.update('dir\0');
      for (const name of readdirSync(path).sort()) visit(join(path, name), relative ? `${relative}/${name}` : name);
    } else { hash.update('file:'); updateFile(path); hash.update('\0'); }
  };
  visit(root, '');
  return hash.digest('hex');
}

function removeDependencyTree(root: string): void {
  try {
    const stat = lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) { rmSync(root, { force: true }); return; }
    chmodSync(root, stat.mode | 0o700);
    for (const entry of readdirSync(root, { withFileTypes: true })) removeDependencyTree(join(root, entry.name));
    rmdirSync(root);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

/**
 * Remove a disposable scratch path only when its real path is inside this run's
 * scratch root. Shared dependency stores can be symlink targets, so this boundary
 * deliberately rejects symlink roots and never resolves a link for deletion.
 * Cleanup errors are observable but fail soft so an EXIT trap cannot replace the
 * gate's measured exit status.
 */
export function removeWorktreeDependencyScratch(targetPath: string, scratchRoot: string): boolean {
  const logFailure = (reason: string): false => {
    debug.log('git-fs.worktree', 'dependency-scratch.cleanup-failed', {
      target: basename(targetPath), reason,
    }, { level: 'warn' });
    return false;
  };

  try {
    const scratchStat = lstatSync(scratchRoot);
    if (scratchStat.isSymbolicLink() || !scratchStat.isDirectory()) return logFailure('invalid-scratch-root');
    const lexicalRoot = resolve(scratchRoot);
    const cwd = process.cwd();
    const rawTarget = isAbsolute(targetPath) ? targetPath : `${cwd === sep ? '' : cwd}${sep}${targetPath}`;
    if (rawTarget !== lexicalRoot && !rawTarget.startsWith(`${lexicalRoot}${sep}`)) return logFailure('target-outside-scratch');
    let current = lexicalRoot;
    const rawRelative = rawTarget === lexicalRoot ? '' : rawTarget.slice(lexicalRoot.length + 1);
    for (const part of rawRelative ? rawRelative.split(sep) : []) {
      if (!part || part === '.') continue;
      if (part === '..') {
        current = dirname(current);
        if (current !== lexicalRoot && !current.startsWith(`${lexicalRoot}${sep}`)) return logFailure('target-outside-scratch');
        continue;
      }
      current = join(current, part);
      if (lstatSync(current).isSymbolicLink()) return logFailure('target-path-contains-symlink');
    }
    const targetStat = lstatSync(targetPath);
    if (targetStat.isSymbolicLink()) return logFailure('target-is-symlink');

    const canonicalScratch = realpathSync(scratchRoot);
    const canonicalTarget = realpathSync(targetPath);
    if (canonicalScratch !== lexicalRoot) return logFailure('scratch-root-path-contains-symlink');
    if (canonicalTarget !== canonicalScratch && !canonicalTarget.startsWith(`${canonicalScratch}${sep}`)) {
      return logFailure('target-outside-scratch');
    }
    removeDependencyTree(canonicalTarget);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    return logFailure((error as NodeJS.ErrnoException).code ?? 'cleanup-error');
  }
}

function makeDependencyTreeReadOnly(root: string): void {
  const pending = [root];
  const directories: string[] = [];
  while (pending.length > 0) {
    const current = pending.pop()!;
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      directories.push(current);
      for (const entry of readdirSync(current, { withFileTypes: true })) pending.push(join(current, entry.name));
    } else chmodSync(current, stat.mode & ~0o222);
  }
  for (const directory of directories.reverse()) {
    const stat = lstatSync(directory);
    chmodSync(directory, stat.mode & ~0o222);
  }
}

/** Untracked dependency locations every elanous worktree shares from its source checkout. */
export const DEFAULT_WORKTREE_DEPENDENCY_PATHS = [
  'node_modules',
  'apps/pwa/node_modules',
] as const;

/**
 * Link common and caller-selected, untracked dependencies from a repository into a worktree.
 * Every entry is independent: an unavailable source, an existing target, or a
 * filesystem failure is recorded without preventing subsequent entries.
 */
export function linkWorktreeDependencies(
  repoRoot: string,
  worktreePath: string,
  relativePaths: readonly string[] = [],
  deps: WorktreeDependencyLinkDeps = {},
): WorktreeDependencyLinkResult {
  const result: WorktreeDependencyLinkResult = {
    linked: [],
    skippedMissingSource: [],
    skippedExistingTarget: [],
    skippedLockMismatch: [],
    skippedUnshareableSource: [],
    failed: [],
  };
  const link = deps.symlink ?? ((source, target, type) => symlinkSync(source, target, type));
  const copyTree = deps.copyTree ?? ((source, destination) => {
    const copy = spawnSync('cp', process.platform === 'darwin' ? ['-cR', source, destination] : ['-R', source, destination], { encoding: 'utf8', timeout: WORKTREE_DEPENDENCY_INSTALL_TIMEOUT_MS });
    if (copy.status !== 0 || copy.error) throw new Error((copy.stderr || copy.error?.message || `cp exited ${copy.status}`).trim());
  });
  const plannedPaths = [...new Set([...DEFAULT_WORKTREE_DEPENDENCY_PATHS, ...relativePaths])];
  const sharedStoreRoot = worktreeDependencyStoreRoot(deps.sharedStoreRoot);
  for (const relativePath of plannedPaths) {
    const target = join(worktreePath, relativePath);
    // Root and nested workspaces can have independent lockfiles. Resolve the
    // nearest lockfile for each dependency path before choosing its store key.
    const sourceLock = dependencyLockfile(repoRoot, relativePath);
    const targetLock = dependencyLockfile(worktreePath, relativePath);
    let sourceLockBytes: Buffer | null = null;
    let targetLockBytes: Buffer | null = null;
    try { sourceLockBytes = readFileSync(sourceLock); } catch { /* fail closed on unreadable lockfiles */ }
    try { targetLockBytes = readFileSync(targetLock); } catch { /* missing target lock cannot safely share */ }
    const lockMismatch = !sourceLockBytes || !targetLockBytes || !sourceLockBytes.equals(targetLockBytes);
    let sharedStore: string | null = null;
    let sharedStoreError: string | null = null;
    if (!lockMismatch && sourceLockBytes) {
      const lockHash = createHash('sha256').update(sourceLockBytes).digest('hex');
      sharedStore = join(sharedStoreRoot, worktreeDependencyRepoScope(repoRoot), lockHash);
      try { mkdirSync(sharedStore, { recursive: true }); }
      catch (error) { sharedStoreError = String(error); }
    }
    const directSource = join(repoRoot, relativePath);
    const detachManaged = (): boolean => detachManagedDependencyLink(target, repoRoot, relativePath, sharedStoreRoot);
    if (lockMismatch) {
      try {
        if (!detachManaged()) result.failed.push({ path: relativePath, reason: 'existing dependency symlink is not managed; preserving it' });
      } catch (error) { result.failed.push({ path: relativePath, reason: String(error) }); }
      if (!result.skippedUnshareableSource.includes(relativePath)) result.skippedLockMismatch.push(relativePath);
      continue;
    }
    const source = sharedStore ? join(sharedStore, sharedDependencyStoreEntry(relativePath)) : directSource;
    if (sharedStoreError) {
      try { if (!detachManaged()) result.failed.push({ path: relativePath, reason: 'existing dependency symlink is not managed; preserving it' }); }
      catch (error) { result.failed.push({ path: relativePath, reason: String(error) }); }
      result.failed.push({ path: relativePath, reason: sharedStoreError });
      continue;
    }
    if (sharedStore && existsSync(directSource)) {
      try {
        const web = relativePath === WEB_DEPENDENCY_PATH;
        const storeStatus = ensureSharedDependencyStoreCopy(source, directSource, copyTree, deps.testHooks, web);
        if (storeStatus === 'unshareable' || (web && neededWorkspaceLinks(source, join(dirname(target), 'package.json')).length > 0)) {
          try { if (!detachManaged()) result.failed.push({ path: relativePath, reason: 'existing dependency symlink is not managed; preserving it' }); }
          catch (error) { result.failed.push({ path: relativePath, reason: String(error) }); }
          result.skippedUnshareableSource.push(relativePath);
          continue;
        }
      } catch (error) {
        try { if (!detachManaged()) result.failed.push({ path: relativePath, reason: 'existing dependency symlink is not managed; preserving it' }); }
        catch (unlinkError) { result.failed.push({ path: relativePath, reason: String(unlinkError) }); }
        result.failed.push({ path: relativePath, reason: String(error) });
        continue;
      }
    }
    try {
      if (lstatSync(target).isSymbolicLink() && readlinkSync(target) !== source) {
        if (!detachManaged()) {
          result.failed.push({ path: relativePath, reason: 'existing dependency symlink is not managed; preserving it' });
          continue;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { result.failed.push({ path: relativePath, reason: String(error) }); continue; }
    }
    if (!existsSync(source)) {
      result.skippedMissingSource.push(relativePath);
      continue;
    }
    if (existsSync(target)) {
      result.skippedExistingTarget.push(relativePath);
      continue;
    }
    try {
      mkdirSync(dirname(target), { recursive: true });
      link(source, target, 'dir');
      result.linked.push(relativePath);
    } catch (error) {
      result.failed.push({ path: relativePath, reason: String(error) });
    }
  }
  return result;
}

const WORKTREE_DEPENDENCY_INSTALL_TIMEOUT_MS = 600_000;

/** A lockfile-bearing child must have dependencies before its tests start. */
export class WorktreeDependencyPreparationError extends Error {
  readonly code = 'WORKTREE_DEPENDENCIES_UNAVAILABLE';
  constructor(readonly worktreePath: string, readonly dependencyPath: string, readonly reason: string) {
    super(`worktree dependencies unavailable (${dependencyPath}) at ${worktreePath}: ${reason}`);
    this.name = 'WorktreeDependencyPreparationError';
  }
}

function bakedDependenciesMatch(repoTree: string, bakedTree: string): boolean {
  try {
    if (!existsSync(join(bakedTree, 'node_modules'))) return false;
    if (!readFileSync(join(repoTree, 'bun.lock')).equals(readFileSync(join(bakedTree, 'bun.lock')))) return false;
    const source = projectDepsManifest(JSON.parse(readFileSync(join(repoTree, 'package.json'), 'utf8')) as Record<string, unknown>);
    const baked = projectDepsManifest(JSON.parse(readFileSync(join(bakedTree, 'package.json'), 'utf8')) as Record<string, unknown>);
    return JSON.stringify(source) === JSON.stringify(baked);
  } catch { return false; }
}

/** Pod source may omit node_modules while the image carries matching baked dependencies. */
export function worktreeDependenciesAvailable(repoRoot: string, fallbackRoot = GATE_DEPS_DIR): boolean {
  for (const tree of GATE_DEPS_TREES) {
    const repoTree = join(repoRoot, tree);
    if (!existsSync(join(repoTree, 'package.json')) || !existsSync(join(repoTree, 'bun.lock'))) continue;
    if (existsSync(join(repoTree, 'node_modules'))) continue;
    if (!bakedDependenciesMatch(repoTree, join(fallbackRoot, tree))) return false;
  }
  return true;
}

/** POD-LEAN-PWA-PROFILE: returns true when goal metadata or target paths reference apps/pwa or PWA build inputs. */
export function goalTouchesPwa(input: {
  readonly goalFile?: string;
  readonly goalTitle?: string;
  readonly goalDescription?: string;
  readonly targetPaths?: readonly string[];
}): boolean {
  const paths = input.targetPaths ?? [];
  if (paths.some((p) => /(?:^|\/)apps\/pwa(?:\/|$)|next\.config/i.test(p))) return true;
  const text = [input.goalFile, input.goalTitle, input.goalDescription].filter(Boolean).join('\n');
  if (!text.trim()) return false;
  return /\bapps\/pwa\b|\bpwa-build\b|\bnext\.config\b|\bPWA\b/i.test(text);
}

/** POD-LEAN-PWA-PROFILE: hydrate only apps/pwa dependencies on demand right before a PWA-reachable gate runs. */
export function preparePwaDependenciesOnDemand(
  repoRoot: string,
  worktreePath: string,
  opts: Pick<CreateWorktreeOpts, 'dependencyFallbackRoot' | 'dependencyInstallTimeoutMs'> = {},
  deps: WorktreeAddDeps = {},
): void {
  prepareWorktreeDependencies(
    repoRoot,
    worktreePath,
    { ...opts, dependencyTrees: ['apps/pwa'], skipPwaDependencies: false },
    deps,
  );
}

export function prepareWorktreeDependencies(
  repoRoot: string,
  worktreePath: string,
  opts: Pick<CreateWorktreeOpts, 'dependencyFallbackRoot' | 'dependencyInstallTimeoutMs' | 'skipPwaDependencies' | 'dependencyTrees'>,
  deps: WorktreeAddDeps,
): void {
  const fallbackRoot = opts.dependencyFallbackRoot?.trim() || GATE_DEPS_DIR;
  const timeoutMs = opts.dependencyInstallTimeoutMs ?? WORKTREE_DEPENDENCY_INSTALL_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('dependencyInstallTimeoutMs must be a positive integer');
  const trees = opts.dependencyTrees ?? GATE_DEPS_TREES;
  for (const tree of trees) {
    const targetTree = join(worktreePath, tree);
    const relativePath = tree === '.' ? 'node_modules' : 'apps/pwa/node_modules';
    const target = join(worktreePath, relativePath);
    const source = join(repoRoot, relativePath);
    const fallbackTree = join(fallbackRoot, tree);
    const fallback = join(fallbackTree, 'node_modules');
    const report = (installed: boolean, ok: boolean, error: string | null, method: string): void => {
      debug.log('git-fs.worktree', 'dependencies.prepared', {
        worktreePath, path: relativePath, source, fallback, installed, ok, error, method,
      }, ok ? undefined : { level: 'warn' });
    };
    if (tree === 'apps/pwa' && opts.skipPwaDependencies === true) {
      report(false, true, null, 'lean-skipped');
      continue;
    }
    // Detach only links created by this mechanism. User-owned dependency links
    // survive lock changes and missing lockfiles unchanged.
    try {
      if (lstatSync(target).isSymbolicLink()) {
        const storeRoot = worktreeDependencyStoreRoot(deps.sharedDependencyStoreRoot);
        const linkedTo = resolve(dirname(target), readlinkSync(target));
        let locksMatch = false;
        try { locksMatch = readFileSync(dependencyLockfile(repoRoot, relativePath)).equals(readFileSync(dependencyLockfile(worktreePath, relativePath))); }
        catch { /* no lock contract means cached links are stale */ }
        let linkedToCurrentStore = false;
        try {
          const sourceLock = readFileSync(dependencyLockfile(repoRoot, relativePath));
          const targetLock = readFileSync(dependencyLockfile(worktreePath, relativePath));
          linkedToCurrentStore = isManagedDependencyLink(target, repoRoot, relativePath, storeRoot)
            && linkedTo === resolve(storeRoot, worktreeDependencyRepoScope(repoRoot), createHash('sha256').update(targetLock).digest('hex'), sharedDependencyStoreEntry(relativePath))
            && sourceLock.equals(targetLock);
        } catch { /* missing lockfiles make an old store link stale */ }
        const linkedToCurrentDirect = linkedTo === resolve(source) && locksMatch;
        const linkedToCurrentFallback = linkedTo === resolve(fallback) && bakedDependenciesMatch(targetTree, fallbackTree);
        const managed = linkedTo === resolve(source) || linkedTo === resolve(fallback) || isManagedDependencyLink(target, repoRoot, relativePath, storeRoot);
        if (linkedToCurrentStore || linkedToCurrentDirect || linkedToCurrentFallback) { /* retain the current managed link */ }
        else if (managed) unlinkSync(target);
        else {
          report(false, false, 'existing dependency symlink is not managed; preserving it', 'conflict');
          continue;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (existsSync(target)) { report(false, true, null, existsSync(source) ? 'source' : 'existing'); continue; }
    // Plain git repositories without a Bun lockfile have no dependency contract.
    if (!existsSync(join(targetTree, 'package.json')) || !existsSync(join(targetTree, 'bun.lock'))) {
      report(false, true, null, 'not-required');
      continue;
    }
    if (bakedDependenciesMatch(targetTree, fallbackTree)) {
      try {
        mkdirSync(dirname(target), { recursive: true });
        symlinkSync(fallback, target, 'dir');
        report(false, true, null, 'fallback');
        continue;
      } catch (error) {
        debug.log('git-fs.worktree', 'dependencies.fallback-failed', { worktreePath, path: relativePath, error: String(error) }, { level: 'warn' });
      }
    }
    let result: { status: number | null; stderr?: string | null; error?: Error };
    try {
      result = deps.installDependencies
        ? deps.installDependencies(targetTree, timeoutMs)
        : spawnSync('bun', ['install', '--frozen-lockfile'], { cwd: targetTree, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      report(true, false, reason, 'install');
      throw new WorktreeDependencyPreparationError(worktreePath, relativePath, reason);
    }
    if (result.status === 0 && existsSync(target)) { report(true, true, null, 'install'); continue; }
    const reason = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
      ? `install timed out after ${timeoutMs}ms`
      : (result.stderr ?? result.error?.message ?? `install exited ${result.status}`).trim().slice(-4096) || `install exited ${result.status}`;
    report(true, false, reason, 'install');
    throw new WorktreeDependencyPreparationError(worktreePath, relativePath, reason);
  }
}

export interface CreateWorktreeOpts {
  /** Absolute repo root (main checkout). */
  repoRoot: string;
  /** Branch name — user-supplied. Slug-validated. */
  branch: string;
  /** Root directory that holds this repository's worktree parent.
   *  ⛔⭐ **필수다** — 생략하면 컴파일 에러다(리뷰 3R must-fix ②).
   *  프로덕션은 `configuredWorktreeRoot()` 를, 테스트는 임시 디렉터리를 넘긴다.
   *  형제 배치가 필요하면 `dirname(repoRoot)` 를 명시로 넘긴다. */
  worktreeRoot: string;
  /** Optional base branch / commit to branch from. Default: the
   *  current HEAD of repoRoot. */
  base?: string;
  /** ★ 재실행 견고화(대표 지시 2026-07-12) — 안정 브랜치/경로가 이전 세대에서 고아로
   *  남았을 때 하드 실패("branch already exists"·"path already exists") 대신 정리 후
   *  재생성한다: 고아 worktree prune + `-B`(존재 시 base 로 리셋). SE 격리(재실행·재구현)
   *  전용 — TUI 등 기본(false)은 기존 브랜치를 보호(존재 시 실패 유지). */
  resetExisting?: boolean;
  /** ⭐ 원격 base 동기화를 건너뛴다(기본 false = 동기화한다). 원격이 없는 로컬 임시 repo
   *  (결정론 테스트)나 의도적으로 로컬 tip 에서 갈라야 할 때만 켠다.
   *  ⛔ 자율 파이프라인에서 켜지 마라 — 이 플래그가 곧 "낡은 지점에서 갈려도 좋다" 는 뜻이다. */
  skipRemoteBaseSync?: boolean;
  /** ⭐⭐ 그 브랜치를 **이미 쥔 워크트리가 있어도** 그것이 이 저장소가 만든 것이고 커밋되지 않은
   *  변경이 없으면 «지우지 않고 그대로 재사용»한다.
   *
   *  왜: 외부 에이전트 백엔드로 PR 을 낸 뒤 그 PR 의 리뷰를 같은 브랜치에 이어 붙이려 하면
   *  종전엔 이 자리에서 막혀 **사람이 손으로 워크트리를 지우고 다시 쏴야 했다** — 수리 라운드가
   *  무인으로 안 돈다(실측 2026-08-11).
   *
   *  ⛔ 기본은 `false` = **종전 그대로 거부**한다. 안전장치를 «푸는» 스위치이므로 호출자가
   *     명시해야 한다. 판정은 `gateWorktreeReuse` 가 하고, 셋 중 하나라도 아니면 거부한다.
   *  ⚠️ 이 플래그가 켜지면 `resetExisting` 보다 **먼저 이긴다** — 재사용 가능한 트리를 지우지 않는다. */
  reuseOwnedWorktree?: boolean;
  /** ⭐ 지금 요청하는 런의 소유 표시. 호출자가 준 값만 쓴다 — 이 파일은 전역/환경을 뒤져 추측하지 않는다.
   *  기록된 owner 와 **정확히 같을 때**만 더티를 재사용 거부 사유로 쓰지 않는다(그 dirt 는 그 런 자신의 산출).
   *  ⛔ 생략·공백이면 종전 동작: 더티는 `worktree-dirty` 로 거부한다. */
  currentOwner?: string;
  /** Baked dependency root; defaults to the harness image tree. */
  dependencyFallbackRoot?: string;
  /** Pod child only: require dependencies before its tests. Other callers remain fail-soft. */
  requireDependencies?: boolean;
  /** POD-LEAN-PWA-PROFILE: skip apps/pwa dependency preparation for non-PWA goals (emit method=lean-skipped). */
  skipPwaDependencies?: boolean;
  /** Subset of GATE_DEPS_TREES to prepare (defaults to all GATE_DEPS_TREES). */
  dependencyTrees?: readonly (typeof GATE_DEPS_TREES[number])[];
  /** Maximum install time for each missing dependency tree; default 600 seconds. */
  dependencyInstallTimeoutMs?: number;
}

/** base 를 무엇으로 확정했는지 — **모름과 부재를 값으로 가른다.**
 *  - `head`              base 미지정(호출자 HEAD)
 *  - `sha`               base 가 이미 커밋 SHA
 *  - `remote-synced`     origin 에 있는 브랜치라 fetch 해서 **원격 tip** 에서 갈랐다
 *  - `local-only`        origin 에 없는 브랜치라 로컬 ref 에서 갈랐다
 *  - `remote-unreachable` origin 조회 자체가 실패했다(오프라인 등) — 로컬로 갈랐고 **그 사실을 안다**
 *  - `reused`            ⭐ base 를 **아예 확정하지 않았다** — 이미 있던 소유 워크트리를 그대로 썼다.
 *                        ⛔ 그때 `base` 필드는 «요청한 ref 이름»일 뿐 적용된 적이 없다. */
export type WorktreeBaseFreshness = 'head' | 'sha' | 'remote-synced' | 'local-only' | 'remote-unreachable' | 'reused';

export interface CreateWorktreeResult {
  path: string;       // the new worktree's absolute directory
  branch: string;     // branch name (as-given)
  base: string;       // base ref resolved (기존 의미 유지 — 생략 시 'HEAD')
  /** ⭐ 실제 시작 커밋 SHA. `base` 는 **ref 이름**이라 'HEAD' 가 무엇이었는지 못 말한다.
   *  ⛔ 빈 문자열을 싣지 않는다 — 못 얻으면 던진다(모름을 값으로 바꾸지 않는다). */
  resolvedBase: string;
  /** ⭐ base 를 **어떻게** 확정했나. `resolvedBase`(SHA 하나)만으로는
   *  *"원격 tip 에서 갈랐다"* 와 *"낡은 로컬 ref 에서 갈랐다"* 가 **같은 값으로 보인다.** */
  baseFreshness: WorktreeBaseFreshness;
  /** ⭐ 새로 만든 게 아니라 **이미 있던 소유 워크트리를 그대로 재사용**했다.
   *  ⛔ 재사용을 «요청하지 않은» 호출자에게는 이 필드가 실리지 않는다(종전 산출 그대로). */
  reused?: true;
}

/** ⭐⭐ base 를 원격과 맞춘다 — **조용한 낡음을 없앤다.**
 *
 * 왜: `git worktree add <path> <base>` 는 `<base>` 를 **로컬에서만** 푼다. 원격이 앞서 있으면
 * 자식은 낡은 지점에서 갈리고 **실패하지 않는다**. 실측(2026-07-29): `--base <PR 브랜치>` 를 줬는데
 * 자식이 그 브랜치의 4커밋 전에서 갈려 **이미 있는 파일을 새로 썼고**, 스택 머지가 base 를 삼켜
 * 리뷰가 남의 작업을 이 PR 것으로 읽었다(거짓 scope-creep 판정).
 *
 * 계약: origin 에 그 브랜치가 **있으면** 반드시 fetch 해서 원격 tip 을 쓴다. 있는 걸 아는데
 * 가져오지 못하면 **던진다**(fail-closed) — 낡은 채로 조용히 진행하지 않는다.
 * origin 에 **없으면** 로컬로 가되 그 사실을 값으로 남긴다.
 */
/** git 실행 seam — 기본은 실 `spawnSync`. 테스트가 실패 분기(ls-remote 실패·fetch 실패·경합)를
 *  **결정론적으로** 재도록 주입 가능하게 뺐다(사후 리뷰 should-fix: 그 분기들이 회귀 무방비였다).
 *  ⛔ 결과 타입을 따로 export 하지 않는다 — 외부 소비자가 없다(dead surface 금지·리뷰 should-fix). */
export type GitRunner = (args: string[]) => { status: number | null; signal?: NodeJS.Signals | null; stdout: string; stderr: string };

type BaseFetchMarker = { branch: string; sha: string; fetchedAt: number };

function baseFetchPaths(commonGitDir: string, branch: string): { marker: string; lock: string } {
  const key = createHash('sha256').update(branch).digest('hex');
  const root = join(commonGitDir, 'elanous-fetch-coalesce');
  // FETCH_HEAD is shared by all branches in a repository, so the lock is repository-wide.
  return { marker: join(root, `${key}.json`), lock: join(root, 'repository-fetch.lock') };
}

type BaseFetchMarkerRead = { state: 'missing' } | { state: 'valid'; marker: BaseFetchMarker } | { state: 'invalid'; reason: string };

function readBaseFetchMarker(path: string): BaseFetchMarkerRead {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<BaseFetchMarker>;
    if (typeof value.branch !== 'string' || typeof value.sha !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value.sha)
      || typeof value.fetchedAt !== 'number' || !Number.isFinite(value.fetchedAt)) return { state: 'invalid', reason: 'malformed' };
    return { state: 'valid', marker: value as BaseFetchMarker };
  } catch (error) {
    if (isAbsent(error)) return { state: 'missing' };
    return { state: 'invalid', reason: error instanceof Error ? error.name : 'unreadable' };
  }
}

function recentBaseFetch(markerPath: string, branch: string, sha: string, now: number): { recent: boolean; ageMs: number | null } {
  const read = readBaseFetchMarker(markerPath);
  if (read.state !== 'valid' || read.marker.branch !== branch || read.marker.sha !== sha) return { recent: false, ageMs: null };
  const ageMs = now - read.marker.fetchedAt;
  return { recent: ageMs >= 0 && ageMs <= BASE_FETCH_COALESCE_WINDOW_MS, ageMs };
}

/** Serialize fetch and FETCH_HEAD access across every branch of the common repository. */
export function acquireBaseFetchLock(path: string, waitMs: number = BASE_FETCH_LOCK_WAIT_MS,
  o: { perHolder?: boolean } = {}): (() => void) | null {
  let deadline = Date.now() + waitMs;
  let holder: string | null = null;
  try { mkdirSync(dirname(path), { recursive: true }); } catch { return null; }
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() <= deadline) {
    try {
      if (dependencyRecoveryGateExists(path)) {
        if (reapStaleDependencyRecoveryGate(`${path}.recovery`)) continue;
        Atomics.wait(sleeper, 0, 0, 25);
        continue;
      }
      const token = randomUUID();
      try {
        mkdirSync(path);
        writeFileSync(join(path, 'owner.json'), JSON.stringify({ pid: process.pid, token }), { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') return null;
        if (recoverDependencyStoreLock(path)) continue;
        // FLEET-REPAIR-NO-COMMIT: the lock changed hands = the queue moved — the wait restarts for the new holder.
        if (o.perHolder) {
          let now: string | null = null;
          try { now = readFileSync(join(path, 'owner.json'), 'utf8'); } catch { /* being written or released */ }
          if (now !== null && now !== holder) { holder = now; deadline = Date.now() + waitMs; }
        }
        Atomics.wait(sleeper, 0, 0, 25);
        continue;
      }
      while (dependencyRecoveryGateExists(path)) {
        if (reapStaleDependencyRecoveryGate(`${path}.recovery`)) continue;
        if (Date.now() > deadline) {
          releaseOwnedDependencyLock(path, token);
          return null;
        }
        Atomics.wait(sleeper, 0, 0, 25);
      }
      return () => releaseOwnedDependencyLock(path, token);
    } catch { return null; }
  }
  return null;
}

function writeBaseFetchMarker(path: string, marker: BaseFetchMarker): void {
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(marker), { flag: 'wx', mode: 0o600 });
    renameSync(temp, path);
  } finally { try { rmSync(temp, { force: true }); } catch { /* best effort */ } }
}

function gitHasCommit(git: (...args: string[]) => ReturnType<GitRunner>, sha: string): boolean {
  return git('cat-file', '-e', `${sha}^{commit}`).status === 0;
}

/** Force the fetched (or already-local) tip onto the remote-tracking ref.
 *  Local `refs/heads/*` stays untouched — a diverged clone keeps its own main.
 *  `--no-deref` is required: a symbolic `refs/remotes/origin/<branch>` that
 *  points at `refs/heads/<branch>` would otherwise rewrite the local branch.
 *  Failure is not success: the caller must not check out a tip that comparison
 *  code (`defaultBranchRef`) cannot see. */
function recordRemoteTrackingRef(
  git: (...args: string[]) => ReturnType<GitRunner>,
  remoteBranch: string,
  sha: string,
): void {
  const ref = `refs/remotes/origin/${remoteBranch}`;
  const updated = git('update-ref', '--no-deref', ref, sha);
  if (updated.status !== 0) {
    throw new Error(`git worktree base sync failed — could not record ${ref} at ${sha}: status=${updated.status}, signal=${updated.signal ?? 'none'}, stdout=${JSON.stringify((updated.stdout || '').trim().slice(0, 200))}, stderr=${JSON.stringify((updated.stderr || '').trim().slice(0, 200))}`);
  }
}

export function resolveDefaultBranchBase(repoRoot: string): string | null {
  const run = (...args: string[]) => spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
  const exists = (candidate: string): boolean => run('rev-parse', '--verify', '--quiet', `${candidate}^{commit}`).status === 0;
  const hasOrigin = run('remote', 'get-url', 'origin').status === 0;
  if (hasOrigin) {
    const remoteHead = run('symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD');
    const trackedHead = (remoteHead.stdout ?? '').trim().replace(/^refs\/remotes\//, '');
    if (trackedHead && exists(trackedHead)) return trackedHead;
  }

  // A clone can lack refs/remotes/origin/HEAD even though the remote publishes its
  // default branch. Read that metadata before heuristics, but retain a local fallback
  // when the remote is unavailable.
  if (hasOrigin) {
    const remoteSymref = run('ls-remote', '--symref', 'origin', 'HEAD');
    const remoteDefault = (remoteSymref.stdout ?? '').match(/^ref:\s+refs\/heads\/(.+)\s+HEAD$/m)?.[1];
    if (remoteDefault) return `origin/${remoteDefault}`;
  }

  for (const name of ['main', 'master', 'develop', 'trunk']) {
    if (hasOrigin && exists(`refs/remotes/origin/${name}`)) return `origin/${name}`;
    if (exists(`refs/heads/${name}`)) return hasOrigin ? name : `refs/heads/${name}`;
  }
  return null;
}

export function syncBaseWithRemote(
  repoRoot: string,
  base: string,
  skip: boolean,
  runner?: GitRunner,
): { checkout: string; freshness: WorktreeBaseFreshness } {
  const git = runner
    ? (...args: string[]) => runner(args)
    : (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
      return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    };

  const remoteBranch = base.startsWith('origin/') ? base.slice('origin/'.length) : base;
  const wanted = `refs/heads/${remoteBranch}`;
  // ⛔ **이름이 hex 라고 SHA 가 아니다**(리뷰 must-fix ④) — `abc1234` 라는 **브랜치**가 있을 수 있다.
  //    로컬 heads 뿐 아니라 **remote-tracking ref** 까지 본다(둘 다 로컬 조회·네트워크 0).
  //    그래도 남는 모호함(원격에만 있는 hex 이름 브랜치)은 아래에서 ls-remote 결과로 최종 판정한다.
  const looksHex = /^[0-9a-f]{7,40}$/i.test(base);
  const isKnownLocalRef = git('show-ref', '--verify', '--quiet', wanted).status === 0
    || git('show-ref', '--verify', '--quiet', `refs/remotes/origin/${remoteBranch}`).status === 0;
  const isFullOid = /^[0-9a-f]{40}$/i.test(base);
  /** ref 로 알려진 바 없고 커밋으로 풀리면 그때만 SHA 다.
   *  `requireUnambiguous` = 원격을 못 물어본 상황(skip) — 그때는 **완전한 40자 oid** 만 SHA 로 친다.
   *  ⛔ 축약 hex 는 원격에만 있는 동명 브랜치일 수 있고 skip 이면 그것을 **알 방법이 없다**.
   *  모르는 것을 `sha` 라고 단언하지 않는다(리뷰 must-fix · 이 레포의 "모름을 값으로 바꾸지 않는다"). */
  const asSha = (requireUnambiguous: boolean): { checkout: string; freshness: WorktreeBaseFreshness } | null =>
    (!isKnownLocalRef && looksHex && (!requireUnambiguous || isFullOid)
      && git('rev-parse', '--verify', `${base}^{commit}`).status === 0)
      ? { checkout: base, freshness: 'sha' }
      : null;

  // ⭐ SHA 판정은 skip 보다 **앞**이다(리뷰 must-fix ③) — 명시 SHA 는 skip 여부와 무관하게 `sha` 다.
  //    ⚠️ 규칙은 skip 전용이 아니다(리뷰 should-fix): **원격에 물어보지 못한 모든 경우**
  //    (skip · ls-remote 실패)에 축약 hex 는 단언하지 않는다 — skip 이면 `local-only`,
  //    ls-remote 실패면 `remote-unreachable`. 둘 다 "모른다" 를 각자의 이유로 말한다.
  if (skip) return asSha(true) ?? { checkout: base, freshness: 'local-only' };

  // ⛔ `ls-remote --heads origin <base>` 는 **tail 매칭**이라 `feat` 가 `x/feat` 에도 걸린다
  //    (리뷰 must-fix ①). 정확한 ref 를 묻고, 응답도 **정확히 그 ref 인 줄만** 받는다.
  const ls = git('ls-remote', '--heads', 'origin', wanted);
  if (ls.status !== 0) {
    const sha = asSha(true);   // 원격을 못 물어봤다 — 축약 hex 는 단언하지 않는다
    if (sha) return sha;
    debug.log('git-fs.worktree', 'base.remote-unreachable', { base, err: (ls.stderr || '').trim().slice(0, 160) }, { level: 'warn' });
    return { checkout: base, freshness: 'remote-unreachable' };
  }
  const remoteRows = (ls.stdout || '').split('\n').map((line) => line.trim().split(/\s+/)).filter((parts) => parts.length >= 2 && parts[1] === wanted);
  const hasRemote = remoteRows.length > 0;
  // ⭐ 원격에 그 이름의 브랜치가 **있으면** hex 이름이어도 브랜치다 — SHA 로 새지 않는다.
  // 원격이 "그런 브랜치 없다" 고 답했다 ⇒ 축약 hex 여도 모호하지 않다.
  if (!hasRemote) return asSha(false) ?? { checkout: base, freshness: 'local-only' };

  // The branch name is never a freshness signal: skip only when the exact advertised commit exists.
  const advertisedSha = remoteRows[0]?.[0] ?? '';
  let releaseFetchLock: (() => void) | null = null;
  let markerPath: string | null = null;
  const logFetchSkip = (reason: 'sha-present' | 'coalesced', ageMs: number | null) => {
    const runId = process.env.ELANOUS_RUN_ID;
    debug.log('git-fs.worktree', 'base.fetch-skipped', {
      base, branch: remoteBranch, sha: advertisedSha, reason, ageMs, ...(runId ? { runId } : {}),
    });
  };
  // A shallow checkout may have this tip but still lack the requested depth=50
  // history. Preserve the existing depth fetch there; optimize only known-full repos.
  const shallowProbe = git('rev-parse', '--is-shallow-repository');
  const shallowAnswer = shallowProbe.status === 0 ? (shallowProbe.stdout || '').trim() : '';
  const shallow: boolean | 'unknown' = shallowAnswer === 'true' ? true : shallowAnswer === 'false' ? false : 'unknown';
  if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(advertisedSha) && shallow === false) {
    try {
      const located = findGitDir(repoRoot);
      if (located) {
        const paths = baseFetchPaths(located.commonGitDir, remoteBranch);
        markerPath = paths.marker;
        const marker = readBaseFetchMarker(paths.marker);
        if (marker.state === 'invalid') {
          debug.log('git-fs.worktree', 'base.fetch-optimization-fallback', { base, reason: `marker-${marker.reason}` }, { level: 'warn' });
          markerPath = null;
        } else if (gitHasCommit(git, advertisedSha)) {
          const recent = recentBaseFetch(paths.marker, remoteBranch, advertisedSha, Date.now());
          logFetchSkip(recent.recent ? 'coalesced' : 'sha-present', recent.ageMs);
          recordRemoteTrackingRef(git, remoteBranch, advertisedSha);
          return { checkout: advertisedSha, freshness: 'remote-synced' };
        }
        // Serialize cache misses across linked worktrees/processes, then recheck after the lock.
        releaseFetchLock = acquireBaseFetchLock(paths.lock);
        if (releaseFetchLock) {
          const markerAfterLock = readBaseFetchMarker(paths.marker);
          if (markerAfterLock.state === 'invalid') {
            debug.log('git-fs.worktree', 'base.fetch-optimization-fallback', { base, reason: `marker-${markerAfterLock.reason}` }, { level: 'warn' });
            markerPath = null;
          } else if (markerPath && gitHasCommit(git, advertisedSha)) {
              const recent = recentBaseFetch(paths.marker, remoteBranch, advertisedSha, Date.now());
              logFetchSkip(recent.recent ? 'coalesced' : 'sha-present', recent.ageMs);
              recordRemoteTrackingRef(git, remoteBranch, advertisedSha);
              releaseFetchLock();
              releaseFetchLock = null;
              return { checkout: advertisedSha, freshness: 'remote-synced' };
          }
        } else {
          debug.log('git-fs.worktree', 'base.fetch-optimization-fallback', { base, reason: 'lock-timeout' }, { level: 'warn' });
        }
      } else {
        debug.log('git-fs.worktree', 'base.fetch-optimization-fallback', { base, reason: 'git-dir-unavailable' }, { level: 'warn' });
      }
    } catch (error) {
      // Cache/lock/marker failures retain the original fetch path.
      debug.log('git-fs.worktree', 'base.fetch-optimization-fallback', {
        base, reason: error instanceof Error ? error.name : 'unknown',
      }, { level: 'warn' });
      try { releaseFetchLock?.(); } catch { /* best effort */ }
      releaseFetchLock = null;
      markerPath = null;
    }
  }

  // Shallow fetches mutate the shared shallow file and FETCH_HEAD. Unlike the
  // full-repository cache, this gate must never fall back to an unlocked fetch.
  if (shallow === true && !(runner && !existsSync(repoRoot))) {
    const common = git('rev-parse', '--git-common-dir');
    const commonDir = common.status === 0 && common.stdout.trim()
      ? resolve(repoRoot, common.stdout.trim()) : findGitDir(repoRoot)?.commonGitDir;
    if (!commonDir) throw new Error('git worktree base sync failed — repository git directory unavailable; retry base sync');
    releaseFetchLock = acquireBaseFetchLock(baseFetchPaths(realpathSync(commonDir), remoteBranch).lock, SHALLOW_BASE_FETCH_LOCK_WAIT_MS, { perHolder: true });
    if (!releaseFetchLock) throw new Error(`git worktree base sync failed — repository fetch lock held by one holder past ${SHALLOW_BASE_FETCH_LOCK_WAIT_MS / 1000}s; retry base sync`);
  }

  // ⭐ 얕은 저장소면 깊이를 묶는다 — 아니면 그 브랜치의 전 이력을 받느라 GIT_TIMEOUT_MS 를 넘긴다
  //    (Pod 클론은 `--depth 50` · 비-main base 런이 전부 여기서 SIGTERM 으로 죽었다). 받은 tip 에서 갈리므로
  //    이후 merge-base(HEAD ↔ 그 tip)는 tip 자체라 깊이 50 으로 족하다. 얕지 않으면 종전 인자 그대로다.
  //    probe 를 못 읽으면 종전 경로로 간다(값은 'unknown' 으로 관측에 남긴다).
  const depth = shallow === true ? SHALLOW_BASE_FETCH_DEPTH : null;
  const fetchArgs = depth === null ? ['fetch', 'origin', wanted] : ['fetch', `--depth=${depth}`, 'origin', wanted];
  try {
    const fetchStartedAt = Date.now();
    // Only the no-runner fallback joins the shared retry seam; injected runners remain
    // an exact test/caller seam with their prior command count.
    const fetched = runner
      ? (shallow === true ? runGitWithRetry(fetchArgs, runner) : git(...fetchArgs))
      : runGitCommand(repoRoot, fetchArgs, { encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
    const fetchMs = Date.now() - fetchStartedAt;
    debug.log('git-fs.worktree', 'base.fetch', { base, shallow, depth, ms: fetchMs, ok: fetched.status === 0, signal: fetched.signal ?? null }, fetched.status === 0 ? undefined : { level: 'warn' });
    if (fetched.status !== 0) {
      // origin 에 있는 것을 확인했는데 못 가져왔다 ⇒ 낡은 로컬로 진행하면 조용히 틀린다.
      // spawnSync 의 timeout 은 SIGTERM 으로 끝난다 — 「실패」와 「시간 초과」를 문면에서 가른다.
      const timedOut = fetched.status === null && fetched.signal === 'SIGTERM';
      const what = timedOut
        ? `fetch timed out after ${GIT_TIMEOUT_MS / 1000}s (shallow=${shallow}${depth === null ? '' : `, depth=${depth}`})`
        : 'fetch failed';
      throw new Error(`git worktree base sync failed — origin/${remoteBranch} exists but ${what}: status=${fetched.status}, signal=${fetched.signal ?? 'none'}, stdout=${JSON.stringify((fetched.stdout || '').trim().slice(0, 200))}, stderr=${JSON.stringify((fetched.stderr || '').trim().slice(0, 200))}`);
    }
    // ⭐ **가져온 것**에서 갈린다 — FETCH_HEAD 가 방금 받은 tip 이다.
    const fetchedTip = git('rev-parse', '--verify', 'FETCH_HEAD^{commit}');
    if (fetchedTip.status !== 0 || !(fetchedTip.stdout || '').trim()) {
      throw new Error(`git worktree base sync failed — fetched origin/${base} but FETCH_HEAD is unreadable`);
    }
    const remoteSha = fetchedTip.stdout.trim();
    // FETCH_HEAD alone is invisible to defaultBranchRef (origin/HEAD → origin/<branch> → local).
    // A bare clone has no refs/remotes/origin/*, so comparison would fall through to a stale local branch.
    recordRemoteTrackingRef(git, remoteBranch, remoteSha);
    if (markerPath && releaseFetchLock && remoteSha === advertisedSha) {
      try { writeBaseFetchMarker(markerPath, { branch: remoteBranch, sha: remoteSha, fetchedAt: Date.now() }); }
      catch { debug.log('git-fs.worktree', 'base.fetch-marker-write-failed', { base, sha: remoteSha }, { level: 'warn' }); }
    }
    const localRef = git('rev-parse', '--verify', `${base}^{commit}`);
    const localSha = localRef.status === 0 ? (localRef.stdout || '').trim() : '';
    if (localSha && localSha !== remoteSha) {
      debug.log('git-fs.worktree', 'base.stale-local', { base, localSha: localSha.slice(0, 9), remoteSha: remoteSha.slice(0, 9) }, { level: 'warn' });
    }
    return { checkout: remoteSha, freshness: 'remote-synced' };
  } finally {
    try { releaseFetchLock?.(); } catch { /* best effort */ }
  }
}

/** Return the worktree that currently holds a branch named in git's add failure.
 *
 *  ⚠️ **줄 끝을 경계로 잡는다**(무인 리뷰 should-fix). git 의 문면은
 *  `fatal: '<브랜치>' is already used by worktree at '<경로>'` 이고 **경로가 줄 끝**이다.
 *  `[^']+` 로 잡으면 **경로에 작은따옴표가 있을 때 잘려** 엉뚱한 경로를 메시지·관측에 남긴다. */
function blockingWorktreePath(err: string): string | null {
  return err.match(/already used by worktree at '(.+)'\s*$/m)?.[1] ?? null;
}

/** Whether git rejected worktree creation because this repository has no initial commit. */
export function isUnbornHeadError(err: string): boolean {
  return /^fatal: invalid reference: HEAD\s*$/m.test(err);
}

/** ⭐⭐ 워크트리 «소유 표시» — **이 저장소의 기존 관례를 그대로 쓴다**(새 표시를 만들지 않는다).
 *
 *  쓰는 자리   `src/harness/harness-worktree-add.ts` 의 `recordHarnessWorktreeProvenance`
 *              (`extensions.worktreeConfig=true` 를 켜고 세 키를 **worktree 스코프**로 쓴다)
 *  읽는 자리   `src/harness/harness-worktrees.ts` 의 `readWorktreeProvenance`
 *  값의 유효성 `src/harness/harness-clean.ts` 의 `assessHarnessOwnership`(module-private)
 *
 *  ⛔ **왜 그 셋을 import 하지 않는가 — 순환 의존이다.** 세 모듈이 «전부» 이 파일을 import 한다
 *     (`harness-worktree-add.ts:2` · `harness-worktrees.ts:5` · `harness-clean.ts`). 여기서 그쪽을
 *     부르면 사이클이 생긴다. ⇒ **키와 판정 문면을 공유**하되 읽기는 여기서 한다.
 *     ⚠️ 그러므로 저쪽 grammar 가 바뀌면 **여기도 같이 바뀌어야 한다** — 이 주석이 그 계약이다. */
const WORKTREE_PROVENANCE_CONFIG_KEYS = ['elanous.harness.owner', 'elanous.harness.command', 'elanous.harness.createdAt'] as const;

/** The short values written by `prepareDevWorktree`; long values remain readable for existing worktrees. */
export type HarnessWorktreeCommand = 'dev' | 'drive';
const ELANOUS_HARNESS_WORKTREE_COMMANDS = [
  'dev',
  'drive',
  'harness worktree add',
  'elanous dev',
  'elanous enter_worktree',
  'elanous agent-mission',
] as const;

/** Canonical command ownership rule for harness worktree provenance. */
export function isElanousHarnessWorktreeCommand(command: string): boolean {
  return (ELANOUS_HARNESS_WORKTREE_COMMANDS as readonly string[]).includes(command);
}

/** `assessHarnessOwnership`(harness-clean.ts) 의 판정을 그대로 옮긴 것. 세 칸이 «모두» 이 저장소가
 *  쓰는 문면일 때만 「이 저장소의 것」이다 — 한 칸이라도 낯설면 남의 표시로 본다(fail-closed). */
function isElanousWorktreeProvenance(owner: string, command: string, createdAt: string): boolean {
  const ownerOk = owner === 'harness:unattributed' || /^(?:dev|agent):[^\s:]+$(?![\s\S])/.test(owner);
  const commandOk = isElanousHarnessWorktreeCommand(command);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(createdAt)) return false;
  const timestamp = Date.parse(createdAt);
  const createdAtOk = Number.isFinite(timestamp) && new Date(timestamp).toISOString() === createdAt;
  return ownerOk && commandOk && createdAtOk;
}

/** 재사용을 «거부»한 이유. ⛔ **부재·미지·거절을 같은 값으로 두지 않는다** — 조건마다 다른 값이다.
 *  - `reuse-not-requested`  호출자가 재사용을 요청하지 않았다(아무것도 조회하지 않는다)
 *  - `worktree-unavailable` 그 경로를 git 저장소로 못 읽었다(사라졌거나 깨졌다)
 *  - `repo-mismatch`        그 경로가 «이 저장소의» 체크아웃이 아니다
 *  - `branch-mismatch`      그 트리의 HEAD 가 재사용하려는 브랜치가 «아니다»(detach 포함)
 *  - `owner-not-recorded`   소유 표시가 «없다»(확장이 꺼졌거나 키가 비었다)
 *  - `owner-unreadable`     소유 표시를 «못 읽었다»(권한 등) — 없음과 다른 값이다
 *  - `owner-foreign`        표시가 있으나 이 저장소의 문면이 아니다
 *  - `dirty-unknown`        커밋 안 된 변경 유무를 «못 쟀다**
 *  - `worktree-dirty`       커밋되지 않은 변경이 있다 */
export type WorktreeReuseRefusal =
  | 'reuse-not-requested'
  | 'worktree-unavailable'
  | 'repo-mismatch'
  | 'branch-mismatch'
  | 'owner-not-recorded'
  | 'owner-unreadable'
  | 'owner-foreign'
  | 'dirty-unknown'
  | 'worktree-dirty';

export type WorktreeReuseGate =
  | { reuse: true; owner: string }
  | { reuse: false; reason: WorktreeReuseRefusal };

/** 재사용 «대상이 무엇이어야 하는가» — 게이트가 **자기 눈으로** 다시 확인할 정체성.
 *
 *  ⛔⭐⭐ 왜 필요한가(무인 리뷰 must-fix · `#8257`): 후보 경로는 `git worktree list` 라는
 *  **별개의 git 호출**이 준 스냅숏이다. 그 등록이 낡았을 수 있다 — 디렉터리가 지워졌다가
 *  «다른» 체크아웃으로 대체되면(그리고 그것이 마침 소유 표시를 갖고 깨끗하면) 게이트는 종전
 *  판정으로 통과시키고, 호출자는 ***요청한 브랜치가 아닌 트리를 받아 거기에 커밋한다.***
 *  ⇒ 소유·청결만 묻지 말고 **「이 저장소의 · 그 브랜치의」 트리인지**를 그 트리 안에서 다시 묻는다. */
export interface WorktreeReuseExpectation {
  /** 재사용하려는 브랜치 — 그 트리의 HEAD 가 **정확히** 이것이어야 한다. */
  branch: string;
  /** 이 저장소의 common git dir. `null` 이면 **판정 불가**라 거부한다(모름을 통과로 바꾸지 않는다). */
  commonGitDir: string | null;
}

/** 심링크 표기 차이(`/var` ↔ `/private/var`)로 같은 경로가 달라 보이는 것을 막는다.
 *  없는 경로는 `resolve` 값을 유지한다 — `worktreeRepoScope` 와 같은 규율. */
function canonicalPath(path: string): string {
  const resolved = resolve(path);
  try { return realpathSync(resolved); } catch { return resolved; }
}

/**
 * 그 브랜치를 이미 쥔 워크트리를 **그대로 재사용해도 되는가**를 판정한다(읽기 전용·상태 무접촉).
 *
 * ⛔⭐ 이것은 안전장치를 «푸는» 관문이므로 **넷을 모두 통과할 때만** 연다:
 *   ⑴ 호출자가 재사용을 «명시로» 요청했다  ⑵ 그 트리가 «이 저장소의 · 그 브랜치의» 것이다
 *   ⑶ 소유 표시가 «이 저장소의 것»이다      ⑷ 그 워크트리에 «커밋되지 않은 변경이 없다»
 *      — 단, 호출자가 준 `currentOwner` 가 기록된 owner 와 **정확히 같으면** ⑷ 를 건너뛴다.
 *        그 dirt 는 그 런 자신의 산출이다. 값을 못 받으면 종전대로 거부한다.
 * 하나라도 모르면 «거부**다 — 모름을 허용으로 바꾸지 않는다.
 *
 * `runner` 는 테스트용 seam(기본은 그 워크트리를 cwd 로 하는 실 git).
 */
export function gateWorktreeReuse(
  worktreePath: string,
  requested: boolean,
  expected: WorktreeReuseExpectation,
  runner?: GitRunner,
  currentOwner?: string,
): WorktreeReuseGate {
  // ⛔ 호출자의 의사가 «맨 앞**이다 — 요청이 없으면 git 을 한 번도 부르지 않는다.
  //    종전 호출자에게 조회 비용도 동작 변화도 생기지 않아야 한다(불변식).
  if (!requested) return { reuse: false, reason: 'reuse-not-requested' };
  const git: GitRunner = runner ?? ((args) => {
    const r = spawnSync('git', args, { cwd: worktreePath, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  });
  // 경로 존재 확인도 «같은 seam»으로 한다 — 주입된 러너와 실 파일시스템이 갈리지 않게.
  if (git(['rev-parse', '--show-toplevel']).status !== 0) return { reuse: false, reason: 'worktree-unavailable' };

  // ⭐ 정체성 — 후보 경로를 **믿지 않고** 그 트리 안에서 다시 묻는다(위 `WorktreeReuseExpectation` 참조).
  if (!expected.commonGitDir) return { reuse: false, reason: 'repo-mismatch' };
  const commonDir = git(['rev-parse', '--git-common-dir']);
  if (commonDir.status !== 0) return { reuse: false, reason: 'worktree-unavailable' };
  // `--git-common-dir` 은 «상대 경로**로 나올 수 있다(그 트리 기준). 절대화한 뒤 비교한다.
  const heldCommonDir = canonicalPath(resolve(worktreePath, commonDir.stdout.trim()));
  if (heldCommonDir !== canonicalPath(expected.commonGitDir)) return { reuse: false, reason: 'repo-mismatch' };
  const head = git(['symbolic-ref', '--quiet', 'HEAD']);
  // ⛔ detached(status 1) 도 «그 브랜치가 아니다** — 부재를 통과로 바꾸지 않는다.
  if (head.status !== 0 || head.stdout.trim() !== `refs/heads/${expected.branch}`) {
    return { reuse: false, reason: 'branch-mismatch' };
  }

  // 소유 — `readWorktreeProvenance` 와 같은 순서: 확장 상태를 «먼저** 묻는다(문구에 의존하지 않는다).
  const extension = git(['config', '--get', 'extensions.worktreeConfig']);
  if (extension.status !== 0 && extension.status !== 1) return { reuse: false, reason: 'owner-unreadable' };
  if (extension.stdout.trim() !== 'true') return { reuse: false, reason: 'owner-not-recorded' };
  const values: string[] = [];
  for (const key of WORKTREE_PROVENANCE_CONFIG_KEYS) {
    const read = git(['config', '--worktree', '--get', key]);
    if (read.status === 1) return { reuse: false, reason: 'owner-not-recorded' };
    if (read.status !== 0) return { reuse: false, reason: 'owner-unreadable' };
    const value = read.stdout.trim();
    if (!value) return { reuse: false, reason: 'owner-not-recorded' };
    values.push(value);
  }
  const [owner, command, createdAt] = values as [string, string, string];
  if (!isElanousWorktreeProvenance(owner, command, createdAt)) return { reuse: false, reason: 'owner-foreign' };

  // 더티 — 하니스와 «같은 자»를 쓴다(`harness-worktrees.ts` 의 `git status --porcelain`).
  //   ⛔ 실패를 clean 으로 접지 않는다: 못 쟀으면 못 쟀다고 말하고 거부한다.
  //   ⭐ 기록된 owner 가 호출자가 준 현재 런과 같으면 그 dirt 는 자기 산출이다 — 거부 사유로 쓰지 않는다.
  //      값을 못 받거나 다르면 종전대로 `worktree-dirty`. 이 파일은 전역/환경을 뒤져 추측하지 않는다.
  const status = git(['status', '--porcelain']);
  if (status.status !== 0) return { reuse: false, reason: 'dirty-unknown' };
  const sameOwner = typeof currentOwner === 'string' && currentOwner.trim() !== '' && currentOwner === owner;
  if (status.stdout.trim() !== '' && !sameOwner) return { reuse: false, reason: 'worktree-dirty' };
  return { reuse: true, owner };
}

function worktreeHoldingBranch(repoRoot: string, branch: string, host?: GitProcessHost): string | null {
  const listed = runGitCommand(repoRoot, ['worktree', 'list', '--porcelain'],
    { encoding: 'utf8', timeout: GIT_TIMEOUT_MS }, undefined, host);
  if (listed.errorCode === 'ENOENT') throw new Error('needs-git');
  if (listed.status !== 0) return null;
  let path: string | null = null;
  for (const line of (listed.stdout ?? '').split(/\r?\n/)) {
    if (line.startsWith('worktree ')) path = line.slice('worktree '.length);
    if (path && line === `branch refs/heads/${branch}`) return path;
  }
  return null;
}

// Only descendants of a fleet capsule inherit its pre-push guard (including the proposal owner's deny rule).
function inheritCapsuleHooks(path: string): void {
  const parent = findGitDir(process.cwd());
  if (!parent) return;
  const hooks = join(parent.gitDir, 'capsule-hooks');
  if (!existsSync(join(hooks, 'check.ts')) || findGitDir(path)?.commonGitDir !== parent.commonGitDir) return;
  const result = runGitCommand(path, ['config', '--worktree', 'core.hooksPath', hooks], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || 'Cannot inherit capsule push guard');
}

export function createWorktree(opts: CreateWorktreeOpts, deps: WorktreeAddDeps = {}): CreateWorktreeResult {
  const { repoRoot, branch, worktreeRoot } = opts;
  validateBranchName(branch);
  const branchHolder = worktreeHoldingBranch(repoRoot, branch, deps.git);
  if (branchHolder) {
    // ⛔ 후보 경로는 `git worktree list` 스냅숏이다 — 게이트가 **그 트리 안에서** 정체성을 다시 잰다.
    const gate = gateWorktreeReuse(branchHolder, opts.reuseOwnedWorktree === true, {
      branch,
      commonGitDir: findGitDir(repoRoot)?.commonGitDir ?? null,
    }, undefined, opts.currentOwner);
    if (gate.reuse) {
      // ⭐ 재사용 — 트리를 **건드리지 않는다**(지우지도, 리셋하지도, base 를 다시 확정하지도 않는다).
      //   공통 의존성 링크만 idempotent 하게 다시 확인한다(없으면 걸고, 있으면 건너뛴다).
      debug.log('git-fs.worktree', 'add.branch-held-reused', { branch, worktreePath: branchHolder, owner: gate.owner }, { level: 'warn' });
      const reusedLinks = linkWorktreeDependencies(repoRoot, branchHolder, [], { sharedStoreRoot: deps.sharedDependencyStoreRoot });
      debug.log('git-fs.worktree', 'dependencies.linked', { branch, worktreePath: branchHolder, dependencyLinks: reusedLinks });
      if (opts.requireDependencies) prepareWorktreeDependencies(repoRoot, branchHolder, opts, deps);
      const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: branchHolder, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
      const headSha = (head.stdout ?? '').trim();
      if (head.status !== 0 || headSha.length === 0) {
        const message = (head.stderr || head.stdout || '').trim() || `git exited ${head.status}`;
        throw new Error(`git worktree base resolution failed — ${message}`);
      }
      inheritCapsuleHooks(branchHolder);
      return { path: resolve(branchHolder), branch, base: opts.base ?? 'HEAD', resolvedBase: headSha, baseFreshness: 'reused', reused: true };
    }
    // ⛔ 거부 — **요청하지 않은 호출자에게는 종전 문면 그대로**다(불변식). 요청했는데 조건을 못 맞춘
    //   경우에만 이유를 문면에 덧붙인다. 관측에는 **두 경우 모두** 이유를 남긴다(수용 기준).
    debug.log('git-fs.worktree', 'add.branch-held', { attempt: 1, branch, blockingPath: branchHolder, reuseRefusal: gate.reason }, { level: 'warn' });
    const refusalSuffix = gate.reason === 'reuse-not-requested' ? '' : ` — reuse refused: ${gate.reason}`;
    throw new Error(`git worktree add failed — branch ${branch} is already used by worktree at ${branchHolder}${refusalSuffix}`);
  }
  const parent = worktreeParentDir(repoRoot, worktreeRoot);
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true });
  const wtPath = join(parent, worktreeDirName(branch));
  if (existsSync(wtPath)) {
    if (!opts.resetExisting) throw new Error(`createWorktree: path already exists — ${wtPath}`);
    // ★ 고아 worktree 경로 정리(대표 2026-07-12) — 이전 세대가 dispose 없이 죽었거나
    //   수동 정리로 경로만 남은 경우. git 등록 해제(remove --force) + 실디렉토리 제거 + prune.
    spawnSync('git', ['worktree', 'remove', '--force', wtPath], { cwd: repoRoot, timeout: GIT_TIMEOUT_MS });
    try { rmSync(wtPath, { recursive: true, force: true }); } catch { /* fail-soft */ }
    spawnSync('git', ['worktree', 'prune'], { cwd: repoRoot, timeout: GIT_TIMEOUT_MS });
  }
  const requestedBase = opts.base ?? 'HEAD';
  const isDefaultBranchBase = requestedBase === DEFAULT_BRANCH_WORKTREE_BASE;
  const defaultBranchBase = isDefaultBranchBase ? resolveDefaultBranchBase(repoRoot) : null;
  const noOriginDefault = isDefaultBranchBase && spawnSync('git', ['remote', 'get-url', 'origin'], {
    cwd: repoRoot, encoding: 'utf8', timeout: GIT_TIMEOUT_MS,
  }).status !== 0;
  // When Git cannot identify a default branch, preserve the old HEAD behavior rather
  // than rejecting the launch. Explicit bases never enter this fallback.
  const base = defaultBranchBase ?? (isDefaultBranchBase ? 'HEAD' : requestedBase);
  // ⭐ 낡은 로컬 base 차단(2026-07-29) — 원격에 그 브랜치가 있으면 **원격 tip 에서** 갈린다.
  //    `base`(결과 필드)는 요청한 **ref 이름** 그대로 두고, git 에는 확정된 커밋을 넘긴다.
  const { checkout: baseCheckout, freshness: baseFreshness } = defaultBranchBase || opts.base
    ? syncBaseWithRemote(repoRoot, base, opts.skipRemoteBaseSync === true || noOriginDefault)
    : { checkout: base, freshness: 'head' as WorktreeBaseFreshness };
  if (isDefaultBranchBase) {
    if (noOriginDefault) debug.log('git-fs.worktree', 'base.no-origin-local', { branch, base });
    debug.log('git-fs.worktree', 'base.default-branch', {
      branch,
      base,
      callerBase: 'HEAD',
      defaultBranchResolved: defaultBranchBase !== null,
    });
  }
  debug.log('git-fs.worktree', 'base.resolved', { branch, base, freshness: baseFreshness, checkout: baseCheckout.slice(0, 40) });
  // ★ resetExisting → -B(존재 시 base 로 리셋·재실행 고아 브랜치 흡수), 기본 -b(존재 시 실패).
  const branchFlag = opts.resetExisting ? '-B' : '-b';
  // ★ 병렬 안전 재시도(2026-07-21) — 동시 worktree add 가 git 락에서 경쟁하면 즉시 실패 → 락/일시적
  //   에러면 백오프 재시도(패자가 승자의 락 해제를 기다렸다 성공). non-transient 는 재시도 없이 throw.
  const MAX_ATTEMPTS = 6;
  const addTimeout = worktreeAddTimeoutForRepo(repoRoot, deps.countTrackedFiles ?? countTrackedFiles, baseCheckout);
  const addTimeoutMs = addTimeout.ms;
  debug.log('git-fs.worktree', 'add.start', { branch, timeoutMs: addTimeoutMs, trackedFileCount: addTimeout.trackedFileCount, timeoutSource: addTimeout.source });
  const addSpawn = deps.spawn ?? spawnSync;
  const invocation = gitCommand(['worktree', 'add', branchFlag, branch, wtPath, baseCheckout], deps.git);
  if (!invocation) throw new Error('needs-git');
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const res = addSpawn(
      invocation.command, invocation.args,
      { cwd: repoRoot, encoding: 'utf8', timeout: addTimeoutMs, maxBuffer: 4 * 1024 * 1024 },
    );
    if (res.status === 0) break;
    const err = (res.stderr || res.stdout || '').toString();
    const { lastProgress, details } = worktreeAddFailureLines(err);
    const timedOut = (res.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    if (timedOut) {
      debug.log('git-fs.worktree', 'add.failed', { reason: 'timeout', ms: addTimeoutMs, signal: res.signal ?? null, lastProgress }, { level: 'warn' });
      throw new Error(`git worktree add timed out after ${addTimeoutMs / 1000}s (${res.signal ?? 'none'}) — ${[...details, ...(lastProgress ? [`checkout was at «${lastProgress}»`] : [])].join(' | ') || `git exited ${res.status}`}`);
    }
    if (res.signal) {
      debug.log('git-fs.worktree', 'add.failed', { reason: 'error', ms: addTimeoutMs, signal: res.signal, lastProgress }, { level: 'warn' });
      throw new Error(`git worktree add failed (${res.signal}) — ${details.join(' | ') || lastProgress || `git exited ${res.status}`}`);
    }
    const blockingPath = blockingWorktreePath(err);
    if (blockingPath) {
      debug.log('git-fs.worktree', 'add.failed', { reason: 'error', ms: addTimeoutMs, signal: res.signal ?? null, lastProgress }, { level: 'warn' });
      debug.log('git-fs.worktree', 'add.branch-held', { attempt, branch, blockingPath }, { level: 'warn' });
      throw new Error(`git worktree add failed — branch ${branch} is already used by worktree at ${blockingPath}`);
    }
    if (isUnbornHeadError(err)) {
      debug.log('git-fs.worktree', 'add.failed', { reason: 'error', ms: addTimeoutMs, signal: res.signal ?? null, lastProgress }, { level: 'warn' });
      throw new Error('git worktree add failed — this repository has no commits yet; create the first commit with: git commit --allow-empty -m "Initial commit"');
    }
    if (!isTransientGitError(err) || attempt === MAX_ATTEMPTS) {
      debug.log('git-fs.worktree', 'add.failed', { reason: 'error', ms: addTimeoutMs, signal: res.signal ?? null, lastProgress }, { level: 'warn' });
      throw new Error(`git worktree add failed — ${details.join(' | ') || lastProgress || `git exited ${res.status}`}`);
    }
    debug.log('git-fs.worktree', 'add.retry', { attempt, branch, err: err.trim().slice(0, 120) });
    sleepSyncMs(80 * attempt);   // 선형 백오프(80·160·240…ms)
  }
  // ★ 공통 의존성 링크 — git worktree 는 untracked dependency directories를 공유하지 않는다.
  //   중앙 계획의 모든 위치를 symlink 해 worktree 가 즉시 실행 가능하게 한다(복사 아님·저비용·
  //   idempotent). fail-soft — 링크 실패해도 worktree 자체는 유효(caller 가 필요시 install).
  const dependencyLinks = linkWorktreeDependencies(repoRoot, wtPath, [], { sharedStoreRoot: deps.sharedDependencyStoreRoot });
  debug.log('git-fs.worktree', 'dependencies.linked', { branch, worktreePath: wtPath, dependencyLinks });
  if (opts.requireDependencies) {
    try { prepareWorktreeDependencies(repoRoot, wtPath, opts, deps); }
    catch (error) {
      try { removeWorktree(repoRoot, wtPath, true); }
      catch (cleanupError) {
        debug.log('git-fs.worktree', 'dependencies.cleanup-failed', { worktreePath: wtPath, error: String(cleanupError) }, { level: 'warn' });
      }
      throw error;
    }
  }
  const resolvedBase = runGitCommand(wtPath, ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
  }, undefined, deps.git);
  const resolvedSha = (resolvedBase.stdout ?? '').trim();
  // ⛔ status 만 보면 빈 출력이 강한 `resolvedBase: string` 계약으로 새어나간다(리뷰 should-fix).
  //    빈 SHA 는 "모름" 이고, 이 필드의 존재 이유가 바로 그것을 값으로 안 바꾸는 것이다.
  if (resolvedBase.status !== 0 || resolvedSha.length === 0) {
    const message = (resolvedBase.stderr || resolvedBase.stdout || '').trim() || `git exited ${resolvedBase.status}`;
    throw new Error(`git worktree base resolution failed — ${message}`);
  }
  inheritCapsuleHooks(wtPath);
  return { path: resolve(wtPath), branch, base, resolvedBase: resolvedSha, baseFreshness };
}

/** Remove a worktree. When `force` is false, git refuses if the
 *  working copy is dirty — the caller surfaces that error. */
export function removeWorktree(repoRoot: string, wtPath: string, force = false): void {
  const gate = gateGitResidue(wtPath);
  if (!gate.allowed) {
    debug.log('harness.git-residue', 'worktree-remove-blocked', { repoRoot, worktreePath: wtPath, ...gate }, { level: 'warn' });
    // ⛔ **전용 타입으로 던진다**(무인 리뷰 must-fix 둘을 함께 닫는다):
    //   ⑴ 호출자가 *"잔여 때문에 막힌 것"* 과 *"그 밖의 정리 실패"* 를 가를 수 있어야 한다 —
    //      안 그러면 모든 정리 오류가 fail-open 에서 fail-closed 로 바뀌어 공유 동작이 넓게 변한다.
    //   ⑵ 멈춘 **이유와 관측**이 오류에 실려야 산출물까지 살아 남는다(수용 기준).
    throw new GitResidueBlockedError(gate.reason, gate.observation, wtPath);
  }
  const args = ['worktree', 'remove', ...(force ? ['--force'] : []), wtPath];
  const res = spawnSync('git', args, {
    cwd: repoRoot, encoding: 'utf8', timeout: GIT_TIMEOUT_MS,
  });
  if (res.status !== 0) {
    const msg = (res.stderr || res.stdout || '').trim() || `git exited ${res.status}`;
    throw new Error(`git worktree remove failed — ${msg}`);
  }
}

export interface WorktreeEntry {
  path: string;
  branch: string | null;  // null when detached
  sha: string;
  isLocked: boolean;
  isDetached: boolean;
  isMain: boolean;        // true for the primary (non-secondary) worktree
}

/** Parse `git worktree list --porcelain` into entries. Each record
 *  is separated by blank lines; keys are whitespace-delimited. */
export function listWorktrees(repoRoot: string): WorktreeEntry[] {
  const res = spawnSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: repoRoot, encoding: 'utf8', timeout: GIT_TIMEOUT_MS,
  });
  if (res.status !== 0) return [];
  const out: WorktreeEntry[] = [];
  let cur: Partial<WorktreeEntry> = {};
  let isFirst = true;
  for (const raw of res.stdout.split('\n')) {
    const line = raw.trimEnd();
    if (!line) {
      if (cur.path) {
        out.push({
          path: cur.path!,
          branch: cur.branch ?? null,
          sha: cur.sha ?? '',
          isLocked: !!cur.isLocked,
          isDetached: !!cur.isDetached,
          isMain: isFirst,
        });
        isFirst = false;
        cur = {};
      }
      continue;
    }
    const [key, ...rest] = line.split(' ');
    const value = rest.join(' ');
    switch (key) {
      case 'worktree': cur.path = value; break;
      case 'HEAD':     cur.sha = value; break;
      case 'branch':   cur.branch = value.replace(/^refs\/heads\//, ''); break;
      case 'detached': cur.isDetached = true; break;
      case 'locked':   cur.isLocked = true; break;
    }
  }
  if (cur.path) {
    out.push({
      path: cur.path!,
      branch: cur.branch ?? null,
      sha: cur.sha ?? '',
      isLocked: !!cur.isLocked,
      isDetached: !!cur.isDetached,
      isMain: isFirst,
    });
  }
  return out;
}

/** Branch names are relatively permissive (see `git check-ref-format`);
 *  we apply a conservative subset that keeps the filesystem-slug
 *  deterministic and rejects the obvious injection vectors. */
export function validateBranchName(name: string): void {
  if (!name) throw new Error('branch name is required');
  if (name.length > 128) throw new Error('branch name too long (>128 chars)');
  if (/\s/.test(name)) throw new Error('branch name must not contain whitespace');
  if (name.startsWith('-')) throw new Error('branch name must not start with "-"');
  if (name.includes('..') || name.includes('//')) {
    throw new Error('branch name must not contain ".." or "//"');
  }
  if (!/^[A-Za-z0-9._\-\/]+$/.test(name)) {
    throw new Error('branch name must be alphanumeric plus . _ - /');
  }
}

// ── Session persistence ────────────────────────────────────────────
//
// A elanous session that entered a worktree stores the "previous SWD"
// + the worktree path under ~/.elanous/worktrees/<sessionId>.json so
// ExitWorktree can restore the original cwd even across restarts.

export interface WorktreeSession {
  sessionId: string;
  worktreePath: string;
  branch: string;
  previousCwd: string;      // where SWD pointed before Enter
  previousRepoRoot: string; // main repo root (for list/remove ops)
  enteredAt: number;
}

/** HOME resolution. Prefer the env var so tests can override without
 *  Bun's cached os.homedir() getting in the way (same WD8 issue). */
function userHome(): string {
  return process.env.HOME || homedir() || '';
}

function worktreeSessionsDir(): string {
  return join(userHome(), '.elanous', 'worktrees');
}

function sessionFilePath(sessionId: string): string {
  const dir = worktreeSessionsDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return join(dir, `${sessionId}.json`);
}

export function saveWorktreeSession(s: WorktreeSession): void {
  writeFileSync(sessionFilePath(s.sessionId), JSON.stringify(s, null, 2), 'utf8');
}

export function loadWorktreeSession(sessionId: string): WorktreeSession | null {
  const p = sessionFilePath(sessionId);
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'));
    if (parsed && typeof parsed.worktreePath === 'string') return parsed as WorktreeSession;
  } catch { /* fall through */ }
  return null;
}

export function clearWorktreeSession(sessionId: string): void {
  const p = sessionFilePath(sessionId);
  if (existsSync(p)) {
    try { rmSync(p); } catch { /* noop */ }
  }
}

// ── Stale cleanup (GT6) ───────────────────────────────────────────
//
// Each EnterWorktree writes `<pid>.json`. On normal exit the file
// is cleared by ExitWorktree. On crash / SIGKILL it stays forever —
// useless (the pid isn't ours anymore) but accumulating. At dashboard
// boot we scan the dir and drop files whose pid is no longer alive.
//
// Signal 0 is a kernel existence check — it doesn't actually deliver
// a signal. ESRCH = dead; EPERM = alive but owned by another user
// (still alive, still not ours to touch — we leave those alone).

/** True when the pid corresponds to a running process (regardless
 *  of ownership). False when the kernel says no such process. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EPERM') return true;  // alive, foreign owner
    return false;                        // ESRCH or anything else
  }
}

export interface StaleCleanupResult {
  scanned: number;   // files examined
  removed: number;   // dead-pid files deleted
  kept: number;      // alive-pid + non-pid files left in place
}

/** Snapshot every persisted worktree-session entry under
 *  `~/.elanous/worktrees/`. Returns `[]` when the dir is missing or
 *  unreadable. Each session reflects what was on disk at call time
 *  — the caller typically cross-references against
 *  `listWorktrees(repoRoot)` to detect orphans. */
export function listWorktreeSessions(): WorktreeSession[] {
  const dir = worktreeSessionsDir();
  if (!existsSync(dir)) return [];
  let names: string[];
  try { names = readdirSync(dir); }
  catch { return []; }
  const out: WorktreeSession[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const sessionId = name.slice(0, -'.json'.length);
    const s = loadWorktreeSession(sessionId);
    if (s) out.push(s);
  }
  return out;
}

/** Scan `~/.elanous/worktrees/` and remove every `<pid>.json` whose
 *  pid is dead. Keeps files that:
 *    • don't match the `<pid>.json` pattern (forward-compat for any
 *      other session-id scheme a future phase adds)
 *    • belong to a running process (any owner)
 *  Returns counts for diagnostics / boot log. */
export function cleanupStaleWorktreeSessions(): StaleCleanupResult {
  const dir = worktreeSessionsDir();
  if (!existsSync(dir)) return { scanned: 0, removed: 0, kept: 0 };
  let names: string[];
  try { names = readdirSync(dir); }
  catch { return { scanned: 0, removed: 0, kept: 0 }; }
  let scanned = 0;
  let removed = 0;
  let kept = 0;
  for (const name of names) {
    if (!name.endsWith('.json')) { kept += 1; continue; }
    scanned += 1;
    const pidStr = name.slice(0, -'.json'.length);
    const pid = Number.parseInt(pidStr, 10);
    // Non-numeric session id (future scheme) → don't touch.
    if (!/^\d+$/.test(pidStr) || !Number.isFinite(pid) || pid <= 0) {
      kept += 1;
      continue;
    }
    if (isPidAlive(pid)) { kept += 1; continue; }
    try {
      rmSync(join(dir, name));
      removed += 1;
    } catch {
      // Filesystem refused the unlink (permission / race) — count
      // as kept so the caller's summary reflects reality.
      kept += 1;
    }
  }
  return { scanned, removed, kept };
}

/** Resolve the main repo root when the common Git directory belongs to a
 *  conventional checkout. Bare shared stores have no main working tree, so
 *  the current linked worktree is the only valid root to return. */
export function resolveMainRepoRoot(
  cwd: string,
  run: (cwd: string, args: string[]) => { status: number | null; stdout: string } = (directory, args) => {
    const result = spawnSync('git', args, { cwd: directory, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
    return { status: result.status, stdout: result.stdout ?? '' };
  },
): string | null {
  const located = findGitDir(cwd);
  if (!located) return null;
  if (!located.isWorktree) return located.root;
  const common = located.commonGitDir;
  // Ask Git through the valid working tree, but inspect the shared store's
  // bare flag. A bare store can itself be named `.git` (or `repo.git`).
  const bareArgs = ['--git-dir', common, 'rev-parse', '--is-bare-repository'];
  const bare = run(located.root, bareArgs);
  debug.log('git-fs', 'resolve-main-repo-root-probe', {
    cwd: located.root,
    args: bareArgs,
    outcome: bare.status === 0 ? 'ok' : 'failed',
    status: bare.status,
    stdout: bare.stdout.trim(),
  });
  if (bare.status !== 0 || bare.stdout.trim() === 'true') return located.root;
  // commonGitDir is <main>/.git — strip the trailing /.git only after
  // proving this is a non-bare repository.
  if (common.endsWith('/.git')) return common.slice(0, -'/.git'.length);
  // Preserve the separate-git-dir fallback only when its parent is itself a
  // known checkout. Never run rev-parse from an arbitrary workspace container.
  const commonParent = dirname(common);
  if (!findGitDir(commonParent)) return located.root;
  const worktreeArgs = ['rev-parse', '--show-toplevel'];
  const worktrees = run(commonParent, worktreeArgs);
  debug.log('git-fs', 'resolve-main-repo-root-probe', {
    cwd: commonParent,
    args: worktreeArgs,
    outcome: worktrees.status === 0 ? 'ok' : 'failed',
    status: worktrees.status,
    stdout: worktrees.stdout,
  });
  if (worktrees.status === 0 && worktrees.stdout.trim()) return worktrees.stdout.trim();
  return located.root;
}
