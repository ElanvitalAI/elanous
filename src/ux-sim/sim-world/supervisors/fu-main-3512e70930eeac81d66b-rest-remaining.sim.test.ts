import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-main-3512e70930eeac81d66b-rest-remaining.js';

const id = 'FU-MAIN-3512E70930EEAC81D66B-REST-REMAINING';
test('ACP cap scene is registered and passes in both engines', async () => {
  expect(loadSimWorldPack('supervisors', resolve(import.meta.dir, '../../worlds')).scenarios.filter(row => row.id === id)).toHaveLength(1);
  const stateRoot = mkdtempSync(join(tmpdir(), 'acp-caps-'));
  const previousEntrance = process.env.ELANOUS_HARNESS_ENTRANCE;
  process.env.ELANOUS_HARNESS_ENTRANCE = 'fleet-child-harness';
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, expectBaseFile: null, runId: 'acp-caps', stateRoot, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally {
    if (previousEntrance === undefined) delete process.env.ELANOUS_HARNESS_ENTRANCE;
    else process.env.ELANOUS_HARNESS_ENTRANCE = previousEntrance;
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120000);

test('ACP cap scene returns the promised asynchronous outcome', async () => {
  const outcome = simWorldScenarios[0]!.run({} as SimWorldScenarioContext);
  expect(outcome).toBeInstanceOf(Promise);
  expect(await outcome).toEqual({ ok: true });
});
