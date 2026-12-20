import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the SimKit scene graph/COEVO-WEAVE-RECIPE-GRAPH is green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'coevo-weave-recipe-'));
  try {
    const result = await runSimKit({
      ref: 'graph/COEVO-WEAVE-RECIPE-GRAPH', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['COEVO-WEAVE-RECIPE-GRAPH']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
