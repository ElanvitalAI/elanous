import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './INDIVIDUAL-RED-RELEASED-BY-LATER-GREEN.js';

test('later GREEN releases an individual red once, with all holds preserved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'individual-red-release-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: () => {} } } as never);
    expect([result.ok, (result as { diff?: string }).diff ?? '']).toEqual([true, '']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
