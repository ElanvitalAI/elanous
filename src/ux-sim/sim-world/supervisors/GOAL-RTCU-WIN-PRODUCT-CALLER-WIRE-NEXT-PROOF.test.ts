import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-RTCU-WIN-PRODUCT-CALLER-WIRE-NEXT-PROOF.js';

test('only the successful Windows drive emits a run ID', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'win-caller-'));
  try {
    const ids: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, engine: 'graph',
      recorder: { event(name: string, data: { runId: unknown }) {
        if (name === 'windows.drive.receipt') ids.push(data.runId);
      } } } as never);
    expect(result).toEqual({ ok: true });
    expect(ids).toEqual([expect.stringMatching(/^[a-f0-9-]{36}$/)]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
