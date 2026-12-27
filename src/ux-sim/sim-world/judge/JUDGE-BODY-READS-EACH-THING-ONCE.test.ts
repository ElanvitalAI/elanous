import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './JUDGE-BODY-READS-EACH-THING-ONCE.js';
import type { SimWorldScenarioContext } from '../types.js';

test('forty cells share unchanged sources; changes are seen before signing', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'judge-round-scene-'));
  try {
    const ctx = { universeRoot, world: 'judge', scenarioId: 'JUDGE-BODY-READS-EACH-THING-ONCE', engine: 'graph', seed: 1,
      recorder: { event: () => undefined, step: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
