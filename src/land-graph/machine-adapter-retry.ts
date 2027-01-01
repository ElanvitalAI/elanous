// Durable per-item adapter attempts. Reserve before the external process so a crash cannot erase an attempt.
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLock, landHome } from './land-graph.js';
import { policy, type Item } from './machine-bundles.js';
import { runnerPolicy } from './win-receipt-runner-policy.js';
import { machineRetryHandoff } from './machine-retry-handoff.js';

type Result = 'pass' | 'fail' | 'core';
type Row = { key: string; at: string; attempt: number; reason: string; result?: Result; handoff?: string; skip?: boolean };
export const adapterJournal = (root: string) => join(landHome(root), 'machine-adapter-attempts.jsonl');

export function measureAdapter(root: string, repo: string, topic: string, items: Item[], now: () => number, onExecutionFailure?: (item: Item) => void): Record<string, Result> {
  const unlock = acquireLock(root, now(), undefined, 'machine-adapter.lock');
  if (!unlock) return {};
  try {
    const p = runnerPolicy(), journal = adapterJournal(root), previous = new Map<string, Row>();
    let text: string;
    try { text = readFileSync(journal, 'utf8'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('Cannot read machine adapter journal'); text = ''; }
    for (const line of text.split('\n').filter(Boolean)) {
      const row = JSON.parse(line) as Row;
      if (!row.key || !Number.isSafeInteger(row.attempt) || !Number.isFinite(Date.parse(row.at))) throw Error('Invalid machine adapter journal row');
      // A program that was not there is no attempt: the checks it could not take begin at one when it comes.
      if (row.reason === 'adapter-missing') previous.delete(row.key);
      else if (!row.skip) previous.set(row.key, row);
    }
    const write = (row: Row) => appendFileSync(journal, JSON.stringify(row) + '\n', { mode: 0o600 });
    const results: Record<string, Result> = {};
    for (const item of items) {
      const last = previous.get(item.key), at = new Date(now()).toISOString();
      if (last?.result) { results[item.key] = last.result; continue; }
      if (last && last.attempt >= p.max_attempts) machineRetryHandoff(root, 'adapter', item.key, last.reason, p.handoff.en);
      if (last && (last.attempt >= p.max_attempts || now() - Date.parse(last.at) < p.backoff_sec * 1000)) {
        write({ ...last, at, reason: last.attempt >= p.max_attempts ? 'attempt-cap' : 'cooldown', skip: true });
        continue;
      }
      const attempt = (last?.attempt ?? 0) + 1;
      const reserved: Row = { key: item.key, at, attempt, reason: 'interrupted', ...(attempt >= p.max_attempts ? { handoff: p.handoff.en } : {}) };
      write(reserved);
      previous.set(item.key, reserved);
      const r = spawnSync(join(root, policy.adapter), [topic], { cwd: repo, input: JSON.stringify([item]),
        encoding: 'utf8', timeout: Math.max(1, Math.min(3600, Number(policy.timeout_sec) || 1)) * 1000 });
      const errorCode = r.error && 'code' in r.error ? r.error.code : undefined;
      let reason = errorCode === 'ETIMEDOUT' ? 'timeout' : errorCode === 'ENOENT' ? 'adapter-missing' : 'adapter-error';
      let result: Result | undefined;
      if (r.status === 0) {
        try {
          const data = JSON.parse(r.stdout);
          const value = data && typeof data === 'object' && !Array.isArray(data) ? data[item.key] : undefined;
          if (value === 'pass' || value === 'fail' || value === 'core') { result = value; reason = value; }
          else reason = 'no-result';
        } catch { reason = 'invalid-output'; }
      }
      const row: Row = { ...reserved, at: new Date(now()).toISOString(), reason, ...(result ? { result, handoff: undefined } : {}) };
      write(row);
      previous.set(item.key, row);
      if (r.status !== 0) onExecutionFailure?.(item);
      if (!result && attempt >= p.max_attempts) machineRetryHandoff(root, 'adapter', item.key, reason, p.handoff.en);
      if (result) results[item.key] = result;
    }
    return results;
  } finally { unlock(); }
}
