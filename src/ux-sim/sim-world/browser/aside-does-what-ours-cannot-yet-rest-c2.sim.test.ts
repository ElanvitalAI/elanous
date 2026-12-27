import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('browser/ASIDE-DOES-WHAT-OURS-CANNOT-YET-REST-C2 on two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'aside-c2-scene-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'browser/ASIDE-DOES-WHAT-OURS-CANNOT-YET-REST-C2',
      seeds: [1, 2],
      engine: 'graph',
      isolate: 'inline',
      parent,
      parallel: 1,
      publish: () => null,
      sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ verdict: receipt.verdict, why: receipt.why }).toEqual({ verdict: 'green', why: [] });
    expect(receipt.scenes).toEqual(['ASIDE-DOES-WHAT-OURS-CANNOT-YET-REST-C2']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 60000);
