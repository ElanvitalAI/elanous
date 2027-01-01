import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { observedDiff, simWorldFailure, simWorldScenarios } from './goal-post-land-core-58518-proof.js';
import type { SimWorldScenarioContext } from '../types.js';
import type { SimWorldScenarioOutcome } from '../types.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('POST-LAND-CORE-58518 proof runs both registered scenes through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-post-land-58518-'));
  tempDirs.push(parent);
  const refs = [
    'land/GOAL-POST-LAND-CORE-58518-PROOF',
    'land/POST-LAND-CORE-58518-REST-U1',
  ] as const;
  const receipts = [];
  for (const ref of refs) {
    const result = await runSimKit({
      ref,
      seeds: [1, 2],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
    receipts.push(result.receipt.scenes);
  }
  expect(receipts).toEqual([
    ['GOAL-POST-LAND-CORE-58518-PROOF'],
    ['POST-LAND-CORE-58518-REST-U1'],
  ]);
}, 120_000);

test('POST-LAND-CORE-58518 runs nested scenes with an event-only caller', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-58518-recorder-'));
  tempDirs.push(root);
  const events: string[] = [];
  const ctx = { universeRoot: root, recorder: { event(name: string) { events.push(name); } } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toContain('mail-proof');
}, 120_000);

test('POST-LAND-CORE-58518 keeps an unserializable failure diff visible', () => {
  expect(observedDiff(undefined)).toBe('undefined');
});

test('POST-LAND-CORE-58518 keeps the reason separate from the observed diff', () => {
  expect(simWorldFailure('missing counts must hold', '{"state":"front"}')).toEqual({
    ok: false,
    reason: 'missing counts must hold',
    diff: '{"state":"front"}',
  });
});

test('POST-LAND-CORE-58518 empty diagnostics still produce a failure outcome', () => {
  expect(simWorldFailure('', '')).toEqual({ ok: false, reason: '', diff: '' });
});

test('POST-LAND-CORE-58518 failure outcomes satisfy the scenario contract', () => {
  const outcome: SimWorldScenarioOutcome = simWorldFailure('reported scene missing: TEST', 'reported scene missing: TEST');
  expect(outcome).toEqual({
    ok: false,
    reason: 'reported scene missing: TEST',
    diff: 'reported scene missing: TEST',
  });
});
