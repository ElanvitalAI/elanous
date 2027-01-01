import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './CHAT-LIST-ONLY-MINE.js';
import type { SimWorldScenarioContext } from '../types.js';

test("a list of chats holds only the person's own, under names they know", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'chat-list-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'CHAT-LIST-ONLY-MINE', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
