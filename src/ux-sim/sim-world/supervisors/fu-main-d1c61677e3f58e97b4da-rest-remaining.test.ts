import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './fu-main-d1c61677e3f58e97b4da-rest-remaining.js';

test('scene exercises the real webhook entry in an isolated universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'webhook-scene-'));
  const events: unknown[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([{ name: 'webhook-one-door.checked', data: { refused: 2, directCalls: 1 } }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
