import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Compiler } from '../../src/kit/tsc-radius/index.js';
import { pidAlive } from '../../src/kit/tsc-radius/live.js';

export type Judge = { compiler: Compiler; script: string };

export function git(cwd: string, args: string[]): string {
  const env = { ...process.env }; delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_COMMON_DIR;
  return execFileSync('git', args, { cwd, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

export const compilerLabel = (c: Compiler) => (c.name === 'tsgo' ? `tsgo-${c.version}` : 'tsc');

/** Single-flight O_EXCL lock with a wait; a lock whose holder pid is gone is broken. */
export function withFileLock<T>(path: string, waitSec: number, body: () => T): T | { lockTimeout: true } {
  const deadline = Date.now() + waitSec * 1000;
  for (;;) {
    try { closeSync(openSync(path, 'wx')); writeFileSync(path, String(process.pid)); break; }
    catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
      try { const holder = Number(readFileSync(path, 'utf8').trim()); if (holder > 0 && !pidAlive(holder)) unlinkSync(path); } catch { /* raced */ }
      if (Date.now() >= deadline) return { lockTimeout: true };
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
  }
  try { return body(); } finally { try { unlinkSync(path); } catch { /* gone */ } }
}
