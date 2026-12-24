import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-IMMUNE-FU-RECOVERY-BACKLOG-SWEEP-LIFECYCLE.js';

test('ops/GREEN-IMMUNE-FU-RECOVERY-BACKLOG-SWEEP-LIFECYCLE', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-recovery-life-'));
  try {
    const ctx = { world: 'ops', scenarioId: 'GREEN-IMMUNE-FU-RECOVERY-BACKLOG-SWEEP-LIFECYCLE', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
