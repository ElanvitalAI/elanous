import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios as contractScenes } from './reviewer-zero-results-contract.js';
import { simWorldScenarios as laterScenes } from './reviewer-zero-results-5.js';

const worlds = join(import.meta.dir, '../../worlds');

test.each([
  ['REVIEWER-ZERO-RESULTS-CONTRACT', 'reviewer-zero-results-contract', contractScenes],
  ['REVIEWER-ZERO-RESULTS-5', 'reviewer-zero-results-5', laterScenes],
] as const)('%s pack, expectation and real execution agree', async (id, slug, scenes) => {
  const pack = parse(readFileSync(join(worlds, 'packs/supervisors', `${slug}.yaml`), 'utf8'));
  const table = JSON.parse(readFileSync(join(worlds, 'expect/supervisors', `${slug}.json`), 'utf8'));
  expect(pack.scenarios).toEqual([{ id, module: `src/ux-sim/sim-world/supervisors/${slug}.ts` }]);
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  expect(scenes.map(scene => scene.id)).toEqual([id]);
  const runDir = mkdtempSync(join(tmpdir(), 'review-zero-repair-'));
  try {
    const { rows } = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: worlds,
      expectFile: join(worlds, 'sim-world-expect.json'), only: id, engine: 'both', seed: 1,
      expectBaseFile: null, runDir });
    expect(rows.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
