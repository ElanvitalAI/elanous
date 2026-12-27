import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the broll and approval graph scene is green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'weave-broll-approval-'));
  try {
    const result = await runSimKit({
      ref: 'graph/WEAVE-TESTS-BROLL-AND-APPROVAL', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['WEAVE-TESTS-BROLL-AND-APPROVAL']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
