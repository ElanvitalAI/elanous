import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './subagent-kpi-output-per-gbh.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function ctx(id: string): SimWorldScenarioContext {
  const universeRoot = mkdtempSync(join(tmpdir(), `gbh-${id}-`));
  dirs.push(universeRoot);
  return {
    world: 'elan-organ', scenarioId: id, seed: 1, engine: 'legacy', universeRoot,
    recorder: createSimWorldRecorder({ dir: join(universeRoot, 'record'), world: 'elan-organ', scenario: id, engine: 'legacy', seed: 1 }),
    random: () => 0.5,
    device: () => { throw new Error('no device'); },
    readProduct: () => { throw new Error('Unexpected product read'); },
  };
}

for (const scenario of simWorldScenarios) {
  test(scenario.id, async () => {
    const outcome = await scenario.run(ctx(scenario.id));
    expect(outcome.ok).toBe(true);
  });
}
