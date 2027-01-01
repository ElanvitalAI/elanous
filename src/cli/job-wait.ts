import { readFileSync, watch } from 'node:fs';
import { join } from 'node:path';
import type { Job } from '../kit/gate-desk/index.js';

const terminal = new Set(['done', 'failed', 'lost', 'cancelled']);
const statuses = new Set(['queued', 'running', ...terminal]);

/** Read and validate one job without changing the ledger. */
export function readWaitJob(root: string, key: string): Job {
  if (!/^[A-Za-z0-9._-]+$/.test(key)) throw new Error('job wait: invalid or empty key');
  const row = JSON.parse(readFileSync(join(root, 'jobs', `${key}.json`), 'utf8')) as Job;
  if (!row || row.key !== key || !statuses.has(row.status)) throw new Error(`job wait: invalid record for ${key}`);
  return row;
}

/** Watch the jobs directory, not individual inodes: the desk publishes updates by rename. */
export function waitForJobs(root: string, keys: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<Job[] | null> {
  if (!keys.length || keys.some(key => !/^[A-Za-z0-9._-]+$/.test(key))) throw new Error('job wait: invalid or empty key');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 2_147_483_647) throw new Error('job wait: invalid timeout');
  const dir = join(root, 'jobs');
  return new Promise((resolve, reject) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watcher: ReturnType<typeof watch> | undefined;
    const abort = () => finish(undefined, null);
    const finish = (error?: unknown, rows?: Job[] | null) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      watcher?.close();
      if (error) reject(error); else resolve(rows ?? null);
    };
    const check = () => {
      try {
        const rows = keys.map(key => readWaitJob(root, key));
        if (rows.every(row => terminal.has(row.status))) finish(undefined, rows);
      } catch (error) { finish(error); }
    };
    try {
      if (signal?.aborted) { finish(undefined, null); return; }
      signal?.addEventListener('abort', abort, { once: true });
      watcher = watch(dir, check);
      watcher.on('error', finish);
      // Bound the wait when no terminal job update arrives.
      timer = setTimeout(() => finish(undefined, null), timeoutMs);
      check(); // subscribe before reading, so an atomic rename cannot be missed
    } catch (error) { finish(error); }
  });
}
