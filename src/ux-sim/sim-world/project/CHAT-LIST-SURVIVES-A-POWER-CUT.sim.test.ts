import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './CHAT-LIST-SURVIVES-A-POWER-CUT.js';

test('CHAT-LIST-SURVIVES-A-POWER-CUT scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'chat-list-scene-'));
  const events: unknown[] = [];
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never)).toEqual({ ok: true });
    expect(events).toHaveLength(8);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
