import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('the worker mesh door follows synthetic ledger updates on both SimKit engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-mesh-policy-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'machine-infra', packRoot, only: 'WORKER-HOST-SSH-MESH-4', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/machine-infra.json'), expectBaseFile: null, runDir: root,
    });
    expect(result.rows).toMatchObject([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
