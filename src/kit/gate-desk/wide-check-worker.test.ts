import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWideCheckWorker } from './wide-check-worker.js';

test('an empty ledger completes in the real after-work worker', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wide-worker-'));
  try {
    await runWideCheckWorker({ stateRoot: root, repo: root, checkedMain: 'a'.repeat(40), run: { rc: 0, out: 'GREEN' }, now: Date.now() });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an already stopped worker does not start after-work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wide-worker-stop-'));
  const stop = new AbortController();
  stop.abort();
  try {
    await expect(runWideCheckWorker({ stateRoot: root, repo: root, checkedMain: 'a'.repeat(40), run: { rc: 0, out: 'GREEN' }, now: Date.now() }, stop.signal)).resolves.toBeUndefined();
    expect(existsSync(join(root, 'land-rail'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
