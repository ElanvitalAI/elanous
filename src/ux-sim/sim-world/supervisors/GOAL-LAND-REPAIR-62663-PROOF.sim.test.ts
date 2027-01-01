import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-62663-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('native mission proof runs both real driver scenarios', async () => {
  const events: string[] = [];
  const ctx = { recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['mission.native', 'mission.native']);
}, 60_000);

test('native mission proof is registered in the supervisors world', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62663-kernel-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-62663', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-62663-PROOF', seed: 1, engine: 'legacy', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass']]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
