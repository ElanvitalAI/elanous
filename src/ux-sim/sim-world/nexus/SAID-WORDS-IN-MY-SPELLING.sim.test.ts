import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SAID-WORDS-IN-MY-SPELLING.js';

test.each([1, 2, 3])('spoken spellings scene seed %i', async seed => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'said-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'SAID-WORDS-IN-MY-SPELLING', engine: 'graph', seed } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
