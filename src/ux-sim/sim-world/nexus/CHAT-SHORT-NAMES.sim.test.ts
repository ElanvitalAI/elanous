import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './CHAT-SHORT-NAMES.js';
import type { SimWorldScenarioContext } from '../types.js';

test('a conversation gets a short name after its first answer, once, and never over a name a person gave', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'chat-names-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'CHAT-SHORT-NAMES', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
