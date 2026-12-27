import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './desktop-agy-signin-pane.js';

test('DESKTOP-AGY-SIGNIN-PANE emits the completed URL after a slow split inside the query and signs in', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-agy-signin-'));
  try {
    const [scenario] = simWorldScenarios;
    const world = 'desktop';
    const engine = 'legacy';
    const seed = 1;
    const outcome = await scenario!.run({
      universeRoot, world, engine, seed, scenarioId: scenario!.id,
      recorder: createSimWorldRecorder({ dir: universeRoot, world, engine, seed, scenario: scenario!.id }),
      random: () => 0,
      device: (id) => { throw new Error(`Unexpected device: ${id}`); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    });
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
