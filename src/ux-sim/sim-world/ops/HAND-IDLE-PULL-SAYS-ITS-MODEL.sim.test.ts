import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './HAND-IDLE-PULL-SAYS-ITS-MODEL.js';

test('HAND-IDLE-PULL-SAYS-ITS-MODEL through the headquarters door', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hand-idle-universe-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
