import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { dlopen, FFIType, ptr } from 'bun:ffi';

/** The narrow Win32 boundary; a played kernel may be supplied by a simulation. */
export interface WindowsLockKernel {
  create(path: string): { handle: bigint } | { error: number };
  close(handle: bigint): void;
}
export type AdvisoryLockOptions = { platform: 'win32'; kernel: WindowsLockKernel };
let windowsKernel: WindowsLockKernel | undefined;
function realWindowsKernel(): WindowsLockKernel {
  if (windowsKernel) return windowsKernel;
  const lib = dlopen('kernel32.dll', {
    CreateFileW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.i64 },
    GetLastError: { args: [], returns: FFIType.u32 },
    CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
  });
  return (windowsKernel = {
    create(path) {
      const name = Buffer.from(`${resolve(path)}\0`, 'utf16le');
      const handle = lib.symbols.CreateFileW(ptr(name), 0xc0000000, 0, null, 4, 0x80, null) as bigint; // GENERIC_READ | GENERIC_WRITE, OPEN_ALWAYS
      return handle === -1n ? { error: lib.symbols.GetLastError() as number } : { handle };
    },
    close(handle) { if (!lib.symbols.CloseHandle(handle)) throw new Error(`CloseHandle failed (${lib.symbols.GetLastError()})`); },
  });
}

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

export function tryAdvisoryFileLock(path: string, options?: AdvisoryLockOptions): ((() => void) & { fd: number }) | null {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, 'a', 0o600);
  let unlock: () => void = () => {};
  try {
    if (options?.platform === 'win32' || process.platform === 'win32') {
      const kernel = options?.kernel ?? realWindowsKernel();
      const result = kernel.create(`${path}.winlock`);
      if ('error' in result) {
        if (result.error === 32 || result.error === 33) { closeSync(fd); return null; }
        throw new Error(`CreateFileW failed (${result.error})`);
      }
      unlock = () => kernel.close(result.handle);
    } else if (flock(fd, LOCK_EX | LOCK_NB) !== 0) { closeSync(fd); return null; }
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  let released = false;
  return Object.assign(() => { if (!released) { released = true; try { unlock(); } finally { closeSync(fd); } } }, { fd });
}
