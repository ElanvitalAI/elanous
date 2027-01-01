import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAppWorkList } from './work-list.js';
import { processNextWorkItem } from './worker.js';

test('rejects missing scope before opening a queue', () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-scope-'));
  try {
    const dbPath = join(dir, 'work.db');
    expect(() => openAppWorkList({ dbPath, appSlug: 'app' })).toThrow('invalid ownerId or appSlug');
    expect(() => openAppWorkList({ dbPath, ownerId: 'owner' })).toThrow('invalid ownerId or appSlug');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('worker evaluates its clock when claiming and recording failures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-clock-'));
  const list = openAppWorkList({ dbPath: join(dir, 'work.db'), ownerId: 'owner', appSlug: 'app' });
  try {
    // source: #65452
    list.enqueue('send', {}, { maxAttempts: 1 });
    let clock = 100;
    const result = await processNextWorkItem(list, 'worker', () => {
      clock = 200;
      throw new Error('offline');
    }, { now: () => clock });
    expect(result.status).toBe('failed');
    expect(list.listFailed()[0]?.claimedAt).toBeNull();
    expect(list.listFailed()[0]?.failedAt).toBe(200);
    expect(list.listFailed()[0]?.lastError).toBe('offline');
  } finally { list.close(); rmSync(dir, { recursive: true, force: true }); }
});
