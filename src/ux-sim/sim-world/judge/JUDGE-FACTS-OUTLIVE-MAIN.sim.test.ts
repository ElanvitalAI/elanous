import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './JUDGE-FACTS-OUTLIVE-MAIN.js';

// 출처: #58463 — a small repository and some git calls; a ceiling for slow gate hosts
const TIMEOUT_MS = 60_000;

test('JUDGE-FACTS-OUTLIVE-MAIN: saved facts of landed PRs stay good while main moves', async () => {
  const root = mkdtempSync(join(tmpdir(), 'facts-outlive-'));
  try {
    const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
    for (const scenario of simWorldScenarios) {
      expect(await scenario.run({ world: 'judge', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: root, random: () => 0,
        device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder })).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, TIMEOUT_MS);
