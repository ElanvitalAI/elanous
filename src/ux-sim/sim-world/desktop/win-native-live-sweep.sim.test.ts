import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-native-live-sweep.js';

function safeTmpBase(): string {
  return isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir();
}

for (const scenario of simWorldScenarios) {
  test(scenario.id, async () => {
    const universeRoot = mkdtempSync(join(safeTmpBase(), 'win-native-live-sweep-'));
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    try {
      expect(await scenario.run({
        world: 'desktop',
        scenarioId: scenario.id,
        engine: 'legacy',
        seed: 1,
        universeRoot,
        random: () => 0,
        recorder,
        device: () => { throw new Error('no device'); },
        readProduct: () => { throw new Error('Unexpected product read'); },
      })).toEqual({ ok: true });
      expect(events).toEqual([
        scenario.id === 'WIN-NATIVE-LIVE-SWEEP' ? 'win.native-live-sweep.receipt' : 'win.native-live-sweep.edges',
      ]);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
