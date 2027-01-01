import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WIN-RECEIPT-NO-RESULT-LOOP.js';

test('no-result and lock checks execute before the missing coverage is reported', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'win-receipt-scene-'));
  const events: string[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'WIN-RECEIPT-NO-RESULT-LOOP', seed: 1,
      engine: 'graph', universeRoot, recorder: { event: (kind: string) => events.push(kind) },
      random: () => 0.5, readProduct: (path: string) => readFileSync(path, 'utf8'), device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result.ok).toBe(false);
    expect(events).toEqual(['locked-start', 'no-result-attempts', 'multiple-attempts', 'interrupted-lock', 'single-guest-failure', 'guest-after-pause', 'old-landed-pr']);
    expect(JSON.stringify(result)).toContain('HQ load brake');
    expect(JSON.stringify(result)).toContain('missing-coverage');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
