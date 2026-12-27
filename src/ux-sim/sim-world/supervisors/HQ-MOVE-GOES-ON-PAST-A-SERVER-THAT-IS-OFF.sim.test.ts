import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { runHqMovePastOffServer } from './HQ-MOVE-GOES-ON-PAST-A-SERVER-THAT-IS-OFF.js';

test('the HQ move goes on past a server that is off', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hq-move-off-'));
  try { expect(await runHqMovePastOffServer({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
