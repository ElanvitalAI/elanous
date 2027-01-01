import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/fleet/elan-ask-run-e5ca5ed7-5d99-4f4e-b893-cce3ec8f3afc-rest-open.js';

const scene = simWorldScenarios[0]!;

test('employment contract comparison scene runs its C1-C3 proof for every fleet seed and repeated run', async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const universeRoot = mkdtempSync(join(tmpdir(), `employment-contract-comparison-${seed}-`));
    try {
      for (const _run of [1, 2]) {
        const result = await scene.run({
          universeRoot,
          seed,
          recorder: { event() {} },
        } as never);
        expect(result).toEqual({ ok: true });
      }
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
});
