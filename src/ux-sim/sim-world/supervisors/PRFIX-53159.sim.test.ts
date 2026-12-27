import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './PRFIX-53159.js';

test('resident lookup observes the current generation while the old generation drains', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'prfix-53159-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => {} } } as never);
    expect(result).toMatchObject({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
