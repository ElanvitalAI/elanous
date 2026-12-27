import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, writeSync, type Stats } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { effectiveInstanceRoot, userHomeDir } from '../instance/resolve.js';

export function loopCronLogPath(id: string, stateRoot = effectiveInstanceRoot()): string {
  if (!stateRoot.trim() || !isAbsolute(stateRoot) || /[\r\n%\0]/.test(stateRoot)) throw new Error('invalid loop cron stateRoot');
  return join(stateRoot, 'loop-logs', `elanous-loop-${id.replace(/[^\w.-]/g, '_')}.log`);
}

/** A loop log target that is a symlink, a non-regular object, foreign-owned, or writable beyond the owner.
 *  Registration-time string checks cannot guarantee where cron later writes, so every open goes through here. */
export class LoopLogTargetError extends Error {
  constructor(reason: string) {
    super(`unsafe loop log target: ${reason}`);
    this.name = 'LoopLogTargetError';
  }
}

// Group/world write bits: loop cron logs are single-user files; anything broader is a planted target.
const LOOP_LOG_GROUP_WRITE_MASK = 0o022;
// O_NOFOLLOW refuses to open a symlinked leaf; O_NONBLOCK keeps a planted FIFO from blocking the open.
const LOOP_LOG_OPEN_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function assertOwnedByCurrentUser(stats: Stats, what: string): void {
  const euid = process.geteuid?.() ?? -1;
  if (stats.uid !== euid) throw new LoopLogTargetError(`${what} is owned by uid ${stats.uid}, not the current user (euid ${euid})`);
}

function assertOwnerOnlyWritable(stats: Stats, what: string): void {
  if (stats.mode & LOOP_LOG_GROUP_WRITE_MASK) throw new LoopLogTargetError(`${what} is writable by group/others (mode 0${stats.mode.toString(8)})`);
}

function assertSafeDirectory(path: string, stats: Stats): void {
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new LoopLogTargetError(`${path} is not a real directory`);
  assertOwnedByCurrentUser(stats, path);
  assertOwnerOnlyWritable(stats, path);
}

/** Reject a leaf that exists but is not a plain owner-only file (symlink, FIFO, socket, …). */
function assertSafeExistingLogFile(path: string, stats: Stats): void {
  if (stats.isSymbolicLink() || !stats.isFile()) throw new LoopLogTargetError(`${path} is a ${stats.isSymbolicLink() ? 'symlink' : 'non-regular object'}, not a regular log file`);
  assertOwnedByCurrentUser(stats, path);
  assertOwnerOnlyWritable(stats, path);
}

/** Create `loop-logs` under an owned state root, resolving an owned root alias before checking its target. */
export function ensureLoopLogsDir(stateRoot: string): string {
  // A trailing slash would make lstat follow the root link before we can check its owner.
  stateRoot = join(stateRoot, '.');
  const rootStats = lstatSync(stateRoot, { throwIfNoEntry: false });
  if (rootStats?.isSymbolicLink()) {
    assertOwnedByCurrentUser(rootStats, stateRoot);
    stateRoot = realpathSync(stateRoot);
    assertSafeDirectory(stateRoot, lstatSync(stateRoot));
    const home = realpathSync(userHomeDir());
    const fromHome = relative(home, stateRoot);
    if (fromHome === '..' || fromHome.startsWith(`..${sep}`) || isAbsolute(fromHome)) {
      throw new LoopLogTargetError(`${stateRoot} is outside the current user's home`);
    }
  } else if (rootStats) {
    assertSafeDirectory(stateRoot, rootStats);
  }

  const dir = join(stateRoot, 'loop-logs');
  const dirStats = lstatSync(dir, { throwIfNoEntry: false });
  if (dirStats) assertSafeDirectory(dir, dirStats);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertSafeDirectory(dir, lstatSync(dir)); // what we actually have now — mkdir follows a symlink planted mid-call
  return dir;
}

/** Fail-closed validation of an already-existing log leaf (registration barrier). No-op when the log does not exist yet. */
export function guardLoopLogFile(logPath: string): void {
  let stats: Stats;
  try { stats = lstatSync(logPath); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  assertSafeExistingLogFile(logPath, stats);
}

/** Open a loop log for append with an open-time barrier: the parent must be a real owned directory,
 *  the leaf must not be a symlink (O_NOFOLLOW), and what the fd points at must be an owner-only regular file. */
export function openLoopLogFile(logPath: string): number {
  assertSafeDirectory(dirname(logPath), lstatSync(dirname(logPath)));
  guardLoopLogFile(logPath);
  const fd = openSync(logPath, LOOP_LOG_OPEN_FLAGS, 0o644);
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) throw new LoopLogTargetError(`${logPath} resolved to a non-regular object`);
    assertOwnedByCurrentUser(stats, logPath);
    assertOwnerOnlyWritable(stats, logPath);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** Append one chunk to a loop's cron log through the open-time barrier. Returns the log path. */
export function appendLoopLog(id: string, text: string, stateRoot = effectiveInstanceRoot()): string {
  const logPath = loopCronLogPath(id, stateRoot);
  const dir = ensureLoopLogsDir(stateRoot);
  const fd = openLoopLogFile(join(dir, basename(logPath)));
  try { writeSync(fd, text); } finally { closeSync(fd); }
  return logPath;
}
