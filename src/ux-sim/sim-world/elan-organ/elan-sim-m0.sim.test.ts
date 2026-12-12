import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './elan-sim-m0.js';
import type { SimWorldScenarioContext } from '../types.js';

test('ELAN-SIM-M0 checks registered BRD scenes and real CLI exit codes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'elan-sim-m0-test-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = { universeRoot, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ kind: 'elan-sim.checked', data: { schema: 'elan-sim-receipt@1', passingRows: [3, 4, 3], actions: 1, wrongRc: 1, unsupportedRc: 2 } }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
