import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './BROWSER-DIALOG-PARENT.js';

test('BROWSER-DIALOG-PARENT: the question shows its text and answers', async () => {
  const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-dialog-parent-'));
  try {
    for (const scenario of simWorldScenarios) {
      expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot, random: () => 0,
        device: () => { throw new Error('no device'); }, recorder })).toEqual({ ok: true });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
