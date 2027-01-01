import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REBUILD-PR-50134-PROOF.js';

test('REBUILD-PR-50134-PROOF', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rebuild-pr-50134-'));
  try {
    const events: unknown[] = [];
    await simWorldScenarios[0]!.run({
      universeRoot: dir,
      seed: 1,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as never);
    if (events.length !== 1) throw new Error('expected one recorded proof event');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
