import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './DECISION-NO-IS-FREE.js';
import type { SimWorldScenarioContext } from '../types.js';

test('a named refusal is free from a phone, a yes to what cannot be undone is not', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'decision-no-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'DECISION-NO-IS-FREE', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
