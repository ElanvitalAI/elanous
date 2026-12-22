import { closeSync, openSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

// flock follows the directory inode, including across a rename. No heartbeat,
// stale PID cleanup or inherited child descriptor is needed.
export function directoryLease(path: string, exclusive: boolean): (() => void) | null {
  if (process.platform === 'win32') return null;
  const { dlopen, FFIType } = require('bun:ffi') as typeof import('bun:ffi');
  const lib = dlopen(process.platform === 'darwin' ? 'libSystem.B.dylib' : 'libc.so.6',
    { flock: { args: [FFIType.int, FFIType.int], returns: FFIType.int } });
  const fd = openSync(path, 'r');
  try {
    if (lib.symbols.flock(fd, (exclusive ? 2 : 1) | 4) === 0) return () => closeSync(fd);
    closeSync(fd);
    return null;
  } finally { lib.close(); }
}

export function pinInstalledEntry(bin: string) {
  const dir = resolve(bin, '../../..');
  if (process.platform === 'win32' || basename(dirname(dir)) !== 'versions') return;
  const release = directoryLease(dir, false);
  if (!release) throw Error('Installed version is being retired. Retry through current.');
  process.once('exit', release);
}
