import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, interruptAttempt, parseJobKinds, submit } from './index.js';

test('interruption preserves only a readable receipt belonging to the current attempt', () => {
  const root = mkdtempSync(join(tmpdir(), 'interrupted-receipt-'));
  try {
    const kinds = parseJobKinds(readFileSync(new URL('../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
    const store = fileDeskStore(root, () => 1000);
    const deps = { nowMs: 1000, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 42,
      room: (lane: string) => lane === 'pregate' ? [{ host: 'spot1', free: 2 }] : [], registryHosts: () => new Set(['spot1']) };
    for (const [i, kind] of ['current', 'stale', 'foreign', 'broken', 'empty', 'missing'].entries()) {
      const job = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: String(100 + i), head: 'a'.repeat(40) } }, 0).job;
      dispatchOnce(store, kinds, deps);
      const running = store.read(job.key)!;
      const dir = join(root, 'receipts', job.key); mkdirSync(dir, { recursive: true });
      const receipt = join(dir, 'receipt.json');
      if (kind !== 'missing') writeFileSync(receipt, kind === 'broken' ? '{' : kind === 'empty' ? '' : JSON.stringify({ key: kind === 'foreign' ? 'other' : job.key, kind: job.kind, attempt: kind === 'stale' ? 2 : 1 }));
      interruptAttempt(store, running, deps);
      interruptAttempt(store, running, deps);
      const partial = JSON.parse(readFileSync(join(dir, '1.partial.json'), 'utf8')) as { receiptPath?: string };
      expect([store.read(job.key)?.status, store.read(job.key)?.attempt]).toEqual(['queued', 2]);
      expect(existsSync(join(dir, 'interrupted-1.json'))).toBe(kind === 'current');
      expect(partial.receiptPath !== undefined).toBe(kind === 'current');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
