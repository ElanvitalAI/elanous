import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('one waiting goal keeps no server', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'one-waiting-goal-'));
  try {
    const result = await runSimKit({ ref: 'fleet/ONE-WAITING-GOAL-KEEPS-NO-SERVER', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
