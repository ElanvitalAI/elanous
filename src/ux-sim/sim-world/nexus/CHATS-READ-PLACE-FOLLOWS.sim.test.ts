import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './CHATS-READ-PLACE-FOLLOWS.js';
import type { SimWorldScenarioContext } from '../types.js';

test("a chat opens where the person stopped, or at the first message not seen", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'read-place-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'CHATS-READ-PLACE-FOLLOWS', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
