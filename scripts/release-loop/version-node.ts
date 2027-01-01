#!/usr/bin/env bun
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { SPAWN_SYNC_MAX_BUFFER } from '../../src/util/spawn-sync-output.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { emitNodeResult } from './node-verdict.js';
import { debug } from '../../src/debug/log.js';
import { effectiveInstanceRoot, prodInstanceRoot, releaseLedgerRoot } from '../../src/instance/resolve.js';
import { readSchedules } from '../../src/release-loop/feature-store.js';
import { landingFreezeMessage, readLandingFreeze, type LandingFreeze } from '../../src/release-loop/landing-freeze.js';
import { policyNextReleaseVersion, releaseLineTransitions } from '../../src/release-loop/release-line-policy.js';
import { nextReleaseAfter } from '../../src/release-loop/release-next.js';
import { baseVersion, isReleaseVersion, isStableVersion, prereleaseKind } from './release-version.js';
import { cutReleaseBranch } from './cut-branch.js';
import { fileQueueStore } from '../../src/land-graph/train/queue.js';
import { runCutGateImagePrebuild, prebuildFailureLine, type CutGateImagePrebuildOutcome } from './gate-image-pin.js';
import { awaitTrafficPrep, TrafficPrepHoldError, type TrafficPrepHold, type TrafficPrepHoldDeps } from './traffic-prep.js';

class PrebuildError extends Error {
  constructor(readonly failure: Extract<CutGateImagePrebuildOutcome, { outcome: 'failed' }>) {
    super(prebuildFailureLine(failure));
  }
}

type Kind = 'release' | 'dev-bump';
type Output = { outcome: 'ok' | 'error'; kind: Kind | null; version: string | null; commit: string | null; pr: number | null; files?: string[]; worktree?: string; error?: string;
  /** RELEASE-BRANCH: the release branch the cut lives on and the main commit it was cut from. */
  branch?: string; base?: string; existing?: boolean; skipped?: string;
  /** RELEASE-DEV-BUMP-AFTER-TAG: the land-train queue file the dev-bump PR was put on (p0) when it could not land in place. */
  queued?: string; pushed?: 'skipped-remote-has-head' | 'pushed' | 'failed';
  artifactOwner?: { runId: string; attempt: number }; gateImagePrebuild?: CutGateImagePrebuildOutcome;
  /** RELEASE-TRAFFIC-PREP-T1H: the exhausted cut-entry hold (code TRAFFIC_NOT_PREPPED + detail reason). */
  hold?: TrafficPrepHold };

/**
 * RELEASE-CUT-TRIGGER-OWNER (11-30): the dev bump after <v>'s cut goes to the next SCHEDULED release's -dev.0
 * (0.3.40 → 0.4.1-dev.0 on the 0.4 line) — +1 (0.3.41-dev.0) only when no later release is scheduled. `scheduled` = the
 * release schedule versions (any order).
 */
export function devBumpTarget(version: string, scheduled: readonly string[]): string {
  // RELEASE-LINE-SINGLE-SOURCE: the same answer the board flip and the cut rollover use (policy → schedule → +1).
  return `${nextReleaseAfter(baseVersion(version), { schedules: scheduled.map((v) => ({ version: v })) }).version}-dev.0`;
}

/** The live release schedule versions (release ledger root) — [] when unreadable or in the script's test harness. */
function liveScheduledVersions(): string[] {
  if (process.env.VERSION_NODE_TEST_ROOT) return []; // the harness's fake repo has no schedule: +1, as before
  try {
    const root = releaseLedgerRoot();
    if (!existsSync(join(root, 'release', 'features.sqlite'))) return [];
    return readSchedules(root).map((r) => r.version);
  } catch { return []; }
}

export function nextDevVersion(version: string): string {
  const base = isReleaseVersion(version) ? baseVersion(version) : version;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(base);
  if (!match) throw new Error(`invalid release version: ${version}`);
  const policyNext = policyNextReleaseVersion(base);
  return policyNext ? `${policyNext}-dev.0` : `${match[1]}.${match[2]}.${BigInt(match[3]!) + 1n}-dev.0`;
}

/** Is main carrying the published release immediately before this cut (patch, minor, major, or policy release-line boundary)? */
function previousPublishedLine(version: string, current: string): string | null {
  const target = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(baseVersion(version));
  const carried = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-dev\.(0|[1-9]\d*))?$/.exec(current);
  if (!target || !carried) return null;
  const [major, minor, patch] = [BigInt(target[1]!), BigInt(target[2]!), BigInt(target[3]!)];
  const [priorMajor, priorMinor, priorPatch] = [BigInt(carried[1]!), BigInt(carried[2]!), BigInt(carried[3]!)];
  const nextPatch = priorMajor === major && priorMinor === minor && priorPatch + 1n === patch;
  const nextMinor = priorMajor === major && priorMinor + 1n === minor && patch === 0n;
  const nextMajor = priorMajor + 1n === major && minor === 0n && patch === 0n;
  const previous = `${priorMajor}.${priorMinor}.${priorPatch}`;
  const policyTransition = releaseLineTransitions().some((item) => item.published === previous && item.next === baseVersion(version));
  return nextPatch || nextMinor || nextMajor || policyTransition ? previous : null;
}

/** main carries `<X>-dev.N` with X older than the released version (a stranded dev bump of an earlier release). */
export function olderDevLine(current: string, releaseVersion: string): boolean {
  const carried = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))-dev\.(?:0|[1-9]\d*)$/.exec(current);
  const released = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.exec(baseVersion(releaseVersion));
  if (!carried || !released) return false;
  return compareVersionParts(carried[1]!.split('.').map(BigInt), released[0].split('.').map(BigInt)) < 0;
}

function compareVersionParts(left: readonly bigint[], right: readonly bigint[]): number {
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index]! < right[index]! ? -1 : 1;
  }
  return 0;
}

/** At a minor/major boundary, the carried line must be the latest published stable tag before the cut. */
function latestPublishedStableBefore(repo: string, version: string): string | null {
  const target = baseVersion(version).split('.').map(BigInt);
  let latest: { version: string; parts: bigint[] } | null = null;
  const tags = git(repo, 'ls-remote', '--tags', '--refs', 'origin', 'refs/tags/v*');
  for (const line of tags.split('\n')) {
    const match = /\brefs\/tags\/v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(line);
    if (!match) continue;
    const parts = match[1]!.split('.').map(BigInt);
    if (compareVersionParts(parts, target) >= 0) continue;
    if (!latest || compareVersionParts(parts, latest.parts) > 0) latest = { version: match[1]!, parts };
  }
  return latest?.version ?? null;
}

function run(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0 || result.error) {
    throw new Error(`${command} ${args[0]} failed (rc=${result.status ?? 'unknown'}): ${(result.stderr || result.error || result.stdout || 'no output').toString().trim()}`);
  }
  return result.stdout;
}

// git-spawn-allow: this isolated release checkout must read origin/main and create/remove its own worktree.
function git(repo: string, ...args: string[]): string {
  return run('git', args, repo).trim();
}

// Retry only failures that can clear without changing the release checkout.
const TRANSIENT_FETCH_ERROR = /cannot lock ref|unable to create .*\.lock|another git process|could not resolve host|failed to connect|connection (?:timed out|reset)|network is unreachable|remote end hung up|early EOF|permission denied \(publickey\)|authentication failed|could not read Username/i;

function fetchMain(repo: string): void {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = spawnSync('git', ['fetch', 'origin', 'main'], { cwd: repo, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (result.status === 0 && !result.error) return;
    const stderr = (result.stderr || result.error?.message || result.stdout || 'no output').trim();
    if (attempt < 3 && TRANSIENT_FETCH_ERROR.test(stderr)) {
      Bun.sleepSync(100 * 2 ** (attempt - 1));
      continue;
    }
    // Report the URL's transport, never its value (or the socket path).
    const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: repo, encoding: 'utf8', maxBuffer: SPAWN_SYNC_MAX_BUFFER });
    const url = remote.status === 0 ? remote.stdout.trim() : '';
    const remoteKind = /^(?:ssh:\/\/|[^\s@]+@[^\s:]+:)/i.test(url) ? 'ssh'
      : /^https:\/\//i.test(url) ? 'https' : 'unknown';
    throw new Error(`git fetch origin main failed after ${attempt} attempt(s) (rc=${result.status ?? 'unknown'}): ${stderr} [remote URL kind: ${remoteKind}; SSH_AUTH_SOCK present: ${Boolean(process.env.SSH_AUTH_SOCK)}]`);
  }
}

function versionAt(repo: string, ref = 'origin/main'): string {
  const pkg = JSON.parse(git(repo, 'show', `${ref}:package.json`)) as { version?: unknown };
  if (typeof pkg.version !== 'string') throw new Error(`${ref} package.json has no version`);
  return pkg.version;
}

const SERVER_MANIFEST = 'server.json';
const AGENT_MANIFEST = 'integrations/acp-registry/elanous/agent.json';
const LOCK_ROOT = /"workspaces"\s*:\s*\{\s*""\s*:\s*\{([\s\S]*?)(?=\s*"(?:dependencies|devDependencies|optionalDependencies)"\s*:)/;
const LOCK_VERSION = /"version"\s*:\s*"([^"]+)"/;

function verifyDevBumpManifests(repo: string, commit: string, target: string, before = commit): void {
  const tracked = (ref: string) => git(repo, 'ls-tree', '-r', '--name-only', ref, '--', SERVER_MANIFEST, AGENT_MANIFEST).split('\n');
  const manifests = new Set([...tracked(before), ...tracked(commit)]);
  const read = (path: string) => git(repo, 'show', `${commit}:${path}`);
  const mismatch = (path: string) => new Error(`origin/main ${commit} ${path} does not match ${target}`);
  if (manifests.has(SERVER_MANIFEST)) {
    const server = JSON.parse(read(SERVER_MANIFEST)) as { version?: string; packages?: Array<{ version?: string }> };
    if (server.version !== target || server.packages?.[0]?.version !== target) throw mismatch(SERVER_MANIFEST);
  }
  if (manifests.has(AGENT_MANIFEST)) {
    const agent = JSON.parse(read(AGENT_MANIFEST)) as { version?: string; distribution?: { npx?: { package?: string } } };
    if (agent.version !== target || agent.distribution?.npx?.package !== `elanous@${target}`) throw mismatch(AGENT_MANIFEST);
  }
  const root = LOCK_ROOT.exec(read('bun.lock'));
  const lockedVersion = root && LOCK_VERSION.exec(root[1]!);
  if (!root || (lockedVersion && lockedVersion[1] !== target)) throw mismatch('bun.lock');
}

/** Relative path of the next release's draft notes file (`0.4.2-dev.0` → `release/0.4.2-draft.md`). */
export function nextDraftRelativePath(targetVersion: string): string | null {
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-dev\.\d+)?$/.exec(targetVersion);
  return m ? `release/${m[1]}.${m[2]}.${m[3]}-draft.md` : null;
}

/** Initial skeleton for a newly created `release/<v>-draft.md` file. */
export function nextDraftSkeleton(version: string): string {
  return `# Elanous ${version}\n\n## What you get\n\n## Feat\n\n## Fix\n\n## Security\n\n## Known issues\n`;
}

/**
 * RELEASE-TAIL-DEVBUMP-B11: clear shipped bullet items from `release/next.md` and prune any
 * empty Hangul `## ` section (e.g. an empty `## 알려진 문제` that triggers B11) using removals
 * only so `removal_only_files` stays pure-deletion and no trailing blank line is left behind.
 */
export function resetNextMdForDevBump(
  original: string,
  shippedLines: ReadonlySet<string>,
): { text: string; removed: number; keptLater: number; keptAfterCut: number; emptyKoreanSectionsRemoved: number } {
  let keptAfterCut = 0;
  let removed = 0;
  let keptLater = 0;
  let inSection = false;
  let droppingItem = false;
  const keptLines = original.split(/(?<=\n)/).filter((line) => {
    if (/^## /.test(line)) { inSection = true; droppingItem = false; return true; }
    if (!inSection) return true;
    if (/^- /.test(line)) {
      if (/\bTarget:\s*later(?:\.|\s|$)/i.test(line)) { keptLater++; droppingItem = false; return true; }
      if (!shippedLines.has(line.trim())) { keptAfterCut++; droppingItem = false; return true; }
      removed++; droppingItem = true; return false;
    }
    if (droppingItem && /^[ \t]+\S/.test(line)) return false;
    droppingItem = false;
    return true;
  });

  // Prune empty `## ` sections whose heading contains Hangul (B11 empty section) — pure removal only.
  const out: string[] = [];
  let emptyKoreanSectionsRemoved = 0;
  let i = 0;
  while (i < keptLines.length) {
    const line = keptLines[i]!;
    if (/^## /.test(line) && /[가-힣]/.test(line)) {
      let j = i + 1;
      while (j < keptLines.length && !/^## /.test(keptLines[j]!)) j++;
      const hasBodyContent = keptLines.slice(i + 1, j).some((bodyLine) => bodyLine.trim().length > 0);
      if (!hasBodyContent) {
        emptyKoreanSectionsRemoved++;
        i = j;
        continue;
      }
    }
    out.push(line);
    i++;
  }
  while (out.length > 0 && out[out.length - 1]!.trim() === '') out.pop();
  return { text: out.join(''), removed, keptLater, keptAfterCut, emptyKoreanSectionsRemoved };
}

/** next.md list lines (trimmed) present at the cut commit, or null when the cut or its next.md cannot be read. */
function shippedNextMdLines(repo: string, cut: string | undefined): { lines: Set<string> } | { reason: string } {
  if (!cut) return { reason: 'cut-unknown' };
  // git-spawn-allow: reads the cut commit's next.md to learn which lines that release already carried.
  const shown = spawnSync('git', ['show', `${cut}:release/next.md`], { cwd: repo, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (shown.status !== 0 || shown.error) return { reason: 'cut-next-md-unreadable' };
  return { lines: new Set(shown.stdout.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('- '))) };
}

/** Rewrite the version in package.json, server.json, the ACP agent card and the bun.lock root; returns the files touched. */
function writeVersionBump(worktree: string, current: string, target: string): string[] {
  const path = join(worktree, 'package.json');
  const text = readFileSync(path, 'utf8');
  const old = `"version": "${current}"`;
  if (!text.includes(old)) throw new Error(`package.json version field not found: ${current}`);
  writeFileSync(path, text.replace(old, `"version": "${target}"`));
  const files = ['package.json'];
  const serverPath = join(worktree, 'server.json');
  if (existsSync(serverPath)) {
    const server = JSON.parse(readFileSync(serverPath, 'utf8')) as { version: string; packages: Array<{ version: string }> };
    server.version = target;
    server.packages[0]!.version = target;
    writeFileSync(serverPath, `${JSON.stringify(server, null, 2)}\n`);
    files.push('server.json');
  }
  const agentPath = join(worktree, 'integrations', 'acp-registry', 'elanous', 'agent.json');
  if (existsSync(agentPath)) {
    const agent = JSON.parse(readFileSync(agentPath, 'utf8')) as { version: string; distribution: { npx: { package: string } } };
    agent.version = target;
    agent.distribution.npx.package = `elanous@${target}`;
    writeFileSync(agentPath, `${JSON.stringify(agent, null, 2)}\n`);
    files.push('agent.json');
  }
  const lockPath = join(worktree, 'bun.lock');
  const lock = readFileSync(lockPath, 'utf8');
  const root = LOCK_ROOT.exec(lock);
  if (!root) throw new Error('bun.lock root workspace not found');
  const lockedVersion = LOCK_VERSION.exec(root[1]!);
  if (lockedVersion) {
    if (lockedVersion[1] !== current) throw new Error(`bun.lock root version ${lockedVersion[1]} is not ${current}`);
    writeFileSync(lockPath, lock.replace(root[0], root[0].replace(lockedVersion[0], `"version": "${target}"`)));
  }
  return files;
}

export interface BranchCutDeps {
  /** Runs `bun install --frozen-lockfile` in the bump worktree (the lock must accept the new version). */
  install?: (worktree: string) => void;
  /** The landing freeze in force (production root first, like a merge). */
  freeze?: () => LandingFreeze | null;
  /** `--force-freeze`: cut while a freeze is on (recorded). */
  forceFreeze?: boolean;
  /** Identity of the graph run cutting this branch. A direct legacy call may omit it. */
  runId?: string;
  /** Exact origin/main commit checked before graph launch; prevents a later fetch from moving the cut. */
  baseCommit?: string;
  /** Release run ledger universe; defaults to the active instance root. */
  root?: string;
}

function releaseOwner(version: string, deps: BranchCutDeps): { runId: string; attempt: number } | undefined {
  if (!deps.runId) return undefined;
  const runId = deps.runId;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId) || runId === '.' || runId === '..') throw new Error(`invalid release run id: ${runId}`);
  const path = join(deps.root ?? effectiveInstanceRoot(), 'release', version, 'resume-attempts', `${runId}.json`);
  if (!existsSync(path)) return { runId, attempt: 0 };
  const saved = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown; runId?: unknown; attempts?: unknown };
  if (saved.version !== version || saved.runId !== runId || !Array.isArray(saved.attempts)
    || saved.attempts.some((value) => typeof value !== 'string' || !Number.isFinite(Date.parse(value))))
    throw new Error(`invalid resume attempts: ${path}`);
  return { runId, attempt: saved.attempts.length };
}

function recordedBranchOwner(repo: string, tip: string): { runId: string; attempt: number } | undefined {
  // An owner's trailer inherited from main is not evidence that this release branch belongs to that run.
  const fork = git(repo, 'merge-base', 'origin/main', tip);
  const messages = git(repo, 'log', '--first-parent', '--format=%B', '-n', '100', `${fork}..${tip}`);
  const match = /^Elanous-Release-Run: ([A-Za-z0-9][A-Za-z0-9._-]*)\nElanous-Release-Attempt: (0|[1-9][0-9]*)$/m.exec(messages);
  return match ? { runId: match[1]!, attempt: Number(match[2]) } : undefined;
}

function priorRunOwnsTip(version: string, tip: string, owner: { runId: string; attempt: number }, root: string): boolean {
  const path = join(root, 'graph-runs', 'release-loop', `${owner.runId}.json`);
  if (!existsSync(path)) return false;
  const state = JSON.parse(readFileSync(path, 'utf8')) as { graphId?: unknown; runId?: unknown; input?: { version?: unknown; branchCut?: unknown };
    nodes?: Array<{ nodeId?: unknown; ok?: unknown; output?: unknown }> };
  if (state.graphId !== 'release-loop' || state.runId !== owner.runId || state.input?.version !== version || state.input?.branchCut !== true) return false;
  return state.nodes?.some((node) => {
    if ((node.nodeId !== 'version-release' && node.nodeId !== 'cut-branch') || node.ok !== true || typeof node.output !== 'string') return false;
    try {
      const result = JSON.parse(node.output.trim().split('\n').at(-1)!) as { commit?: unknown; branch?: unknown };
      return result.commit === tip && result.branch === `release/${version}`;
    } catch { return false; }
  }) ?? false;
}

/** A terminal prior run may lend its verified stable cut to a replacement run; a foreign or live run may not. */
function completedRunOwnsTip(version: string, tip: string, owner: { runId: string }, root: string): boolean {
  const path = join(root, 'graph-runs', 'release-loop', `${owner.runId}.json`);
  if (!existsSync(path)) return false;
  const state = JSON.parse(readFileSync(path, 'utf8')) as { graphId?: unknown; runId?: unknown; status?: unknown;
    input?: { version?: unknown; branchCut?: unknown }; nodes?: Array<{ nodeId?: unknown; ok?: unknown; output?: unknown }> };
  if (state.graphId !== 'release-loop' || state.runId !== owner.runId || (state.status !== 'done' && state.status !== 'failed')
    || state.input?.version !== version || state.input?.branchCut !== true) return false;
  return state.nodes?.some((node) => {
    if ((node.nodeId !== 'version-release' && node.nodeId !== 'cut-branch') || node.ok !== true || typeof node.output !== 'string') return false;
    try {
      const result = JSON.parse(node.output.trim().split('\n').at(-1)!) as { commit?: unknown; branch?: unknown };
      return result.commit === tip && result.branch === `release/${version}`;
    } catch { return false; }
  }) ?? false;
}

function preserveForeignBranch(repo: string, version: string, tip: string): string {
  const backupBranch = `release-backup/${version}/${tip}`;
  const ref = `refs/heads/${backupBranch}`;
  const existing = git(repo, 'ls-remote', '--heads', 'origin', ref).split(/\s+/)[0] ?? '';
  if (existing && existing !== tip) throw new Error(`${backupBranch} points to another commit — refusing to replace release branch`);
  if (!existing) git(repo, 'push', '--porcelain', `--force-with-lease=${ref}:`, 'origin', `${tip}:${ref}`);
  const preserved = git(repo, 'ls-remote', '--heads', 'origin', ref).split(/\s+/)[0] ?? '';
  if (preserved !== tip) throw new Error(`${backupBranch} backup verification failed — refusing to replace release branch`);
  return backupBranch;
}

function currentFreeze(): LandingFreeze | null {
  const prod = prodInstanceRoot();
  const root = effectiveInstanceRoot();
  return readLandingFreeze(prod) ?? (root === prod ? null : readLandingFreeze(root));
}

/**
 * RELEASE-DEVBUMP-ALWAYS (대표 10-14 07:0x): main still carries the previous line (<previous> or <previous>-dev.N)
 * while that release is already published (tag v<previous> advertised) — its post-publish dev bump was
 * stranded by an earlier failed run. Land the stranded dev bump (to <version>-dev.0) so this release cuts
 * from its own -dev line. Returns false without touching anything when the carried version is not the
 * immediately previous line or that line is not published yet.
 */
function strandedDevBumpHealed(repo: string, version: string, current: string, deps: BranchCutDeps): boolean {
  const previous = previousPublishedLine(version, current);
  if (previous === null) return false;
  const tag = git(repo, 'ls-remote', '--tags', 'origin', `refs/tags/v${previous}`);
  if (!tag.trim()) return false;
  const devBump = `${baseVersion(version)}-dev.0`;
  if (devBump !== nextDevVersion(previous) && latestPublishedStableBefore(repo, version) !== previous) return false;
  landing(repo, 'dev-bump', previous, undefined, undefined, deps.forceFreeze === true, true, devBump);
  debug.log('release-loop.version-dev-bump', 'self-healed', { version, mainVersion: current, devBump, published: previous });
  return true;
}

/** The countdown owns this detached worktree. Only switch its base after a verified dev-bump repair. */
function prepareGraphCut(repo: string, version: string): Output {
  const base = git(repo, 'rev-parse', 'HEAD');
  const current = versionAt(repo, base);
  if (!strandedDevBumpHealed(repo, version, current, {})) {
    return { outcome: 'ok', kind: 'release', version, commit: base, pr: null };
  }
  // Landing can queue a PR instead of merging it. Never cut from the stale base in that case.
  fetchMain(repo);
  const repaired = git(repo, 'rev-parse', 'origin/main');
  const expected = `${baseVersion(version)}-dev.0`;
  if (versionAt(repo, repaired) !== expected) {
    throw new Error(`stranded dev bump has not landed: origin/main must carry ${expected}`);
  }
  git(repo, 'checkout', '--detach', repaired);
  run('bun', ['install', '--frozen-lockfile'], repo);
  return { outcome: 'ok', kind: 'release', version, commit: repaired, pr: null };
}

/**
 * RELEASE-BRANCH (대표 10-06 20:0x «0.2.18부터 브랜치 방식»): the release commit lives on `release/<v>`, never on main.
 * An existing branch is reused as is (a resumed run, or a branch a repair appended to) — its tip is the release commit.
 * Otherwise the branch is cut from origin/main and the version bump is committed on it; main keeps its -dev.N version
 * until the post-publish dev bump.
 */
export function cutReleaseBranchForRun(repo: string, version: string, deps: BranchCutDeps = {}, selfHealed = false): Output {
  if (!isReleaseVersion(version)) throw new Error(`invalid release version: ${version}`);
  // The run does not need a freeze, but one that is on is the emergency stop: neither a new nor a reused cut passes it.
  const frozen = (deps.freeze ?? currentFreeze)();
  if (frozen) {
    debug.log('release.run', deps.forceFreeze ? 'freeze-forced' : 'frozen', { version, reason: frozen.reason, until: frozen.until, node: 'version-release' });
    if (!deps.forceFreeze) throw new Error(landingFreezeMessage(frozen));
  }
  fetchMain(repo);
  const owner = releaseOwner(version, deps);
  const branch = `release/${version}`;
  const advertised = git(repo, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`).split(/\s+/)[0] ?? '';
  if (advertised) {
    if (!/^[0-9a-f]{40}$/i.test(advertised)) throw new Error(`${branch} remote tip is not a commit SHA`);
    git(repo, 'fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
    const tip = git(repo, 'rev-parse', '--verify', `refs/remotes/origin/${branch}^{commit}`);
    if (tip !== advertised) throw new Error(`${branch} moved while it was read (${advertised} → ${tip})`);
    const recordedOwner = owner ? recordedBranchOwner(repo, tip) : undefined;
    const ledgerOwned = owner && !recordedOwner
      ? priorRunOwnsTip(version, tip, owner, deps.root ?? effectiveInstanceRoot()) : false;
    const completedPriorCut = owner && recordedOwner && recordedOwner.runId !== owner.runId && prereleaseKind(version) === null
      ? completedRunOwnsTip(version, tip, recordedOwner, deps.root ?? effectiveInstanceRoot()) : false;
    if (owner && recordedOwner?.runId !== owner.runId && !ledgerOwned && !completedPriorCut) {
      const backupBranch = preserveForeignBranch(repo, version, tip);
      throw new Error(`${branch} belongs to ${recordedOwner?.runId ?? 'an unknown run'}; preserved ${tip} at ${backupBranch}; refusing to replace a foreign release branch`);
    }
    // Direct legacy calls retain the old prerelease number rule. A graph run may reuse only its own rc branch.
    if (!owner && prereleaseKind(version) !== null) throw new Error(`${branch} already exists — ${version} was cut by another run; run again for the next free number`);
    const current = versionAt(repo, tip);
    if (current !== version) throw new Error(`${branch} tip ${tip} package.json version ${current} is not ${version}`);
    // The branch must be a cut of this release line: its fork point on main still carries <base>-dev.N (or <v>).
    let fork: string;
    if (deps.baseCommit) {
      const cutRecord = git(repo, 'log', '-1', '--format=%H%x1f%B', '--grep=^Cut from main ', tip);
      const [cutCommit, message] = cutRecord.split('\x1f', 2);
      const recordedBase = /^Cut from main ([0-9a-f]{40})\./mu.exec(message ?? '')?.[1];
      if (!cutCommit || !recordedBase) throw new Error(`${branch} has no verifiable original main cut SHA`);
      const cutParent = git(repo, 'rev-parse', '--verify', `${cutCommit}^`);
      if (cutParent !== recordedBase) throw new Error(`${branch} cut commit ${cutCommit} parent ${cutParent} does not match recorded main SHA ${recordedBase}`);
      const includesRecordedCut = spawnSync('git', ['merge-base', '--is-ancestor', recordedBase, deps.baseCommit], {
        cwd: repo, encoding: 'utf8', timeout: 10_000, maxBuffer: 1 << 20,
      });
      if (includesRecordedCut.error || includesRecordedCut.status !== 0)
        throw new Error(`${branch} original cut ${recordedBase} is not an ancestor of the CLI-verified main commit ${deps.baseCommit}`);
      // The checked original base defines this existing cut. Current origin/main may have advanced
      // independently or may already contain the release branch; neither changes the cut identity.
      fork = recordedBase;
    } else fork = git(repo, 'merge-base', 'origin/main', tip);
    const forkVersion = versionAt(repo, fork);
    const stableLine = baseVersion(version);
    if (forkVersion !== version && !new RegExp(`^${stableLine.replaceAll('.', '\\.')}-dev\\.(0|[1-9][0-9]*)$`).test(forkVersion)) {
      throw new Error(`${branch} forks from main at ${fork} (version ${forkVersion}) — not a cut of ${stableLine}-dev.N`);
    }
    // A legacy saved version-release node was the initial cut; later resume counts do not change its owner attempt.
    const artifactOwner = recordedOwner ?? (ledgerOwned && owner ? { runId: owner.runId, attempt: 0 } : undefined);
    debug.log('release-loop.cut', 'chosen', { version, source: 'release-branch', commit: tip, branch, existing: true, artifactOwner });
    return { outcome: 'ok', kind: 'release', version, commit: tip, pr: null, branch, existing: true, ...(artifactOwner ? { artifactOwner } : {}) };
  }
  const base = deps.baseCommit === undefined ? git(repo, 'rev-parse', 'origin/main') : git(repo, 'rev-parse', '--verify', `${deps.baseCommit}^{commit}`);
  const current = versionAt(repo, base);
  const stable = baseVersion(version);
  const devOfStable = new RegExp(`^${stable.replaceAll('.', '\\.')}-dev\\.(0|[1-9][0-9]*)$`);
  if (current !== version && !devOfStable.test(current)) {
    // RELEASE-DEVBUMP-ALWAYS: self-heal once — a stranded previous dev bump never strands this release's cut too.
    if (!selfHealed && strandedDevBumpHealed(repo, version, current, deps)) return cutReleaseBranchForRun(repo, version, deps, true);
    throw new Error(`origin/main version ${current} is not ${stable}-dev.N (release ${version})`);
  }
  const temp = mkdtempSync(join(tmpdir(), 'release-branch-cut-'));
  const worktree = join(temp, 'tree');
  let added = false;
  try {
    git(repo, 'worktree', 'add', '--detach', worktree, base);
    added = true;
    const files = current === version ? [] : writeVersionBump(worktree, current, version);
    if (files.length) {
      (deps.install ?? ((tree: string) => { run('bun', ['install', '--frozen-lockfile'], tree); }))(worktree);
      git(worktree, 'add', '-A');
    }
    // Even a no-op version bump needs a commit that records who owns this cut.
    if (files.length || owner) git(worktree, 'commit', ...(files.length ? [] : ['--allow-empty']), '-m', `release: ${version}`,
      '-m', `Cut from main ${base}.${owner ? `\n\nElanous-Release-Run: ${owner.runId}\nElanous-Release-Attempt: ${owner.attempt}` : ''}`);
    const commit = git(worktree, 'rev-parse', 'HEAD');
    // Create-only: an empty lease refuses to overwrite a branch someone else made meanwhile.
    const push = git(repo, 'push', '--porcelain', `--force-with-lease=refs/heads/${branch}:`, 'origin', `${commit}:refs/heads/${branch}`);
    const created = push.split('\n').some((line) => {
      const [flag, ref, summary] = line.split('\t');
      return flag === '*' && !!ref?.endsWith(`:refs/heads/${branch}`) && summary === '[new branch]';
    });
    if (!created) throw new Error(`${branch} was not created (push: ${push.replace(/\s+/g, ' ').trim() || 'no output'})`);
    debug.log('release-loop.cut', 'chosen', { version, source: 'release-branch', commit, branch, base, existing: false, artifactOwner: owner });
    return { outcome: 'ok', kind: 'release', version, commit, pr: null, branch, base, files, ...(owner ? { artifactOwner: owner } : {}) };
  } finally {
    try { if (added) git(repo, 'worktree', 'remove', '--force', worktree); }
    finally { rmSync(temp, { recursive: true, force: true }); }
  }
}

/** The land-train lane queue the dev bump falls back to: RELEASE_DEV_BUMP_QUEUE, else the production root's hq-lane queue (the
 *  test harness root under VERSION_NODE_TEST_ROOT). Absent file = no train in this universe → no fallback. */
export function devBumpQueuePath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.RELEASE_DEV_BUMP_QUEUE?.trim()) return env.RELEASE_DEV_BUMP_QUEUE.trim();
  const root = env.VERSION_NODE_TEST_ROOT?.trim() || prodInstanceRoot();
  return join(root, 'land-graph', 'train', 'hq-lane.queue');
}

/**
 * RELEASE-DEV-BUMP-AFTER-TAG: put the dev-bump PR on the land-train queue head as `<PR>|p0 …`. No PR yet (the hold stage failed
 * before opening one) → push the bump branch and open a ready PR first. Returns null (caller throws the stage failure) when the
 * queue file is absent or the PR cannot be opened.
 */
export function queueDevBumpOnTrain(worktree: string, title: string, target: string, pr: string | null, why: string): { pr: number; queue: string; pushed?: 'skipped-remote-has-head' | 'pushed' } | null {
  const queue = devBumpQueuePath();
  if (!existsSync(queue)) return null;
  const sh = (cmd: string, args: string[]) => spawnSync(cmd, args, { cwd: worktree, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  let number = pr;
  let pushed: 'skipped-remote-has-head' | 'pushed' | undefined;
  if (!number) {
    const branch = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']).stdout?.trim() ?? '';
    if (!branch || branch === 'HEAD') return null;
    // `pr land` type-checks before it commits, and on the HQ that check now runs on another host, which refuses an uncommitted tree
    // («dirty-tree» · 0.4.23). HEAD was then still main: the pushed branch carried no bump and no PR could be opened from it.
    const dirty = sh('git', ['status', '--porcelain']);
    if (dirty.status !== 0) return null;
    if (dirty.stdout.trim()) {
      const added = sh('git', ['add', '-A']);
      // The push door refuses a commit without author trailers, and a cron-started release has no session to take them from:
      // name the release graph itself, as notes-land.ts does.
      const seat = process.env.ELANOUS_TRACK?.trim() || 'REL';
      const message = `${title}\n\nSeat: ${seat}\nRuntime: release-graph(dev-bump)\nCo-Authored-By: Elanous Release Graph <release-graph@elanous.invalid>`;
      const committed = added.status === 0 ? sh('git', ['commit', '-m', message]) : added;
      if (committed.status !== 0) {
        debug.log('release-loop.version-dev-bump', 'commit-failed', { branch, target, reason: `${committed.stderr ?? ''}`.trim().slice(-400), next: 'commit the bump by hand' });
        return null;
      }
    }
    const headResult = sh('git', ['rev-parse', '--verify', 'HEAD']);
    const head = headResult.status === 0 ? headResult.stdout?.trim() : '';
    const ref = `refs/heads/${branch}`;
    const remoteHasHead = () => {
      if (!head || !/^[0-9a-f]{40,64}$/i.test(head)) return false;
      const remote = sh('git', ['ls-remote', 'origin', ref]);
      return remote.status === 0 && remote.stdout?.trim() === `${head}\t${ref}`;
    };
    if (remoteHasHead()) pushed = 'skipped-remote-has-head';
    else {
      const push = sh('bun', ['bin/elanous.mjs', 'git', 'push', '-u', 'origin', `HEAD:${ref}`]);
      if (push.status === 0) pushed = 'pushed';
      else if (remoteHasHead()) pushed = 'skipped-remote-has-head';
      else {
        debug.log('release-loop.version-dev-bump', 'push-failed', { pushed: 'failed', branch, head, reason: 'push failed and remote HEAD could not be confirmed', next: 'retry push or inspect origin' });
        return null;
      }
    }
    debug.log('release-loop.version-dev-bump', 'push-result', { pushed, branch, head, reason: pushed === 'pushed' ? 'push succeeded' : 'remote ref equals HEAD', next: 'create PR' });
    const body = `Set package.json version to ${target}.\n\nQueued on the land train (p0) by the release graph: ${why.slice(0, 400)}`;
    const created = sh('gh', ['pr', 'create', '--head', branch, '--base', 'main', '--title', title, '--body', body]);
    number = created.status === 0 ? /\/pull\/(\d+)\b/.exec(`${created.stdout ?? ''}`)?.[1] ?? null : null;
    if (!number) {
      // `gh pr create` spends the GraphQL allowance, which is often gone at the cut; the REST door has its own.
      const rest = sh('gh', ['api', '--method', 'POST', 'repos/{owner}/{repo}/pulls', '-f', `head=${branch}`, '-f', 'base=main', '-f', `title=${title}`,
        '-f', `body=${body}`, '--jq', '.html_url']);
      number = rest.status === 0 ? /\/pull\/(\d+)\b/.exec(`${rest.stdout ?? ''}`)?.[1] ?? null : null;
      if (!number) {
        debug.log('release-loop.version-dev-bump', 'pr-open-failed', { branch, target, reason: `${created.stderr ?? ''} · ${rest.stderr ?? ''}`.trim().slice(-400), next: 'open the PR for this branch by hand' });
        return null;
      }
    }
  } else {
    sh('bun', ['bin/elanous.mjs', 'gh', 'pr', 'ready', number]);
  }
  const line = { pr: Number(number), note: `p0 · release dev-bump ${target}` };
  try {
    // The train's queue writers share its flock; a host without flock (a test host) prepends with an atomic rename instead.
    if (spawnSync('flock', ['-V'], { maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }).error) {
      const tmp = `${queue}.devbump-${process.pid}`;
      writeFileSync(tmp, `${line.pr}|${line.note}\n${readFileSync(queue, 'utf8')}`);
      renameSync(tmp, queue);
    } else fileQueueStore(queue).requeue([line]);
  } catch (error) {
    debug.log('release-loop.version-dev-bump', 'queue-failed', { target, pr: number, queue, error: String(error) });
    return null;
  }
  return { pr: Number(number), queue, ...(pushed ? { pushed } : {}) };
}

function landing(repo: string, kind: Kind, releaseVersion: string, cut?: string, cutCommit?: string, forceFreeze = false, branchCut = false, devTarget?: string, runId?: string, branchCutBaseCommit?: string): Output {
  if (kind === 'release' && branchCut && cutCommit === undefined) return cutReleaseBranchForRun(repo, releaseVersion, { forceFreeze, runId, ...(branchCutBaseCommit ? { baseCommit: branchCutBaseCommit } : {}) });
  if (kind === 'dev-bump' && prereleaseKind(releaseVersion) !== null) {
    // A prerelease (rehearsal) never moves main: the next stable release still owns this -dev line.
    debug.log('release-loop.version-dev-bump', 'skipped', { version: releaseVersion, reason: 'prerelease' });
    return { outcome: 'ok', kind, version: releaseVersion, commit: null, pr: null, skipped: 'prerelease' };
  }
  const target = kind === 'release' ? releaseVersion : devTarget ?? nextDevVersion(releaseVersion);
  // With the release on its branch, main still carries <v>-dev.N when the dev bump runs.
  const source = kind === 'release' ? `${releaseVersion}-dev.N` : branchCut ? `${releaseVersion}-dev.N` : releaseVersion;
  fetchMain(repo);
  if (kind === 'release' && cutCommit !== undefined) {
    if (!/^[0-9a-f]{7,40}$/i.test(cutCommit)) throw new Error(`invalid cut commit SHA: ${cutCommit}`);
    const local = spawnSync('git', ['rev-parse', '--verify', `${cutCommit}^{commit}`], {
      cwd: repo, encoding: 'utf8', maxBuffer: SPAWN_SYNC_MAX_BUFFER,
    });
    let chosen = local.status === 0 ? local.stdout.trim() : '';
    const onMain = chosen ? spawnSync('git', ['merge-base', '--is-ancestor', chosen, 'origin/main'], {
      cwd: repo, maxBuffer: SPAWN_SYNC_MAX_BUFFER,
    }) : null;
    if (onMain && onMain.status !== 0 && onMain.status !== 1) throw new Error(`git merge-base failed: ${onMain.error || onMain.stderr || 'unknown'}`);
    if (onMain?.status !== 0) {
      const remote = git(repo, 'ls-remote', '--heads', 'origin', `refs/heads/release/${releaseVersion}`);
      const branchTip = remote.split(/\s+/)[0];
      if (!chosen && branchTip?.toLowerCase().startsWith(cutCommit.toLowerCase())) {
        git(repo, 'fetch', 'origin', `refs/heads/release/${releaseVersion}`);
        chosen = git(repo, 'rev-parse', '--verify', `${cutCommit}^{commit}`);
      }
      if (!chosen) chosen = git(repo, 'rev-parse', '--verify', `${cutCommit}^{commit}`);
      if (branchTip !== chosen) {
        throw new Error(`cut commit ${chosen} is neither an ancestor of origin/main nor the tip of release/${releaseVersion}`);
      }
    }
    const current = versionAt(repo, chosen);
    if (current !== target) throw new Error(`cut commit ${chosen} package.json version ${current} is not ${target}`);
    debug.log('release-loop.cut', 'chosen', { version: releaseVersion, source: 'cut-commit', commit: chosen });
    return { outcome: 'ok', kind, version: target, commit: chosen, pr: null };
  }
  const before = git(repo, 'rev-parse', 'origin/main');
  const current = versionAt(repo, before);
  if (current === target) {
    if (kind === 'dev-bump') verifyDevBumpManifests(repo, before, target);
    if (kind === 'release') debug.log('release-loop.cut', 'chosen', { version: releaseVersion, source: 'main', commit: before });
    return { outcome: 'ok', kind, version: target, commit: before, pr: null };
  }
  // An older chosen cut may finish after main has already advanced to the next stable release.
  // Keep that newer main untouched; a -dev.N mismatch is not evidence of a later release.
  if (kind === 'dev-bump' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(current)) {
    const mainParts = current.split('.').map(BigInt);
    const nextParts = target.slice(0, -'-dev.0'.length).split('.').map(BigInt);
    const firstDifference = mainParts.findIndex((part, index) => part !== nextParts[index]);
    if (firstDifference === -1 || mainParts[firstDifference]! > nextParts[firstDifference]!) {
      return { outcome: 'ok', kind, version: current, commit: before, pr: null };
    }
  }
  const devOfRelease = new RegExp(`^${releaseVersion.replaceAll('.', '\\.')}\\-dev\\.(0|[1-9][0-9]*)$`);
  // RELEASE-DEV-BUMP-AFTER-TAG (대표 12-07 07:5x · third miss in a row): a stranded earlier dev bump left main on an OLDER -dev line
  // (0.4.7 cut at 04:03 while main still read 0.4.6-dev.0) — refusing here made each miss cause the next one. The release is
  // tagged, so main moves straight forward to the target; an older STABLE main or a newer line is still refused/kept below.
  const staleDevLine = kind === 'dev-bump' && olderDevLine(current, releaseVersion);
  if (staleDevLine) debug.log('release-loop.version-dev-bump', 'stale-dev-line', { version: releaseVersion, mainVersion: current, target });
  if (!staleDevLine && (kind === 'release' || branchCut ? !devOfRelease.test(current) && !(kind === 'dev-bump' && current === releaseVersion) : current !== source && !(kind === 'dev-bump' && devOfRelease.test(current)))) {
    // OP 11-26: main may still read <v>-dev.N when no stable bump landed on main (0.3.36 dev-bump failure); <v> or <v>-dev.N both bump to <v+1>-dev.0.
    throw new Error(`origin/main version ${current} is not ${source} (target ${target})`);
  }

  const temp = mkdtempSync(join(tmpdir(), 'release-version-node-'));
  const worktree = join(temp, 'tree');
  try {
    git(repo, 'worktree', 'add', '-b', `release-version-${kind}-${Date.now()}-${process.pid}`, worktree, 'origin/main');
    const files = writeVersionBump(worktree, current, target);
    run('bun', ['install', '--frozen-lockfile'], worktree);
    if (kind === 'dev-bump') {
      const nextPath = join(worktree, 'release', 'next.md');
      if (existsSync(nextPath)) {
        const original = readFileSync(nextPath, 'utf8');
        // OP 10-02: dev-bump runs on the then-current main, not the cut. Lines landed after the cut are not in this
        // release and #22745 carries only lines added by the next cut range — so remove only lines the cut carried.
        const shipped = shippedNextMdLines(repo, cut);
        if ('reason' in shipped) {
          console.error(`⚠ next.md 비우기 건너뜀(${shipped.reason}) — 컷 커밋의 next.md 를 못 읽어 «나간 줄»을 증명할 수 없다`);
          debug.log('release-loop.notes', 'next-md-reset-skipped', { reason: shipped.reason }, { level: 'warn' });
        }
        const shippedLines = 'lines' in shipped ? shipped.lines : new Set<string>();
        const resetResult = resetNextMdForDevBump(original, shippedLines);
        if (resetResult.text !== original) {
          writeFileSync(nextPath, resetResult.text);
          files.push('release/next.md');
        }
        debug.log('release-loop.notes', 'next-md-reset', {
          removed: resetResult.removed,
          keptLater: resetResult.keptLater,
          keptAfterCut: resetResult.keptAfterCut,
          emptyKoreanSectionsRemoved: resetResult.emptyKoreanSectionsRemoved,
        });
      }
      // RELEASE-NEXT-MD-CLEAR + RELEASE-TAIL-DEVBUMP-B11: auto-create the next release's draft notes file
      // (`release/<next>-draft.md`) when absent and stage it immediately so it is never mixed in as an untracked
      // file when `pr land --hold` evaluates the diff and version-bump-only exemption.
      const draftRel = nextDraftRelativePath(target);
      if (draftRel) {
        const draftPath = join(worktree, draftRel);
        if (!existsSync(draftPath)) {
          const nextBare = target.replace(/-dev\.\d+$/, '');
          mkdirSync(dirname(draftPath), { recursive: true });
          writeFileSync(draftPath, nextDraftSkeleton(nextBare));
          git(worktree, 'add', '--', draftRel);
          files.push(draftRel);
          debug.log('release-loop.notes', 'next-draft-created', { path: draftRel, version: nextBare });
        }
      }
      // Fail closed if any unexpected untracked file remains in the dev-bump worktree before `pr land --hold`.
      const statusOut = git(worktree, 'status', '--porcelain=v1', '--untracked-files=all');
      const strayUntracked = statusOut
        .split(/\r?\n/)
        .filter((line) => line.startsWith('?? '))
        .map((line) => line.slice(3).trim())
        .filter(Boolean);
      if (strayUntracked.length > 0) {
        throw new Error(`dev-bump worktree has unexpected untracked file(s): ${strayUntracked.join(', ')}`);
      }
    }
    const title = kind === 'release' ? `release: ${target}` : `version: ${target}`;
    const commandTail = (value: string | null | undefined): string => value?.trim().slice(-1_000) || '(empty)';
    const stageFailure = (stage: string, result: SpawnSyncReturns<string>, reason?: string): Error => new Error(
      `${stage} failed (rc=${result.status ?? 'unknown'}${reason ? `; ${reason}` : ''}; stderr tail «${commandTail(result.stderr)}»; output tail «${commandTail(result.stdout)}»)`,
    );
    let land: SpawnSyncReturns<string>;
    let devBumpPr: string | null = null;
    // RELEASE-DEV-BUMP-AFTER-TAG: a dev bump that cannot land here (a red land check · a refused merge) is never dropped — the
    // PR goes onto the land train queue head as p0 and the step passes with `queued`; the train lands it (0.4.6 lost its bump here).
    const finishQueued = (queued: { pr: number; queue: string; pushed?: 'skipped-remote-has-head' | 'pushed' }): Output => {
      debug.log('release-loop.version-dev-bump', 'queued-on-train', { version: releaseVersion, target, pr: queued.pr, queue: queued.queue, pushed: queued.pushed });
      git(repo, 'worktree', 'remove', '--force', worktree);
      rmSync(temp, { recursive: true, force: true });
      return { outcome: 'ok', kind, version: target, commit: null, pr: queued.pr, files, queued: queued.queue, ...(queued.pushed ? { pushed: queued.pushed } : {}) };
    };
    if (kind === 'dev-bump') {
      // Create/update as draft, explicitly make it ready, then land that exact head. The train's pinned path
      // refuses a draft PR, so never let a draft creation flow fall through to an unpinned squash attempt.
      const held = spawnSync('bun', ['bin/elanous.mjs', 'pr', 'land', '--commit-message', title, '--title', title,
        '--body', `Set package.json version to ${target}.`, '--hold'], {
        cwd: worktree, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      });
      const heldText = `${held.stdout ?? ''}\n${held.stderr ?? ''}`;
      const prMatch = /✓ upsert-ready:\s+https:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/(\d+)\b/.exec(heldText);
      if (held.status !== 0 || held.error || !heldText.includes('✓ hold:') || !prMatch) {
        const failure = stageFailure('dev-bump pr land --hold', held, !prMatch ? 'PR number/hold marker missing' : undefined);
        const queued = queueDevBumpOnTrain(worktree, title, target, prMatch?.[1] ?? null, failure.message);
        if (queued) return finishQueued(queued);
        throw failure;
      }
      const pr = prMatch[1]!;
      devBumpPr = pr;
      const headResult = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: worktree, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      const head = headResult.stdout?.trim() ?? '';
      if (headResult.status !== 0 || headResult.error || !/^[a-f0-9]{40}$/i.test(head)) {
        throw stageFailure('dev-bump HEAD pin', headResult, 'full HEAD SHA missing');
      }
      const ready = spawnSync('bun', ['bin/elanous.mjs', 'gh', 'pr', 'ready', pr], {
        cwd: worktree, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      });
      if (ready.status !== 0 || ready.error) {
        const failure = stageFailure(`dev-bump gh pr ready #${pr}`, ready);
        const queued = queueDevBumpOnTrain(worktree, title, target, pr, failure.message);
        if (queued) return finishQueued(queued);
        throw failure;
      }
      land = spawnSync('bun', ['bin/elanous.mjs', 'pr', 'land', '--pr', pr, '--expected-head', head,
        '--commit-message', title, '--title', title, '--body', `Set package.json version to ${target}.`,
        ...(forceFreeze ? ['--force-freeze', `release run version bump ${target}`] : [])], {
        cwd: worktree, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      });
    } else {
      land = spawnSync('bun', ['bin/elanous.mjs', 'pr', 'land', '--commit-message', title, '--title', title, '--body', `Set package.json version to ${target}.`,
        ...(forceFreeze ? ['--force-freeze', `release run version bump ${target}`] : [])], {
        cwd: worktree, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      });
    }
    const transcript = `${land.stdout ?? ''}\n${land.stderr ?? ''}`;
    if (land.status !== 0 || land.error || !transcript.includes('✓ merge:')) {
      const stage = kind === 'dev-bump' ? 'dev-bump pinned pr land' : 'pr land';
      const failure = stageFailure(stage, land, `merge marker ${transcript.includes('✓ merge:') ? 'present' : 'missing'}`);
      const queued = kind === 'dev-bump' ? queueDevBumpOnTrain(worktree, title, target, devBumpPr, failure.message) : null;
      if (queued) return finishQueued(queued);
      throw failure;
    }
    const mergeLine = transcript.split('\n').find((line) => line.includes('✓ merge:')) ?? '';
    const pr = /(?:#|\/pull\/)(\d+)\b/.exec(mergeLine);
    fetchMain(repo);
    const commit = git(repo, 'rev-parse', 'origin/main');
    if (commit === before || versionAt(repo, commit) !== target) throw new Error(`origin/main did not advance to ${target} after merge`);
    if (kind === 'dev-bump') verifyDevBumpManifests(repo, commit, target, before);
    const output: Output = { outcome: 'ok', kind, version: target, commit, pr: pr ? Number(pr[1]) : null, files };
    if (kind === 'release') debug.log('release-loop.cut', 'chosen', { version: releaseVersion, source: 'main', commit });
    git(repo, 'worktree', 'remove', '--force', worktree);
    rmSync(temp, { recursive: true, force: true });
    return output;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message} [worktree: ${worktree}]`);
  }
}

export function main(args: string[] = process.argv.slice(2), repo = process.cwd(), deps: {
  cutBranch?: typeof cutReleaseBranch;
  prebuildGateImage?: typeof runCutGateImagePrebuild;
  /** RELEASE-TRAFFIC-PREP-T1H test seam for the cut-entry hold (clock, sleep, receipt check); the hold itself always runs. */
  trafficPrepHold?: TrafficPrepHoldDeps;
} = {}): Output {
  let kind: Kind | null = null;
  let version: string | null = null;
  let cut: string | undefined;
  let cutCommit: string | undefined;
  let forceFreeze = false;
  let branchCut = false;
  let branchCutBaseCommit: string | undefined;
  let runId: string | undefined;
  let gatePodPool: string | undefined;
  let gateExecutor: string | undefined;
  let gateImagePin: string | undefined;
  let graphNodeId: string | undefined;
  try {
    if (args[0] !== 'release' && args[0] !== 'dev-bump' && args[0] !== 'cut-branch' && args[0] !== 'gate-image-prebuild' && args[0] !== 'prepare-graph-cut')
      throw new Error('usage: version-node.ts <release|dev-bump|cut-branch|gate-image-prebuild|prepare-graph-cut> [--version <v>] [--cut <sha>] [--cut-commit <sha>] [--pick <sha>] [--base <sha>] [--append] [--dry-run] [--no-prebuild] --json');
    kind = args[0] === 'dev-bump' ? 'dev-bump' : 'release';
    const picks: string[] = [];
    let base: string | undefined;
    let append = false;
    let dryRun = false;
    let noPrebuild = false;
    let versionRelease: { commit?: unknown; base?: unknown; branch?: unknown } | undefined;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--json') continue;
      if (args[i] === '--version' && args[i + 1]) { version = args[++i]!; continue; }
      if (args[i] === '--cut' && args[i + 1]) { cut = args[++i]!; continue; }
      if (args[i] === '--cut-commit' && args[i + 1]) { cutCommit = args[++i]!; continue; }
      if (args[i] === '--pick' && args[i + 1]) { picks.push(args[++i]!); continue; }
      if (args[i] === '--base' && args[i + 1]) { base = args[++i]!; continue; }
      if (args[i] === '--append') { append = true; continue; }
      if (args[i] === '--dry-run') { dryRun = true; continue; }
      if (args[i] === '--no-prebuild') { noPrebuild = true; continue; }
      throw new Error(`unknown or incomplete argument: ${args[i]}`);
    }
    if (process.env.ELANOUS_GRAPH_CONTEXT) {
      const location = process.env.ELANOUS_GRAPH_CONTEXT;
      const context = JSON.parse(location.trimStart().startsWith('{') ? location : readFileSync(location, 'utf8')) as {
        runId?: unknown; nodeId?: unknown; input?: { version?: unknown; cutCommit?: unknown; forceFreeze?: unknown; branchCut?: unknown;
          branchCutBaseCommit?: unknown; gatePodPool?: unknown; gateExecutor?: unknown; gateImagePin?: unknown };
        outputs?: Record<string, { outcome?: unknown; commit?: unknown; base?: unknown; branch?: unknown } | undefined> };
      if (context.runId !== undefined) {
        if (typeof context.runId !== 'string') throw new Error('runId must be a string');
        runId = context.runId;
      }
      if (typeof context.nodeId === 'string') graphNodeId = context.nodeId;
      if (!version && typeof context.input?.version === 'string') version = context.input.version;
      if (typeof context.input?.gatePodPool === 'string') gatePodPool = context.input.gatePodPool;
      if (typeof context.input?.gateExecutor === 'string') gateExecutor = context.input.gateExecutor;
      if (typeof context.input?.gateImagePin === 'string') gateImagePin = context.input.gateImagePin;
      forceFreeze = context.input?.forceFreeze === true;
      if (context.input?.branchCutBaseCommit !== undefined) {
        if (typeof context.input.branchCutBaseCommit !== 'string' || !/^[0-9a-f]{40}$/i.test(context.input.branchCutBaseCommit))
          throw new Error('branchCutBaseCommit must be a full commit SHA');
        branchCutBaseCommit = context.input.branchCutBaseCommit;
      }
      const cutRecord = context.outputs?.['cut-branch'] ?? context.outputs?.['version-release'];
      const releasedBranch = cutRecord?.branch;
      branchCut = context.input?.branchCut === true
        || (kind === 'dev-bump'
          && cutRecord?.outcome === 'ok'
          && typeof version === 'string'
          && releasedBranch === `release/${version}`);
      if (kind === 'release' && args[0] !== 'cut-branch' && cutCommit === undefined && context.input?.cutCommit !== undefined) {
        if (typeof context.input.cutCommit !== 'string') throw new Error('cutCommit must be a commit SHA');
        // RELEASE-RESUME-AFTER-CUT-PUSHED: gate-image-prebuild consumes the pinned run input as its cut
        // source; the machine-injected input.cutCommit is not a CLI --cut-commit, so it must not trip the
        // forbidden-argument guard below (a pinned cut run resumes instead of throwing).
        if (args[0] === 'gate-image-prebuild') { if (cut === undefined) cut = context.input.cutCommit; }
        else cutCommit = context.input.cutCommit;
      }
      // RELEASE-NEXT-MD-CLEAR: dev-bump also consumes ELANOUS_GRAPH_CONTEXT.input.cutCommit when --cut is absent.
      if (kind === 'dev-bump' && !cut && typeof context.input?.cutCommit === 'string' && context.input.cutCommit.trim()) {
        cut = context.input.cutCommit.trim();
      }
      // The cut = the commit version-release landed (what cutoff and the gate measured).
      // RELEASE-APPEND-BASE-AUTO: cut-branch consumes that same record as its ledger seam
      // (ledger: () => versionRelease), so it must not also see it injected as --cut.
      const releasedCommit = cutRecord?.commit;
      if (args[0] !== 'cut-branch' && !cut && typeof releasedCommit === 'string' && releasedCommit) cut = releasedCommit;
      // RELEASE-APPEND-BASE-AUTO: the cut node's record is the ledger seam cut-branch consults.
      versionRelease = cutRecord;
    }
    if (!version) throw new Error('version required (--version or ELANOUS_GRAPH_CONTEXT.input.version)');
    nextDevVersion(version);
    if (args[0] === 'prepare-graph-cut') {
      if (picks.length || base !== undefined || append || cut !== undefined || cutCommit !== undefined || dryRun || noPrebuild) {
        throw new Error('prepare-graph-cut accepts only --version and --json');
      }
      return prepareGraphCut(resolve(repo), version);
    }
    // RELEASE-TRAFFIC-PREP-T1H: the release graph's cut entry holds TRAFFIC_NOT_PREPPED until the T-1h traffic-prep
    // receipt for this run version is valid; a bounded hold then fails with the reason codes and the QUICKPASS hint.
    if (args[0] === 'release' && !dryRun && graphNodeId === 'cut-branch') {
      const receipt = awaitTrafficPrep(version, { ...deps.trafficPrepHold, ...(runId !== undefined ? { runId } : {}) });
      debug.log('release-loop.traffic-prep', 'cut-admitted', { runId, version, prepRunId: receipt.prepRunId, appliedAt: receipt.appliedAt });
    }
    const prebuildGateImage = (commit: string | null): CutGateImagePrebuildOutcome | undefined => {
      if (typeof commit !== 'string' || !commit || dryRun || noPrebuild || gateExecutor !== 'pod' || gateImagePin !== 'cut-commit' || !gatePodPool || !runId) return undefined;
      const result = (deps.prebuildGateImage ?? runCutGateImagePrebuild)({ root: effectiveInstanceRoot(), repo: resolve(repo), runId, version: version!, commit, pool: gatePodPool });
      debug.log('release-loop.cut-image', 'prebuild', { runId, version, commit, outcome: result.outcome,
        ...(result.outcome === 'failed' ? { reason: result.reason } : {}),
        ...(result.outcome === 'built' || result.outcome === 'reused' ? { digest: result.digest, eligiblePools: result.eligiblePools } : {}) });
      if (result.outcome === 'failed') throw new PrebuildError(result);
      return result;
    };
    if (args[0] === 'cut-branch') {
      if (cut !== undefined || cutCommit !== undefined) throw new Error('--cut/--cut-commit are not valid for cut-branch');
      if (!picks.length) throw new Error('at least one --pick commit is required');
      const result = (deps.cutBranch ?? cutReleaseBranch)({
        version, pick: picks, ...(base !== undefined ? { base } : {}), append, dryRun,
        repoRoot: resolve(repo), ledger: () => versionRelease,
      });
      const gateImagePrebuild = prebuildGateImage(result.commit);
      return { outcome: 'ok', kind: 'release', version, commit: result.commit, pr: null, branch: result.branch,
        ...(gateImagePrebuild ? { gateImagePrebuild } : {}), ...(dryRun ? { skipped: 'dry-run' } : {}) };
    }
    if (args[0] === 'gate-image-prebuild') {
      if (picks.length || base !== undefined || append || cutCommit !== undefined) throw new Error('--pick/--base/--append/--cut-commit are not valid for gate-image-prebuild');
      if (!cut) throw new Error('cut commit required: --cut <sha> or the cut-branch record via ELANOUS_GRAPH_CONTEXT');
      if (dryRun) return { outcome: 'ok', kind: 'release', version, commit: cut, pr: null, skipped: 'dry-run' };
      const gateImagePrebuild = prebuildGateImage(cut);
      return { outcome: 'ok', kind: 'release', version, commit: cut, pr: null,
        ...(gateImagePrebuild ? { gateImagePrebuild } : { skipped: 'prebuild-not-applicable' }) };
    }
    if (kind === 'dev-bump' && cutCommit !== undefined) throw new Error('--cut-commit is only valid for release');
    const devTarget = kind === 'dev-bump' && isStableVersion(version) ? devBumpTarget(version, liveScheduledVersions()) : undefined;
    if (devTarget) debug.log('release-loop.version-dev-bump', 'target', { version, devTarget });
    const output = landing(resolve(repo), kind, version, cut, cutCommit, forceFreeze, branchCut, devTarget, runId, branchCutBaseCommit);
    const gateImagePrebuild = kind === 'release' && (branchCut || cutCommit !== undefined) ? prebuildGateImage(output.commit) : undefined;
    return gateImagePrebuild ? { ...output, gateImagePrebuild } : output;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const worktree = /\[worktree: ([^\]]+)\]$/.exec(message)?.[1];
    const outputVersion = kind === 'dev-bump' && version && isStableVersion(version)
      ? devBumpTarget(version, liveScheduledVersions()) : version;
    return { outcome: 'error', kind, version: outputVersion,
      commit: null, pr: null, ...(worktree ? { worktree } : {}), ...(error instanceof PrebuildError ? { gateImagePrebuild: error.failure } : {}),
      ...(error instanceof TrafficPrepHoldError ? { hold: error.hold } : {}), error: message };
  }
}

if (import.meta.main) {
  const output = main();
  debug.log(`release-loop.version-${output.kind ?? 'unknown'}`, 'result', { version: output.version, outcome: output.outcome, files: output.files ?? [] });
  emitNodeResult({ ...output, verdict: output.outcome === 'ok' ? 'pass' : 'fail', summary: output.outcome === 'ok' ? `${output.kind} ${output.version} · ${output.commit}` : `${output.kind ?? 'version'}: ${output.error ?? 'failed'}` });
  if (output.outcome === 'error') process.exitCode = 1;
}
