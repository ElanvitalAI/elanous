import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hqFenceDecision } from './hq.js';
import { fileLeaseStore, serializeLease } from './lease.js';

test('the current HQ skips both seat loops and trigger ticks while frozen', () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-freeze-'));
  try {
    const localPath = join(root, 'hq', 'local.json');
    const store = fileLeaseStore(join(root, 'arbiter', 'lease.json'), () => 100);
    store.cas(null, serializeLease({ holder: 'source', generation: 1, acquiredAt: 100, renewedAt: 100, ttlSeconds: 60 }));
    const deps = { localPath, hostPath: join(root, "host"), store, config: { hostName: 'source', arbiter: 'local' }, log: () => {} };
    mkdirSync(join(root, 'hq'));
    writeFileSync(join(root, 'hq', 'WRITE-FREEZE'), '');
    for (const role of ['seat-loop', 'cron'] as const) {
      expect(hqFenceDecision(role, deps)).toMatchObject({ run: false, reason: 'write-freeze' });
    }
    rmSync(join(root, 'hq', 'WRITE-FREEZE'));
    expect(hqFenceDecision('cron', deps)).toMatchObject({ run: true, reason: 'holder' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
