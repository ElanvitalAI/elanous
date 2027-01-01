// SUBAGENT-VERB-MAKE-L2B: copy-on-write workspace, changed-file Bun test + tsc verification,
// test-peak slot gate, and git plumbing commit (no worktree needed).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BatchHost } from './fleet-batch-capacity.js';
import { debug } from '../debug/log.js';
import { ignoredAmong, selectCommitPaths } from './commit-file-selector.js';
import { snapshotFs } from './capsule-snapshot-posix.js';

const require = createRequire(import.meta.url);
const IGNORED_DIRS = new Set(['.git', 'node_modules']);

export type CowBackendKind = 'apfs-clone' | 'overlayfs' | 'fuse-overlayfs' | 'reflink' | 'copy';

export interface CowWorkspace {
  readonly dir: string;
  readonly root: string;
  readonly backend: CowBackendKind;
  readonly mounted: boolean;
  readonly upperDir?: string;
  cleanup(): Promise<void>;
}

export interface CowMaterializeOptions {
  readonly backend?: CowBackendKind;
  readonly platform?: NodeJS.Platform;
  readonly uid?: number;
}

function makeWritable(path: string, root = path): void {
  const st = lstatSync(path);
  if (st.isSymbolicLink()) return;
  if (path !== root && st.isDirectory() && path.endsWith('/.git')) return;
  chmodSync(path, st.mode | 0o200 | (st.isDirectory() ? 0o700 : 0));
  if (st.isDirectory()) {
    for (const name of readdirSync(path)) {
      if (name === '.git' || name === 'node_modules') continue;
      makeWritable(join(path, name), root);
    }
  }
}

/** What a command writes to stderr is kept to its first lines. `cp` says one line per file, and more than the buffer holds ends it half way. */
function tryExec(cmd: string, args: readonly string[]): boolean {
  const done = spawnSync(cmd, [...args], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); // not-policy: bytes of one command's messages
  if (done.status === 0) return true;
  debug.log('capsule-cow', 'command-failed', { cmd, status: done.status, signal: done.signal, error: done.error?.message, stderr: done.stderr?.slice(0, 400) });
  return false;
}

/** Can this disk share the blocks of a file? One file answers for all: 1 January, every copy on a disk that cannot asked 76,862 times, and the
 *  half tree it left made the next way fail with «file already exists». */
function sharesBlocks(lowerDir: string, capsuleDir: string): boolean {
  const name = readdirSync(lowerDir).find(n => lstatSync(join(lowerDir, n)).isFile());
  return !!name && tryExec('cp', ['--reflink=always', join(lowerDir, name), join(capsuleDir, 'probe')]);
}

function copyWritableTree(src: string, dst: string): void {
  const st = lstatSync(src);
  if (st.isSymbolicLink()) {
    symlinkSync(readlinkSync(src), dst);
    return;
  }
  if (st.isDirectory()) {
    mkdirSync(dst, { recursive: true, mode: 0o755 });
    for (const name of readdirSync(src)) {
      if (name === '.git') continue;
      copyWritableTree(join(src, name), join(dst, name));
    }
    return;
  }
  if (st.isFile()) {
    copyFileSync(src, dst);
    chmodSync(dst, (st.mode & 0o777) | 0o200);
  }
}

function syncExecutableBits(lower: string, upper: string): void {
  if (!existsSync(lower) || !existsSync(upper)) return;
  for (const name of readdirSync(lower)) {
    if (name === '.git' || name === 'node_modules') continue;
    const src = join(lower, name);
    const dst = join(upper, name);
    const st = lstatSync(src);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      syncExecutableBits(src, dst);
    } else if (st.isFile() && (st.mode & 0o111) !== 0 && existsSync(dst)) {
      const dstSt = lstatSync(dst);
      if (dstSt.isFile()) chmodSync(dst, dstSt.mode | 0o111);
    }
  }
}

/** Materialize a writable copy-on-write tree over an immutable lower snapshot directory. */
export async function materializeCowTree(
  lowerDir: string,
  capsuleDir: string,
  options: CowMaterializeOptions = {},
): Promise<CowWorkspace> {
  const platform = options.platform ?? process.platform;
  const uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
  const treeDir = join(capsuleDir, 'tree');
  const upperDir = join(capsuleDir, 'upper');
  const workDir = join(capsuleDir, 'work');
  snapshotFs.remove(capsuleDir);
  mkdirSync(treeDir, { recursive: true });

  /** Each way starts with an empty tree: what a failed one left is no part of the next. */
  const copyTree = (args: readonly string[]): boolean => {
    if (tryExec('cp', [...args, `${lowerDir}/.`, treeDir])) return true;
    snapshotFs.remove(treeDir);
    mkdirSync(treeDir, { recursive: true });
    return false;
  };
  const requested = options.backend;
  let backend: CowBackendKind = 'copy';
  let mounted = false;

  if ((requested === 'apfs-clone' || (!requested && platform === 'darwin'))
      && copyTree(['-c', '-R'])) {
    const gitDir = join(treeDir, '.git');
    if (lstatSync(gitDir, { throwIfNoEntry: false })) rmSync(gitDir, { recursive: true, force: true });
    makeWritable(treeDir);
    backend = 'apfs-clone';
  } else if (platform === 'linux' && (requested === 'overlayfs' || (!requested && uid === 0))
      && (() => {
        mkdirSync(upperDir, { recursive: true });
        mkdirSync(workDir, { recursive: true });
        return tryExec('mount', ['-t', 'overlay', 'overlay', '-o', `lowerdir=${lowerDir},upperdir=${upperDir},workdir=${workDir}`, treeDir]);
      })()) {
    backend = 'overlayfs';
    mounted = true;
  } else if (platform === 'linux' && (requested === 'fuse-overlayfs' || !requested)
      && tryExec('which', ['fuse-overlayfs'])
      && (() => {
        mkdirSync(upperDir, { recursive: true });
        mkdirSync(workDir, { recursive: true });
        return tryExec('fuse-overlayfs', ['-o', `lowerdir=${lowerDir},upperdir=${upperDir},workdir=${workDir}`, treeDir]);
      })()) {
    backend = 'fuse-overlayfs';
    mounted = true;
  } else if (platform === 'linux' && (requested === 'reflink' || !requested)
      && sharesBlocks(lowerDir, capsuleDir) && copyTree(['--reflink=always', '-dR', '--preserve=timestamps,links', '--no-preserve=mode,ownership'])) {
    const gitDir = join(treeDir, '.git');
    if (lstatSync(gitDir, { throwIfNoEntry: false })) rmSync(gitDir, { recursive: true, force: true });
    syncExecutableBits(lowerDir, treeDir);
    backend = 'reflink';
  } else if (platform !== 'win32'
      && copyTree(['-dR', '--preserve=timestamps,links', '--no-preserve=mode,ownership'])) {
    const gitDir = join(treeDir, '.git');
    if (lstatSync(gitDir, { throwIfNoEntry: false })) rmSync(gitDir, { recursive: true, force: true });
    syncExecutableBits(lowerDir, treeDir);
    backend = 'copy';
  } else {
    copyWritableTree(lowerDir, treeDir);
    backend = 'copy';
  }

  if (mounted) {
    try {
      // chmod through the overlay copies metadata up; the sealed lower stays unchanged.
      makeWritable(treeDir);
    } catch (error) {
      if (backend === 'fuse-overlayfs') {
        tryExec('fusermount3', ['-u', treeDir]) || tryExec('fusermount', ['-u', treeDir]) || tryExec('umount', ['--', treeDir]);
      } else {
        tryExec('umount', ['--', treeDir]);
      }
      throw error;
    }
  }

  return {
    dir: treeDir,
    root: capsuleDir,
    backend,
    mounted,
    ...(mounted ? { upperDir } : {}),
    async cleanup() {
      if (mounted) {
        if (backend === 'fuse-overlayfs') {
          tryExec('fusermount3', ['-u', treeDir]) || tryExec('fusermount', ['-u', treeDir]) || tryExec('umount', ['--', treeDir]);
        } else {
          tryExec('umount', ['--', treeDir]);
        }
      }
      snapshotFs.remove(capsuleDir);
    },
  };
}

export interface CowChanges {
  readonly added: readonly string[];
  readonly modified: readonly string[];
  readonly deleted: readonly string[];
}

interface TreeEntry {
  readonly kind: 'file' | 'symlink';
  readonly size: number;
  readonly mtimeMs: number;
  readonly mode: number;
  readonly target?: string;
}

function walkTree(root: string, isIgnoredTopDir?: (name: string) => boolean): Map<string, TreeEntry> {
  const out = new Map<string, TreeEntry>();
  if (!existsSync(root)) return out;
  const visit = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir)) {
      if (IGNORED_DIRS.has(name)) continue;
      if (!prefix && (name === '.elanous' || name === 'artifacts') && isIgnoredTopDir?.(name)) continue;
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        out.set(rel, { kind: 'symlink', size: st.size, mtimeMs: st.mtimeMs, mode: 0o120000, target: readlinkSync(full) });
      } else if (st.isDirectory()) {
        visit(full, rel);
      } else if (st.isFile()) {
        out.set(rel, { kind: 'file', size: st.size, mtimeMs: st.mtimeMs, mode: (st.mode & 0o111) ? 0o100755 : 0o100644 });
      }
    }
  };
  visit(root, '');
  return out;
}

/** Compare lower snapshot and CoW tree; ignores `.git`, `node_modules`, and non-repo top-level `.elanous`/`artifacts`. */
export function diffCowTree(lowerDir: string, cowDir: string): CowChanges {
  const ignoreTop = (name: string) => !existsSync(join(lowerDir, name));
  const lower = walkTree(lowerDir, ignoreTop);
  const upper = walkTree(cowDir, ignoreTop);
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];

  for (const [rel, cur] of upper) {
    const prev = lower.get(rel);
    if (!prev) {
      added.push(rel);
      continue;
    }
    if (cur.kind !== prev.kind) {
      modified.push(rel);
      continue;
    }
    if (cur.kind === 'symlink') {
      if (cur.target !== prev.target) modified.push(rel);
      continue;
    }
    if (cur.mode !== prev.mode || cur.size !== prev.size) {
      modified.push(rel);
      continue;
    }
    if (Buffer.compare(readFileSync(join(lowerDir, rel)), readFileSync(join(cowDir, rel))) !== 0) {
      modified.push(rel);
    }
  }
  for (const rel of lower.keys()) {
    if (!upper.has(rel)) deleted.push(rel);
  }
  added.sort();
  modified.sort();
  deleted.sort();
  return { added, modified, deleted };
}

/** ONLY-THE-WORK-IS-COMMITTED: what of these changes belongs into a commit. A new file that the repository ignores stays behind, and so does a log or the key
 *  file of a running desktop app in any state. 2027-01-01: this folder was compared file by file and git was never asked; 84 pull requests of five hours
 *  carried `log/latest`, and each of their repairs waited for the one before it, as all of them «changed the same file». */
export function committableChanges(repo: string, cowDir: string, changes: CowChanges): CowChanges & { readonly leftOut: readonly string[] } {
  const written = [...changes.added, ...changes.modified];
  const out = new Set([...selectCommitPaths(written).paths, ...ignoredAmong(repo, cowDir, changes.added)]);
  const keep = (names: readonly string[]) => names.filter(name => !out.has(name));
  return { added: keep(changes.added), modified: keep(changes.modified), deleted: changes.deleted, leftOut: written.filter(name => out.has(name)) };
}

const TEST_FILE_RE = /\.test\.[cm]?[jt]sx?$/;
const TS_FILE_RE = /\.[cm]?tsx?$/;

/** Resolve changed/companion test files and changed TypeScript source files inside the CoW tree. */
export function collectCowVerificationTargets(
  cowDir: string,
  changes: CowChanges,
  explicitTestFiles: readonly string[] = [],
): { readonly testFiles: readonly string[]; readonly tsFiles: readonly string[] } {
  const changedAll = [...changes.added, ...changes.modified];
  const tests = new Set<string>();
  const validRel = (f: string) =>
    typeof f === 'string' && f.length > 0 && !f.startsWith('/') && !f.split('/').includes('..') && existsSync(join(cowDir, f));

  for (const f of explicitTestFiles) {
    if (TEST_FILE_RE.test(f) && validRel(f)) tests.add(f);
  }
  for (const f of changedAll) {
    if (TEST_FILE_RE.test(f) && validRel(f)) {
      tests.add(f);
      continue;
    }
    if (TS_FILE_RE.test(f) && !f.endsWith('.d.ts')) {
      const stem = f.replace(/\.[cm]?tsx?$/, '');
      const base = stem.split('/').pop()!;
      const stripped = stem.replace(/^src\//, '');
      for (const candidate of [
        `${stem}.test.ts`,
        `${stem}.sim.test.ts`,
        `test/${stripped}.test.ts`,
        `test/${base}.test.ts`,
      ]) {
        if (validRel(candidate)) tests.add(candidate);
      }
    }
  }
  const tsFiles = changedAll.filter(f => TS_FILE_RE.test(f) && !f.endsWith('.d.ts') && validRel(f));
  return { testFiles: [...tests].sort(), tsFiles: [...new Set(tsFiles)].sort() };
}

export interface CommandResult {
  readonly ok: boolean;
  readonly command: string;
  readonly exitCode: number | null;
  readonly output: string;
}

function runBoundedProcess(
  program: string,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal,
  timeoutMs: number,
  maxOutputChars = 16_000,
): Promise<{ exitCode: number | null; output: string }> {
  return new Promise((accept, reject) => {
    signal.throwIfAborted();
    const child = spawn(program, [...args], {
      cwd: resolve(cwd),
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let timedOut = false;
    const kill = () => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { /* already exited */ }
    };
    // Bound child verification so a stuck command cannot hold a capsule indefinitely.
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    const onAbort = () => kill();
    signal.addEventListener('abort', onAbort, { once: true });
    let output = '';
    const append = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-maxOutputChars); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', err => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
      else if (timedOut) accept({ exitCode: null, output: `${output}\n[timeout after ${timeoutMs}ms]`.trim() });
      else accept({ exitCode: code, output });
    });
  });
}

export async function runChangedBunTests(
  cowDir: string,
  testFiles: readonly string[],
  signal: AbortSignal,
  timeoutMs = 120_000,
): Promise<CommandResult> {
  if (!testFiles.length) return { ok: true, command: 'bun test (0 changed test files)', exitCode: 0, output: '' };
  const args = ['test', ...testFiles.map(f => `./${f}`)];
  const res = await runBoundedProcess('bun', args, cowDir, signal, timeoutMs);
  return { ok: res.exitCode === 0, command: `bun ${args.join(' ')}`, exitCode: res.exitCode, output: res.output };
}

function resolveTypechecker(cowDir: string): { readonly bin: string; readonly name: 'tsgo' | 'tsc' } {
  const localTsgo = join(cowDir, 'node_modules/@typescript/native-preview/bin/tsgo');
  if (existsSync(localTsgo)) return { bin: localTsgo, name: 'tsgo' };
  const localTsc = join(cowDir, 'node_modules/typescript/bin/tsc');
  if (existsSync(localTsc)) return { bin: localTsc, name: 'tsc' };
  return { bin: require.resolve('typescript/bin/tsc'), name: 'tsc' };
}

function collectDependentTsFiles(cowDir: string, tsFiles: readonly string[]): string[] {
  const stems = new Set<string>();
  for (const f of tsFiles) {
    const noExt = f.replace(/\.[cm]?tsx?$/, '');
    const parts = noExt.split('/');
    const base = parts.pop();
    if (base) stems.add(base);
    if (base === 'index' && parts.length > 0) stems.add(parts[parts.length - 1]!);
  }
  if (stems.size === 0) return [...tsFiles];

  const all = new Set<string>(tsFiles);
  const visit = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir)) {
      if (IGNORED_DIRS.has(name)) continue;
      if (!prefix && (name === '.elanous' || name === 'artifacts')) continue;
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        visit(full, rel);
      } else if (st.isFile() && TS_FILE_RE.test(rel) && !rel.endsWith('.d.ts') && !all.has(rel)) {
        const text = readFileSync(full, 'utf8');
        for (const stem of stems) {
          if (text.includes(stem)) {
            all.add(rel);
            break;
          }
        }
      }
    }
  };
  visit(cowDir, '');
  return [...all].sort();
}

export async function runChangedTypecheck(
  cowDir: string,
  tsFiles: readonly string[],
  signal: AbortSignal,
  timeoutMs = 120_000,
): Promise<CommandResult> {
  if (!tsFiles.length) return { ok: true, command: 'tsc (0 changed .ts files)', exitCode: 0, output: '' };
  const checker = resolveTypechecker(cowDir);
  const targetFiles = collectDependentTsFiles(cowDir, tsFiles);
  const scratchDir = mkdtempSync(join(tmpdir(), 'cow-tsc-'));
  const cfgPath = join(scratchDir, 'tsconfig.json');
  const rootConfig = join(cowDir, 'tsconfig.json');
  const hasNodeModules = existsSync(join(cowDir, 'node_modules'));
  const config: Record<string, unknown> = {
    ...(existsSync(rootConfig) ? { extends: rootConfig } : {}),
    compilerOptions: {
      ...(existsSync(rootConfig) ? {} : {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        strict: true,
        skipLibCheck: true,
        esModuleInterop: true,
      }),
      ...(hasNodeModules ? {
        typeRoots: [join(cowDir, 'node_modules/@types'), join(cowDir, 'node_modules')],
      } : {}),
      noEmit: true,
    },
    include: [],
    files: targetFiles.map(f => join(cowDir, f)),
  };
  writeFileSync(cfgPath, JSON.stringify(config, null, 2));
  try {
    const args = [checker.bin, '--noEmit', '-p', cfgPath];
    const res = await runBoundedProcess('bun', args, cowDir, signal, timeoutMs);
    const ok = res.exitCode === 0;
    return {
      ok,
      command: `${checker.name} --noEmit (${tsFiles.join(', ')})`,
      exitCode: res.exitCode,
      output: res.output,
    };
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

export interface TestSlotWaitInfo {
  readonly inFlight: number;
  readonly allowedSlots: number;
  readonly testPeakMb: number;
  readonly usableRamMb: number;
}

export interface TestSlotGate {
  acquire(options: {
    readonly testPeakMb: number;
    readonly osReserveMb: number;
    readonly measureHost: () => BatchHost;
    readonly maxWaitMs: number;
    readonly pollMs: number;
    readonly signal: AbortSignal;
    readonly onWait?: (info: TestSlotWaitInfo) => void;
  }): Promise<() => void>;
}

export function hostUsableRamMb(host: BatchHost, osReserveMb: number): number {
  return Math.max(0, host.totalRamMb === null ? host.freeRamMb - osReserveMb : Math.min(host.totalRamMb - osReserveMb, host.freeRamMb));
}

/** Coordinates concurrent L2b test runs against the host's test-peak RAM policy. */
export function createTestSlotGate(now: () => number = Date.now): TestSlotGate {
  let inFlight = 0;
  const waiters = new Set<() => void>();
  const wakeAll = () => {
    for (const wake of [...waiters]) wake();
  };

  return {
    async acquire({ testPeakMb, osReserveMb, measureHost, maxWaitMs, pollMs, signal, onWait }) {
      const deadline = now() + Math.max(0, maxWaitMs);
      let notified = false;
      for (;;) {
        signal.throwIfAborted();
        const usableRamMb = hostUsableRamMb(measureHost(), osReserveMb);
        const allowedSlots = testPeakMb > 0 ? Math.floor(usableRamMb / testPeakMb) : Infinity;
        if (inFlight < allowedSlots) {
          inFlight += 1;
          let released = false;
          return () => {
            if (released) return;
            released = true;
            inFlight = Math.max(0, inFlight - 1);
            wakeAll();
          };
        }
        if (!notified) {
          notified = true;
          onWait?.({ inFlight, allowedSlots, testPeakMb, usableRamMb });
        }
        if (now() >= deadline) {
          throw new Error(`test-slot-timeout: test peak (${testPeakMb} MiB) over policy (usable ${Math.round(usableRamMb)} MiB, inFlight ${inFlight})`);
        }
        const waitMs = Math.max(1, Math.min(pollMs, deadline - now()));
        await new Promise<void>((resolveWait, rejectWait) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            waiters.delete(finish);
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            resolveWait();
          };
          const onAbort = () => {
            if (done) return;
            done = true;
            waiters.delete(finish);
            clearTimeout(timer);
            rejectWait(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
          };
          // Recheck available test capacity or the deadline even without a release event.
          const timer = setTimeout(finish, waitMs);
          waiters.add(finish);
          signal.addEventListener('abort', onAbort, { once: true });
        });
      }
    },
  };
}

export interface PlumbingCommitResult {
  readonly branch: string;
  readonly commit: string;
  readonly tree: string;
  readonly changedFiles: readonly string[];
}

/** Commit CoW tree changes directly to a git branch via plumbing without a checkout/worktree. */
export function commitCowPlumbing(input: {
  readonly repo: string;
  readonly baseSha: string;
  readonly branch: string;
  readonly cowDir: string;
  readonly changes: CowChanges;
  readonly message: string;
  readonly expectedBranchSha?: string | null;
  readonly onBeforeUpdateRef?: () => void;
}): PlumbingCommitResult {
  const scratch = mkdtempSync(join(tmpdir(), 'cow-index-'));
  const indexFile = join(scratch, 'index');
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: indexFile };
  const execGit = (args: readonly string[], stdin?: string): string =>
    execFileSync('git', ['-C', input.repo, ...args], {
      encoding: 'utf8',
      ...(stdin !== undefined ? { input: stdin } : {}),
      env,
      stdio: [stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });

  try {
    const changes = committableChanges(input.repo, input.cowDir, input.changes);
    const refName = `refs/heads/${input.branch}`;
    let existingSha: string | null = null;
    try {
      const resolved = execGit(['rev-parse', '--verify', '--quiet', refName]).trim();
      if (resolved) existingSha = resolved;
    } catch {
      existingSha = null;
    }
    if (input.expectedBranchSha !== undefined) {
      if (input.expectedBranchSha === null && existingSha !== null) {
        throw new Error(`cow-branch-conflict: ${refName} already exists at ${existingSha}`);
      }
      if (typeof input.expectedBranchSha === 'string' && existingSha !== input.expectedBranchSha) {
        throw new Error(`cow-branch-conflict: ${refName} is at ${existingSha ?? 'missing'}, expected ${input.expectedBranchSha}`);
      }
    } else if (existingSha !== null && existingSha !== input.baseSha) {
      throw new Error(`cow-branch-conflict: ${refName} already exists at ${existingSha} (base ${input.baseSha})`);
    }

    execGit(['read-tree', existingSha ?? input.baseSha]);
    for (const rel of [...changes.added, ...changes.modified]) {
      const full = join(input.cowDir, rel);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        const target = readlinkSync(full);
        const blob = execGit(['hash-object', '-w', '--stdin'], target).trim();
        execGit(['update-index', '--add', '--cacheinfo', `120000,${blob},${rel}`]);
      } else {
        const mode = (st.mode & 0o111) ? '100755' : '100644';
        const blob = execGit(['hash-object', '-w', '--', full]).trim();
        execGit(['update-index', '--add', '--cacheinfo', `${mode},${blob},${rel}`]);
      }
    }
    for (const rel of changes.deleted) {
      execGit(['update-index', '--force-remove', '--', rel]);
    }
    const tree = execGit(['write-tree']).trim();
    const parentSha = existingSha ?? input.baseSha;
    const commit = execGit([
      '-c', 'user.name=elanous-capsule',
      '-c', 'user.email=capsule@elanous.invalid',
      '-c', 'commit.gpgsign=false',
      'commit-tree', tree, '-p', parentSha, '-m', input.message,
    ]).trim();
    input.onBeforeUpdateRef?.();
    execGit(['update-ref', refName, commit, existingSha ?? '0'.repeat(40)]);
    return {
      branch: input.branch,
      commit,
      tree,
      changedFiles: [...changes.added, ...changes.modified, ...changes.deleted],
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
