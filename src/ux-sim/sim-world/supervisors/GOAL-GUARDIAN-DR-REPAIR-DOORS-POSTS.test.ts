import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { createPostRecorder, simWorldScenarios } from './GOAL-GUARDIAN-DR-REPAIR-DOORS-PROOF.js';

test('every OP post is rejected regardless of key, but other recipients are allowed', () => {
  for (const key of ['guardian-board:one', 'fire:guardian:dr:one', 'other-key']) {
    const posts = createPostRecorder();
    posts.post(key, 'TC', 'ordinary mail');
    expect(() => posts.assertNoOpMail()).not.toThrow();
    posts.post(key, 'OP', 'unexpected mail');
    expect(() => posts.assertNoOpMail()).toThrow('no mail may be sent to OP');
  }
});

test('DR repair scene runs through the resident pulse', async () => {
  const scenario = simWorldScenarios[0]!;
  const universeRoot = mkdtempSync(join(tmpdir(), 'guardian-dr-proof-'));
  const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: scenario.id, engine: 'legacy', seed: 1 });
  const ctx: SimWorldScenarioContext = { universeRoot, world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1, random: () => 0.5, device() { throw new Error('No devices'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder };
  try { expect(await scenario.run(ctx)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
