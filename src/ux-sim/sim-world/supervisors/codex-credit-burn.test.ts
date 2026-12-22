import { expect, test } from 'bun:test';
import { simWorldScenarios } from './codex-credit-burn.js';
import type { SimWorldScenarioContext } from '../types.js';
import baseline from '../../worlds/expect/supervisors/codex-credit-burn.json';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect((baseline.entries as Record<string, { expect: string }>)[`supervisors/${scene.id}`]?.expect).toBe('green');
  const events: unknown[] = [];
  const result = await scene.run({ recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext);
  expect(result).toMatchObject({ ok: true });
  expect(events.length).toBeGreaterThan(0);
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
test('registered aggregate proof runs through both SimKit engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'credit-kernel-'));
  try { const r = await runSimWorlds({ worldId: 'supervisors', runId: 'credit-proof', expectBaseFile: null, only: 'GOAL-CODEX-CREDIT-BURN-ALERT-AND-PAD-ACCOUNT-ROTATION-PROOF', seed: 1, engine: 'both', stateRoot: root, isolate: 'inline' }); expect(r.ok).toBe(true); expect(r.counts.pass).toBe(2); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
