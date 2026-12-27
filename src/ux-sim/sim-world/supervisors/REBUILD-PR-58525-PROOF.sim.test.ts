import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REBUILD-PR-58525-PROOF.js';

test('DSP line supervisor proof executes each boundary', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rebuild-58525-'));
  const events: string[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: simWorldScenarios[0]!.id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: { id?: string }) => { if (kind === 'fleet-line-proof.boundary') events.push(data.id!); } },
      random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(11);
    expect(events).toContain('DSP-LINE-STALE-FRONT-EXPIRES');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
