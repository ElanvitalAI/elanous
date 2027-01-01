import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-64431-proof.js';

test('the phone shows localized studio names alongside address actions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64431-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root } as never)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
