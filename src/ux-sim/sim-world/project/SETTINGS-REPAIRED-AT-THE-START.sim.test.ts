import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './SETTINGS-REPAIRED-AT-THE-START.js';

test('SETTINGS-REPAIRED-AT-THE-START scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'settings-start-'));
  const events: unknown[] = [];
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
