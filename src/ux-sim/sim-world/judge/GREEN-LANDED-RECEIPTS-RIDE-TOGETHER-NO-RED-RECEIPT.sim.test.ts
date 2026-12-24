import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-LANDED-RECEIPTS-RIDE-TOGETHER-NO-RED-RECEIPT.js';

test('judge/GREEN-LANDED-RECEIPTS-RIDE-TOGETHER-NO-RED-RECEIPT', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-riders-'));
  try {
    const ctx = { world: 'judge', scenarioId: 'GREEN-LANDED-RECEIPTS-RIDE-TOGETHER-NO-RED-RECEIPT', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
