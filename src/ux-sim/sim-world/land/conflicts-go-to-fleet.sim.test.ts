import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './conflicts-go-to-fleet.js';

test('land/CONFLICTS-GO-TO-FLEET', async () => {
  const root = mkdtempSync(join(tmpdir(), 'conflicts-go-')), s = simWorldScenarios[0]!;
  try {
    const at = { world: 'land', seed: 1, engine: 'legacy' as const };
    const ctx: SimWorldScenarioContext = { ...at, scenarioId: s.id, universeRoot: root, random: () => 0.5, device: () => { throw new Error('no devices'); },
      recorder: createSimWorldRecorder({ dir: join(root, 'rec'), scenario: s.id, ...at }), readProduct: () => { throw new Error('Unexpected product read'); } };
    expect(await s.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
