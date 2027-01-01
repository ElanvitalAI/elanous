import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './OUTSIDE-CALLER-ONLY-LOOKS.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'outside-caller-'));
  try {
    expect(await scene.run({ universeRoot, world: 'desktop', scenarioId: scene.id, engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
