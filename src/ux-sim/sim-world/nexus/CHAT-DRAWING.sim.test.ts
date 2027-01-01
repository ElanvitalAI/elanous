import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './CHAT-DRAWING.js';
import type { SimWorldScenarioContext } from '../types.js';

test("a drawing waits in the message box and leaves only when it is sent", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'chat-drawing-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'CHAT-DRAWING', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
