import { closeSync, fsyncSync, openSync } from 'node:fs';
import { dirname } from 'node:path';

interface DirectorySyncDeps {
  platform?: NodeJS.Platform;
  open?: typeof openSync;
  fsync?: typeof fsyncSync;
  flags?: number;
}

// FlushFileBuffers requires write access. Reopen without creating or truncating the file.
export function openForFlush(path: string, deps: Pick<DirectorySyncDeps, 'platform' | 'open'> = {}): number {
  return (deps.open ?? openSync)(path, (deps.platform ?? process.platform) === 'win32' ? 'r+' : 'r');
}

// Windows rejects directory flushes with EPERM. File flushes remain the writer's responsibility.
export function syncDirectoryFd(fd: number, deps: DirectorySyncDeps = {}): void {
  if ((deps.platform ?? process.platform) !== 'win32') (deps.fsync ?? fsyncSync)(fd);
}

export function syncDirectory(dir: string, deps: DirectorySyncDeps = {}): void {
  if ((deps.platform ?? process.platform) === 'win32') return;
  const fd = (deps.open ?? openSync)(dir, deps.flags ?? 'r');
  try { syncDirectoryFd(fd, deps); } finally { closeSync(fd); }
}

export function syncParentDirectory(path: string, deps: DirectorySyncDeps = {}): void {
  syncDirectory(dirname(path), deps);
}
