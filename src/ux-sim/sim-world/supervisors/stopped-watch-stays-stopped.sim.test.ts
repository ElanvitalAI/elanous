import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const scene = 'STOPPED-WATCH-STAYS-STOPPED';

test('a watch stopped during a read is neither read again nor told about', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'stopped-watch-'));
  try {
    const result = await runSimKit({
      ref: `supervisors/${scene}`, seeds: [1], isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null,
    });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual([scene]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
