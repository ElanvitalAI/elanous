import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './AGENT-PATTERNS-HANDOFF-AND-VERIFY.js';

test('fleet/AGENT-PATTERNS-HANDOFF-AND-VERIFY at two seeds', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'patterns-'));
  try {
    for (const seed of [1, 7]) {
      const ctx = { world: 'fleet', scenarioId: 'AGENT-PATTERNS-HANDOFF-AND-VERIFY', seed, engine: 'fleet', universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
