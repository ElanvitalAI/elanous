import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WEAVE-RUNNER-WORDS-AND-ONE-READER.js';

test('graph/WEAVE-RUNNER-WORDS-AND-ONE-READER passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/graph/WEAVE-RUNNER-WORDS-AND-ONE-READER.yaml'), 'utf8')).toContain('id: WEAVE-RUNNER-WORDS-AND-ONE-READER');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/graph/WEAVE-RUNNER-WORDS-AND-ONE-READER.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['graph/WEAVE-RUNNER-WORDS-AND-ONE-READER']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(root, 'weave-reader-test-'));
  try {
    const ctx = { world: 'graph', scenarioId: 'WEAVE-RUNNER-WORDS-AND-ONE-READER', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
