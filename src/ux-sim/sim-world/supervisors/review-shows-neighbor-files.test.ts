import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './review-shows-neighbor-files.js';

setDefaultTimeout(120_000);
const tempRoots: string[] = [];
afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('REVIEW-SHOWS-NEIGHBOR-FILES runs both shipped review routes in an isolated universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-neighbor-files-'));
  tempRoots.push(universeRoot);
  const events: string[] = [];
  const ctx = {
    world: 'supervisors',
    scenarioId: 'REVIEW-SHOWS-NEIGHBOR-FILES',
    seed: 1,
    engine: 'legacy',
    universeRoot,
    recorder: { event: (kind: string) => events.push(kind) },
    random: () => 0.5,
    device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;

  const previousStateDir = process.env.ELANOUS_STATE_DIR;
  const previousStateDirSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  expect(simWorldScenarios).toHaveLength(1);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(process.env.ELANOUS_STATE_DIR).toBe(previousStateDir);
  expect(process.env.ELANOUS_STATE_DIR_SOURCE).toBe(previousStateDirSource);
  expect(events).toContain('neighbor-files');
  expect(events).toContain('simkit.metric');
});
