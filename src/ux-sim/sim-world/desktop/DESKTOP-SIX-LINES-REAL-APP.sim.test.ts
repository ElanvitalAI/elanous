import { resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SixLinesProbe } from './DESKTOP-SIX-LINES-REAL-APP.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './DESKTOP-SIX-LINES-REAL-APP.js';

test('DESKTOP-SIX-LINES-REAL-APP: six measured lines per system, a missing line blocks ready, a machine-less system is shown as «못 잼»', async () => {
  const events = new Map<string, SixLinesProbe>();
  const scenario = simWorldScenarios[0]!;
  const recorder = {
    event(name: string, data: SixLinesProbe) { events.set(name, data); },
  } as SimWorldScenarioContext['recorder'];
  const universeRoot = mkdtempSync(join(tmpdir(), 'six-lines-test-'));
  try {
    expect(await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1,
      universeRoot, random: () => 0, device: () => { throw new Error('Unexpected device access'); }, readProduct: productReader(resolve(import.meta.dir, "../../../.."), recorder, new Set()), recorder,
    })).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }

  const out = events.get('release.rehearsal.six-lines')!;
  // Phase A — a machine-less system is shown, never hidden: 12 «못 잼 (no-machine)» cells.
  expect(out.emptyMissing).toBe(12);
  expect(out.emptyNoMachine).toBe(true);
  expect(out.emptyRendered).toHaveLength(3);
  for (const row of out.emptyRendered.slice(1)) expect((row.match(/못 잼/g) ?? []).length).toBe(6);
  // Phase B — mac measured build+sign only: its other four lines and all six windows lines still block.
  expect(out.partialMissing).toBe(10);
  expect(out.partialMacLines).toEqual(['build', 'sign']);
  expect(out.partialWindowsNoMachine).toBe(true);
  expect(out.partialReady).toBe(false);
  // Phase C — every line measured on both apps: ready.
  expect(out.fullMissing).toBe(0);
  expect(out.fullReady).toBe(true);
  for (const row of out.fullRendered.slice(1)) expect((row.match(/measured/g) ?? []).length).toBe(6);
  // A stale receipt from another release is invalid, not a measurement.
  expect(out.staleBuildCause).toBe('invalid-receipt');
  // Rehearsal-graph steps earn receipts only when done with exit 0 (windows/sign failed).
  expect(out.graphMeasured).toEqual(['mac/build', 'mac/sign', 'windows/build']);
  // The readiness gate starts at 0.4.26.
  expect(out.gate).toEqual({ '0.4.25': false, '0.4.26': true, '0.4.27': true });
});
