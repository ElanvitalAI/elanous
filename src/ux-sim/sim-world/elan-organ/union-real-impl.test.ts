import { test, expect } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
test('union real entry preserves remote CODE and publishes once', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-scene-'));
  try {
    const packRoot = join(parent, 'worlds');
    const id = 'GOAL-M5-UNION-REAL-IMPL-RUN-V3-PROOF';
    for (const kind of ['packs', 'expect']) {
      const dir = join(packRoot, kind, 'elan-organ');
      mkdirSync(dir, { recursive: true });
      const filename = `${id}.${kind === 'packs' ? 'yaml' : 'json'}`;
      copyFileSync(join(import.meta.dir, '../../worlds', kind, 'elan-organ', filename), join(dir, filename));
    }
    const result = await runSimKit({ ref: 'elan-organ/GOAL-M5-UNION-REAL-IMPL-RUN-V3-PROOF', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      packRoot, publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
