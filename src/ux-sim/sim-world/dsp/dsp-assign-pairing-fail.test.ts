import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDspAssignPairingFailBudgetScene } from '../loop-agent/dsp-assign-pairing-fail-budget.js';
import { simWorldScenarios } from './dsp-assign-pairing-fail.js';
import type { SimWorldScenarioContext } from '../types.js';

test('pairing and budget scenes retain their distinct verdicts', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'dsp-pairing-assets-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = { universeRoot, recorder: { step() {}, event(kind: string, data: unknown) { events.push({ kind, data }); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.find(event => event.kind === 'pairing.tick')?.data).toEqual({ paired: ['HAND-A', 'HAND-B'], deferred: 2 });
    for (const seed of [1, 2, 3]) {
      expect(await runDspAssignPairingFailBudgetScene(universeRoot, seed)).toEqual({ ok: true, actedCount: 1, deferredCount: 2 });
    }
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);
