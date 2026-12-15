import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from './simkit/run.js';
import { policy } from './sim-world/supervisors/release-append-push-timeout.js';

test('pr land and release append recover a publish-window repair', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'release-append-push-timeout-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/release-append-push-timeout', seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(result.receipt.runs.map(({ verdicts, firstDiff }) => ({ verdicts, firstDiff }))).toEqual([
      { verdicts: { legacy: 'pass', graph: 'pass' }, firstDiff: null },
    ]);
    expect(result.receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, policy.testTimeoutMs);
