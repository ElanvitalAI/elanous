import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { runDspAssignPairingFailBudgetScene, simWorldScenarios } from './dsp-assign-pairing-fail-budget.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const fresh = () => { const d = mkdtempSync(join(tmpdir(), 'dsp-pair-sim-')); dirs.push(d); return d; };

test('dsp/DSP-ASSIGN-PAIRING-FAIL budget-defer precedes hand lease across simWorldScenarios', async () => {
  const root = fresh();
  const direct = await runDspAssignPairingFailBudgetScene(root, 1);
  expect(direct).toEqual({ ok: true, actedCount: 1, deferredCount: 2 });

  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    world: 'dsp',
    scenarioId: 'DSP-ASSIGN-PAIRING-FAIL',
    seed: 2,
    engine: 'legacy',
    universeRoot: fresh(),
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5,
    device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map(s => s.id)).toEqual(['DSP-ASSIGN-PAIRING-FAIL']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.some(e => e.kind === 'dsp.assign-pairing-fail.budget')).toBe(true);
});
