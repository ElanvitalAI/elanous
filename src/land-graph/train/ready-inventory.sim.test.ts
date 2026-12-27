import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/rebuild-pr-59058-proof.js';

test('ready inventory boundaries through the supervisor proof', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'ready-inventory-'));
  const modes: string[] = [];
  try {
    const ctx = { universeRoot, recorder: { event(name: string, data: { mode: string }) {
      if (name === 'inventory-check') modes.push(data.mode);
    } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(modes).toEqual(['fresh', 'stale', 'unread', 'expires']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
