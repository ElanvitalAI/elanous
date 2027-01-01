import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('Design home documents door, seeds 1 through 3', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-docs-door-'));
  dirs.push(parent);
  const result = await runSimKit({ ref: 'design/DOCS-DOOR-ON-DESIGN-HOME', seeds: [1, 2, 3], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['DOCS-DOOR-ON-DESIGN-HOME']);
});
