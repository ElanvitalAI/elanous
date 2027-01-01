import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as runs } from './POWERSHELL-TOOL-IN-CHAT.js';
import { simWorldScenarios as asks } from './WIN-POWERSHELL-TOOL-ASKS-LIKE-BASH.js';
import { simWorldScenarios as stays } from './POWERSHELL-SESSION-STAYS.js';
import { simWorldScenarios as picks } from './POWERSHELL-PICKS-51-WHEN-NEEDED.js';

for (const scene of [...runs, ...asks, ...stays, ...picks]) test(scene.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'powershell-scene-'));
  try {
    expect(await scene.run({ universeRoot, world: 'desktop', scenarioId: scene.id, engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
