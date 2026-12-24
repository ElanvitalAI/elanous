import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the SimKit scene graph/WEAVE-FROM-OLD-FORM is green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'weave-old-'));
  try {
    const result = await runSimKit({
      ref: 'graph/WEAVE-FROM-OLD-FORM', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['WEAVE-FROM-OLD-FORM']);
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
