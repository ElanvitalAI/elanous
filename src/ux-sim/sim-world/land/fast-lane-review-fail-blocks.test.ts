import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './fast-lane-review-fail-blocks.js';
import type { SimWorldScenarioContext } from '../types.js';

test('fast lane boards without review but holds a same-head core failure', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fast-lane-review-'));
  const events: unknown[] = [];
  try {
    const ctx = { world: 'land', scenarioId: 'FAST-LANE-REVIEW-FAIL-BLOCKS', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (_name: string, data: unknown) => events.push(data) }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContainEqual({ before: 'board', after: 'held', reviewFail: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
