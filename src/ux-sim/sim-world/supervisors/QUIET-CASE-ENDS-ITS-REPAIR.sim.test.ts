import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { verifyQuietCaseEndsItsRepair } from './QUIET-CASE-ENDS-ITS-REPAIR.js';

const id = 'QUIET-CASE-SCENARIO-COVERAGE';
const ref = `supervisors/${id}`;
const worlds = resolve(import.meta.dir, '../../worlds');

function read(path: string) {
  return parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8')) as Record<string, any>;
}

test(`${id} is registered with a green expect row`, () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/quiet-case-scenario-coverage.ts`);
  expect(read('src/ux-sim/worlds/packs/supervisors/quiet-case-scenario-coverage.yaml').scenarios[0].id).toBe(id);
  expect(read('src/ux-sim/worlds/expect/supervisors/quiet-case-scenario-coverage.json').entries[ref].expect).toBe('green');
});

test(`${id} exercises closure, protected and silent cases, recurrence, and report racing with closure`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'quiet-case-coverage-'));
  try {
    const result = await verifyQuietCaseEndsItsRepair(root);
    expect(result).toEqual({
      quiet: [expect.stringMatching(/^FU-RECOVERY-/), 'closed', 'done'],
      protected: [expect.stringMatching(/^FU-RECOVERY-/), 'verified', 0],
      silent: [expect.stringMatching(/^FU-RECOVERY-/), 'open', 0],
      recurrence: [expect.stringMatching(/^FU-RECOVERY-/), 2, 'done'],
      race: [expect.stringMatching(/^FU-RECOVERY-/), 'open-while-locked', 'done-after-sweep'],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test(`${id} passes on legacy and graph engines`, async () => {
  const runRoot = mkdtempSync(join(tmpdir(), 'quiet-case-sim-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      only: id,
      engine: 'both',
      seed: 1,
      expectFile: join(worlds, 'sim-world-expect.json'),
      expectBaseFile: null,
      packRoot: worlds,
      runDir: runRoot,
    });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runRoot, { recursive: true, force: true });
  }
}, 60_000);
