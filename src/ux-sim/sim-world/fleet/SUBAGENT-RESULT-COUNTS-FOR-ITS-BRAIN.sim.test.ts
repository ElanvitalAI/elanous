import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SUBAGENT-RESULT-COUNTS-FOR-ITS-BRAIN.js';

test('fleet/SUBAGENT-RESULT-COUNTS-FOR-ITS-BRAIN passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/SUBAGENT-RESULT-COUNTS-FOR-ITS-BRAIN.yaml'), 'utf8')).toContain('id: SUBAGENT-RESULT-COUNTS-FOR-ITS-BRAIN');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/SUBAGENT-RESULT-COUNTS-FOR-ITS-BRAIN.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/SUBAGENT-RESULT-COUNTS-FOR-ITS-BRAIN']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-counts-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'SUBAGENT-RESULT-COUNTS-FOR-ITS-BRAIN', seed: 1, engine: 'fleet', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
