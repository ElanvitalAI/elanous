import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GIT-REF-HYGIENE-NARROW.js';

test('the scene checks the preview, the way back, the batch and the restoration', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'git-narrow-scene-'));
  const events: Array<{ name: string; data: any }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as never);
    expect(result).toEqual({ ok: true });
    expect(events.find(event => event.name === 'git-ref-hygiene.result')?.data).toMatchObject({ deleted: 500, restored: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
