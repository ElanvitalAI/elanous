import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { dlopen, FFIType } from 'bun:ffi';

/** flock(2) through bun:ffi — the kernel drops the lock when its holder exits, so there is no stale lock to reclaim
 *  and no reclaim race. The lock file itself is never deleted (unlinking a flock file would split later lockers). */
const LOCK_EX = 2, LOCK_NB = 4; // POSIX flock operation constants
let flockCall: ((fd: number, op: number) => number) | undefined;
function flock(fd: number, op: number): number {
  if (!flockCall) {
    const names = process.platform === 'darwin' ? ['libc.dylib'] : ['libc.so.6', `libc.musl-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}.so.1`];
    let lastError: unknown;
    for (const name of names) {
      try {
        const lib = dlopen(name, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
        flockCall = (descriptor, operation) => lib.symbols.flock(descriptor, operation) as number;
        break;
      } catch (error) { lastError = error; }
    }
    if (!flockCall) throw new Error(`flock unavailable (${names.join(', ')}): ${String(lastError)}`);
  }
  return flockCall(fd, op);
}

export function tryAdvisoryFileLock(path: string): ((() => void) & { fd: number }) | null {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, 'a', 0o600);
  try {
    if (flock(fd, LOCK_EX | LOCK_NB) !== 0) { closeSync(fd); return null; }
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  let released = false;
  return Object.assign(() => { if (!released) { released = true; closeSync(fd); } }, { fd });
}
