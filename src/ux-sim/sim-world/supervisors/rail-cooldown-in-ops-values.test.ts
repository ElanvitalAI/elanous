import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rail-cooldown-in-ops-values.js';
import type { SimWorldScenarioContext } from '../types.js';

test('rail emit reports cooldown and the next tick reads the changed ops value', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-cooldown-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
