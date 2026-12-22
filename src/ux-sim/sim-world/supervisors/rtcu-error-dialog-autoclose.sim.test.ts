import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rtcu-error-dialog-autoclose.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';

test('RTCU-ERROR-DIALOG-AUTOCLOSE at the live native host entry', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === simWorldScenarios[0]!.id)).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-dialog-'));
  const events: unknown[] = [];
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1,
      recorder: { event: (_: string, data: unknown) => events.push(data) },
    } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(events).toHaveLength(9);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);
