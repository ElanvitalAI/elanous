import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-type-check-room.js';

test('type checks of one server go one after another', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-room-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true }); } // not-policy: one fixture seed
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000); // not-policy: four small programs
