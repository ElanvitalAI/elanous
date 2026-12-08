import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT as packRoot } from '../world-registry.js';

test('ELAN-CHILD-USES-TREE-ELN proves both launches use the parent tree', async () => {
  const scenario = 'ELAN-CHILD-USES-TREE-ELN';
  const runDir = mkdtempSync(join(tmpdir(), 'sim-tree-eln-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'fleet', engine: 'legacy', seed: 1, only: scenario, runDir, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), expectBaseFile: null,
    });
    expect(rows).toMatchObject([{ scenario, actual: 'pass', verdict: 'pass' }]);
    const events = readFileSync(join(runDir, scenario, 'events.jsonl'), 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'child-harness.tree-eln.done-when',
      data: { direct: true, nested: true },
    }));
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
