import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './FU-MAIN-40038E28FDD5D2579862-REST-OPEN.js';

test('request follow-up scene runs the shipped post and timer path', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'msg-follow-up-scene-'));
  try {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'request-follow-up', data: { watchers: 2, firstExpired: true, launches: 2 } });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
