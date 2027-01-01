import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-small-wording-and-overlaps-c1.js';

test('desktop wording scene returns the promised scenario outcome', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-wording-contract-'));
  try {
    const result = simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => {} } } as never);
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
