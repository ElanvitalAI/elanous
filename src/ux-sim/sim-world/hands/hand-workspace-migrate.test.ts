import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './hand-workspace-migrate.js';

test('workspace migration reaches the done criterion on both synthetic hosts', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-hand-migrate-'));
  const rows: unknown[] = [];
  try {
    const ctx = {
      universeRoot, seed: 1, recorder: { event(name: string, row: unknown) {
        if (name === 'hand-workspace-status') rows.push(row);
      } },
    } as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(rows).toEqual(['sim-1-0', 'sim-1-1'].map((host) => ({ host, outsideRoot: 0, unregistered: 0, exceptions: 0 })));
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
