import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-66368-proof.js';

test('main and PR undo shipment paths both work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-66368-'));
  try {
    const recorder = { event: () => {} };
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, recorder } as never)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
