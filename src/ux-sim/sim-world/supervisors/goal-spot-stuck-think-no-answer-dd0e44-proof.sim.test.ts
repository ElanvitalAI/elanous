import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { relayUrlWriteScript } from '../../../res-graphs/spot-workers.js';
import { runGuest, simWorldScenarios } from './goal-spot-stuck-think-no-answer-dd0e44-proof.js';

test('supervisors/GOAL-SPOT-STUCK-THINK-NO-ANSWER-DD0E44-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-think-'));
  try {
    const ctx = { recorder: { event() {} }, universeRoot } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);

test('guest receives the explicit provenance for its isolated state directory', () => {
  const result = runGuest('/tmp/spot-guest', 'printf "%s\\n%s" "$ELANOUS_STATE_DIR" "$ELANOUS_STATE_DIR_SOURCE"');
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('/tmp/spot-guest/.elanous\nexplicit');
});

test('relay URL writer refuses an empty address', () => {
  expect(() => relayUrlWriteScript('')).toThrow('relay URL is required');
});
