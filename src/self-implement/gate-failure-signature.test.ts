import { expect, test } from 'bun:test';
import { failedCheck, gateFailureReceipt, gateFailureReceiptLines } from './gate-failure-signature.js';
import type { SelfImplementGateResult } from './orchestrator.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/goal-case-repair-f3166b73-20259-1-proof.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

const failure = (file: string, name: string, diagnostic = 'error: expect(received).toBe(expected)') =>
  ({ file, name, diagnostic, attribution: 'introduced' as const, baselinePresence: 'present' as const });
const gate = (failures: ReturnType<typeof failure>[]): SelfImplementGateResult => ({
  passed: false, testStepExecuted: true, baselineFailures: failures,
  reflectGateFacts: { introduced: failures.length, preexisting: 0, unknown: 0 },
});

test('introduced failures produce the same receipt regardless of order and diagnostic paths', () => {
  const a = failure('src/a.test.ts', 'src/a.test.ts > A', 'error: expect(/tmp/run-1)');
  const b = failure('src/b.test.ts', 'src/b.test.ts > B', 'error: expect(/tmp/run-2)');
  const first = gateFailureReceipt(gate([a, b]));
  const second = gateFailureReceipt(gate([b, a]));
  expect(first).toEqual(second);
  expect(first?.signature).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(gateFailureReceiptLines(first!)).toEqual([
    `GATE_FAILURE_SIGNATURE=${first!.signature}`,
    `GATE_FAILURE_TESTS=${JSON.stringify(first!.tests)}`,
  ]);
});

test('changed test identity changes the signature', () => {
  expect(gateFailureReceipt(gate([failure('src/a.test.ts', 'A')]))?.signature)
    .not.toBe(gateFailureReceipt(gate([failure('src/a.test.ts', 'B')]))?.signature);
});

test('summary-only, unmeasured, unknown and timeout failures stay unsigned', () => {
  const measured = gate([failure('src/a.test.ts', 'A')]);
  expect(gateFailureReceipt({ ...measured, baselineFailures: undefined })).toBeNull();
  expect(gateFailureReceipt({ ...measured, testStepExecuted: false })).toBeNull();
  expect(gateFailureReceipt({ ...measured, reflectGateFacts: { introduced: 1, preexisting: 0, unknown: 1 } })).toBeNull();
  expect(gateFailureReceipt(gate([failure('src/a.test.ts', 'A', 'test timed out')]))).toBeNull();
  expect(gateFailureReceipt({ ...measured, reflectGateFacts: { introduced: 2, preexisting: 0, unknown: 0 } })).toBeNull();
});

test('A-FAILURE-SAYS-WHAT-FAILED: the new failure is named with its error line, an old one of main is not', () => {
  const f = (name: string, attribution: string, diagnostic: string) => ({ name, file: 'src/a.test.ts', attribution, diagnostic, baselinePresence: 'present' }) as never;
  expect(failedCheck({ passed: false, baselineFailures: [f('old', 'preexisting', 'error: old'), f('new', 'introduced', 'some words\n\x1b[31merror: expected 1\x1b[0m\nmore'), f('else', 'unknown', '')] }))
    .toBe('src/a.test.ts > new — error: expected 1 (and 1 more)');
  expect(failedCheck({ passed: false, log: 'step\nsrc/a.ts(3,1): error TS2322: no\n' })).toBe('the gate — src/a.ts(3,1): error TS2322: no');
  expect(failedCheck({ passed: true, log: 'error' })).toBeNull();
  expect(failedCheck({ passed: false, log: 'gate failed', baselineFailures: [f('old', 'preexisting', 'error: old')] })).toBe('preexisting: src/a.test.ts > old — error: old');
});

test('a failed gate without a recognized diagnostic explicitly says detail is unavailable', () => {
  expect(failedCheck({ passed: false, log: 'step terminated unexpectedly' })).toBe('gate failure detail unavailable');
  expect(failedCheck({ passed: true, log: 'step terminated unexpectedly' })).toBeNull();
});

test('baseline sentinel and terminal diagnostics coexist through the product runner', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64963-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const baseline = simWorldScenarios.find(scene => scene.id === 'GOAL-LAND-REPAIR-64963-PROOF');
    const original = simWorldScenarios.find(scene => scene.id === 'GOAL-CASE-REPAIR-F3166B73-20259-1-PROOF');
    expect(baseline).toBeDefined();
    expect(original).toBeDefined();
    expect(await baseline!.run(ctx)).toEqual({ ok: true });
    expect(await original!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
