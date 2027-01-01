import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('graph/ELEVEN-OLD-GRAPHS-CARRIED with two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'eleven-old-'));
  try {
    const result = await runSimKit({ ref: 'graph/ELEVEN-OLD-GRAPHS-CARRIED', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
