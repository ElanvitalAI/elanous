import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from '../ops/fu-recovery-ff80e299e95fedb61554-10.js';

test('pending fleet probes do not trigger RECOVERY and completed failures still do', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-health-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('independent recovery scenarios keep their retry evidence and ledger isolated', async () => {
  const roots = [mkdtempSync(join(tmpdir(), 'fleet-health-a-')), mkdtempSync(join(tmpdir(), 'fleet-health-b-'))];
  try {
    const results = await Promise.all(roots.map(universeRoot => simWorldScenarios[0]!.run(
      { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext,
    )));
    expect(results).toEqual([{ ok: true }, { ok: true }]);
  } finally { for (const root of roots) rmSync(root, { recursive: true, force: true }); }
}, 60_000);
