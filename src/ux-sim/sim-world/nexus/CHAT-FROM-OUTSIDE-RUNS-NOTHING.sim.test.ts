import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './CHAT-FROM-OUTSIDE-RUNS-NOTHING.js';
import type { SimWorldScenarioContext } from '../types.js';

test('a chat through the outside door runs no command, writes no file and starts nothing', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hq-chat-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'CHAT-FROM-OUTSIDE-RUNS-NOTHING', engine: 'graph', seed: 1, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
