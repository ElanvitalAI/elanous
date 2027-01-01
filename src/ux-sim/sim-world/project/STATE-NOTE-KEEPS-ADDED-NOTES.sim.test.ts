import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './STATE-NOTE-KEEPS-ADDED-NOTES.js';

test('STATE-NOTE-KEEPS-ADDED-NOTES scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'state-notes-scene-'));
  const events: unknown[] = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events).toHaveLength(2);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
