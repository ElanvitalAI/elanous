import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './CHATS-DRAFT-FOLLOWS.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) test(`words begun on one device stand in the box of the next one (seed ${seed})`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'draft-follows-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'CHATS-DRAFT-FOLLOWS', engine: 'graph', seed } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
