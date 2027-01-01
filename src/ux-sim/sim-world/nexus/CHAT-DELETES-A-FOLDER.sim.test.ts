import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './CHAT-DELETES-A-FOLDER.js';
import type { SimWorldScenarioContext } from '../types.js';

test("a folder is deleted after a question that says what goes, with what git does not have yet", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'deletes-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'CHAT-DELETES-A-FOLDER', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
