import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './CHATS-LAST-CHAT-OPENS.js';
import type { SimWorldScenarioContext } from '../types.js';

test("from the start the last chat opens, on any device", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'last-chat-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'CHATS-LAST-CHAT-OPENS', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
