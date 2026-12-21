import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the SimKit scene desktop/COEVO-DEMO-REHEARSAL-CHAIN is green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'coevo-demo-'));
  try {
    const result = await runSimKit({
      ref: 'desktop/COEVO-DEMO-REHEARSAL-CHAIN', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['COEVO-DEMO-REHEARSAL-CHAIN']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
