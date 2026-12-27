import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-PROOF-BY-A-BROKEN-PART.js';

test('green-grid/GREEN-PROOF-BY-A-BROKEN-PART proves a reachable broken product line', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-proof-broken-part-')); // not-policy: isolated scene universe
  try {
    const ctx = { world: 'green-grid', scenarioId: 'GREEN-PROOF-BY-A-BROKEN-PART', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 600_000); // not-policy: proof scene includes disposable checkout and two reader turns
