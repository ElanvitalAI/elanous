import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REBUILD-PR-50052-PROOF.js';

const ID = 'REBUILD-PR-50052-PROOF';

test(`${ID} binds resident no-decisions to the supervisor door`, async () => {
  const scene = simWorldScenarios.find(s => s.id === ID);
  expect(scene).toBeDefined();
  const universeRoot = mkdtempSync(join(tmpdir(), 'rebuild-pr-50052-'));
  try {
    await expect(scene!.run({ universeRoot, seed: 1, recorder: { event: () => {} } } as never)).resolves.toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
