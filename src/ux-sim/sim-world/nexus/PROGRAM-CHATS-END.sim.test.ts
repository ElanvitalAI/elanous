import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './PROGRAM-CHATS-END.js';
import type { SimWorldScenarioContext } from '../types.js';

test('program calls leave no chat after their days and never take a chat of the person along', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'program-chats-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'PROGRAM-CHATS-END', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
