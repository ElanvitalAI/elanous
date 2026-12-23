import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { acquireLockAsync } from '../../storage/file-lock.js';

export function actionKey(kind: string, input: unknown): string {
  const json = JSON.stringify(input, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
  return `${kind}-${createHash('sha256').update(json).digest('hex')}`;
}

/** Serialize a local effect and its receipt across runGraph processes sharing the same state. */
export async function withActionReceipt<T>(
  path: string,
  replay: (receipt: unknown) => T | undefined,
  execute: (commit: (receipt: unknown) => void) => Promise<T>,
): Promise<T> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = await acquireLockAsync(`${path}.lock`, { breakDeadHolder: true });
  try {
    let stored: unknown;
    try { stored = JSON.parse(readFileSync(path, 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const previous = replay(stored);
    if (previous !== undefined) return previous;
    return await execute(receipt => {
      if (!lock.stillHeld()) throw new Error('action receipt lock lost');
      const temp = `${path}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temp, JSON.stringify(receipt), { flag: 'wx', mode: 0o600, flush: true });
        renameSync(temp, path);
      } finally { rmSync(temp, { force: true }); }
    });
  } finally { lock.release(); }
}
