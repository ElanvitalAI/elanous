import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './pr-40171-function-coverage.js';

test('PR-40171-FUNCTION-COVERAGE done-when scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-pr-40171-'));
  const events = new Map<string, unknown>();
  const ctx = {
    world: 'supervisors', scenarioId: 'PR-40171-FUNCTION-COVERAGE', seed: 1, engine: 'legacy',
    universeRoot: root, random: () => 0.5, recorder: { event: (name: string, payload: unknown) => events.set(name, payload) },
  } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.get('pr-40171-coverage')).toEqual({
      hqCommands: ['msg', 'work', 'release', 'fed', 'steward'],
      refused: ['claim', 'force claim', 'set owner', 'assign'],
      audits: 4,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
