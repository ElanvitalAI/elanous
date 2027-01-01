import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('harvest proof requires a receivable handoff', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'harvest-proof-'));
  try {
    const scene = simWorldScenarios.find(s => s.id === 'GOAL-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR-PROOF')!;
    const checks: Record<string, unknown>[] = [];
    const ctx = { universeRoot, scenarioId: scene.id, recorder: { event: (_kind: string, data: { checks?: Record<string, unknown> }) => { if (data.checks) checks.push(data.checks); } } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
    expect(checks.at(-1)?.handoff).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
