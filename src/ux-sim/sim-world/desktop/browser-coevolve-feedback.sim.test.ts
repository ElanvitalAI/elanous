import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './browser-coevolve-feedback.js';

test('BROWSER-COEVOLVE-FEEDBACK records two browser sessions and recovered provider friction', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-feedback-'));
  const events: string[] = [];
  const scenario = simWorldScenarios[0]!;
  const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'desktop', scenario: scenario.id, engine: 'legacy', seed: 1 });
  const ctx: SimWorldScenarioContext = {
    universeRoot,
    world: 'desktop',
    scenarioId: scenario.id,
    engine: 'legacy',
    seed: 1,
    random: () => 0.5,
    device() { throw new Error('This scene declares no SimKit devices'); },
    recorder: { ...recorder, event(name) { events.push(name); } },
    readProduct: () => { throw new Error('Unexpected product read'); },
  };
  try {
    expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['browser.aside-research', 'browser.ego-lite-verification', 'browser.friction-feed']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
