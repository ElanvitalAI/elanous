import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { runGitCommand } from '../../git-fs/runner.js';
import { defaultResolveBusyPaths, matchesBusyEntry } from '../reap/hygiene.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';
import { ensureHandWorkspace, handWorkspacePaths, loadHandWorkspacePolicy, type HandRootOpts, type LayoutKey } from './index.js';

export interface HandMigrationInput extends HandRootOpts {
  readonly source: string;
  readonly seat: string;
  readonly destination: LayoutKey;
  /** Apply only after the seat has drained and new work is paused. */
  readonly drained?: boolean;
}

export interface HandMigrationResult {
  readonly source: string;
  readonly target: string;
  readonly outcome: 'planned' | 'deferred' | 'moved';
  readonly reason?: string;
}

const inside = (path: string, root: string) => path.startsWith(root + sep);
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

function checkDirectories(root: string, path: string): void {
  for (let dir = path; dir === root || inside(dir, root); dir = dirname(dir)) {
    const entry = stat(dir);
    if (entry && !entry.isDirectory()) throw new Error(`Expected a real directory at ${dir}`);
  }
}

function checkNestedGit(path: string): void {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.name === '.git') throw new Error(`Migrate the Git checkout separately at ${path}`);
    if (entry.isDirectory()) checkNestedGit(join(path, entry.name));
  }
}

function git(cwd: string, args: string[]): string {
  const r = runGitCommand(cwd, args, { timeout: 20_000 });
  if (r.status !== 0) throw new Error(r.stderr.trim() || `Git failed in ${cwd} (${r.errorCode ?? r.status})`);
  return r.stdout;
}

export function migrateHandWorkspace(input: HandMigrationInput, busyPaths = defaultResolveBusyPaths): HandMigrationResult {
  const homeDir = input.homeDir ?? homedir();
  const hqRoot = input.hqRoot ?? join(homeDir, DEFAULT_SEAT_STATE_SEGMENTS[0]!);
  const policy = input.policy ?? loadHandWorkspacePolicy();
  const opts = { ...input, homeDir, hqRoot, policy };
  const paths = handWorkspacePaths(input.seat, opts);
  if (!isAbsolute(input.source)) throw new Error('Source must be an absolute path');
  const source = resolve(input.source);
  const boundary = [...policy.legacyRoots.map((r) => resolve(hqRoot, r)), resolve(homeDir, 'source')]
    .find((r) => inside(source, r));
  if (!boundary || source === paths.root || inside(source, paths.root) || inside(paths.root, source)) {
    throw new Error('Source must be an entry under a legacy workspace root');
  }
  const destination = { work: paths.workDir, tmp: paths.tmpDir, logs: paths.logsDir, worktrees: paths.worktreesDir }[input.destination];
  if (!destination) throw new Error('Invalid destination layout');
  const target = join(destination, basename(source));
  checkDirectories(boundary, dirname(source));
  checkDirectories(paths.root, destination);
  const marker = stat(join(paths.seatDir, policy.marker));
  if (marker && !marker.isFile()) throw new Error('Workspace marker must be a regular file');
  const entry = stat(source);
  if (!entry || (!entry.isDirectory() && !entry.isFile())) throw new Error('Source must be a regular file or directory');
  if (stat(target)) throw new Error(`Destination already exists at ${target}`);
  const result = { source, target };
  if (!input.drained) return { ...result, outcome: 'planned' };
  const canonical = realpathSync(source);
  if (busyPaths().some((entry) => matchesBusyEntry(source, entry) || matchesBusyEntry(canonical, entry))) {
    return { ...result, outcome: 'deferred', reason: 'A running process uses the source' };
  }

  const dotGit = entry.isDirectory() ? stat(join(source, '.git')) : undefined;
  let common: string | undefined;
  if (dotGit) {
    if (git(source, ['status', '--porcelain']).trim()) {
      return { ...result, outcome: 'deferred', reason: 'The Git checkout has uncommitted changes' };
    }
    common = git(source, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
    if (dotGit.isDirectory()) {
      if (relative(realpathSync(join(source, '.git')), common) ||
          git(source, ['worktree', 'list', '--porcelain']).split('\n').filter((line) => line.startsWith('worktree ')).length !== 1) {
        throw new Error('The standalone checkout has external Git metadata or linked worktrees');
      }
      common = undefined;
    } else if (!dotGit.isFile()) {
      throw new Error('Unsupported Git metadata');
    }
  } else if (entry.isDirectory()) {
    checkNestedGit(source);
  }

  ensureHandWorkspace({ ...opts, kind: 'harness' });
  checkDirectories(paths.root, destination);
  if (!stat(join(paths.seatDir, policy.marker))?.isFile()) throw new Error('Workspace registration could not be written');
  const lock = join(paths.root, `.migration-${createHash('sha256').update(target).digest('hex')}`);
  mkdirSync(lock);
  try {
    if (stat(target)) throw new Error(`Destination already exists at ${target}`);
    const current = stat(source);
    if (current?.dev !== entry.dev || current.ino !== entry.ino) throw new Error('Source changed during migration');
    if (common) git(common, ['worktree', 'move', '--', canonical, target]);
    else renameSync(source, target);
  } finally {
    rmdirSync(lock);
  }

  // Retire empty legacy wrappers. A nonempty or shared parent is left in place.
  for (let dir = dirname(source); inside(dir, boundary); dir = dirname(dir)) {
    try { rmdirSync(dir); } catch { break; }
  }
  return { ...result, outcome: 'moved' };
}
