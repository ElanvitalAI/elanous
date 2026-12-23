import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './HAND-STALL-REACHES-RUN-DOCTOR.js';

const id = 'HAND-STALL-REACHES-RUN-DOCTOR';
const ref = `supervisors/${id}`;

test('supervisors/HAND-STALL-REACHES-RUN-DOCTOR is registered in world pack and expect', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/HAND-STALL-REACHES-RUN-DOCTOR.ts');
  expect(read('src/ux-sim/worlds/expect/supervisors/HAND-STALL-REACHES-RUN-DOCTOR.json').entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual([id]);
});

test('supervisors/HAND-STALL-REACHES-RUN-DOCTOR passes with 5 seeds on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-hand-stall-'));
  try {
    const result = await runSimKit({
      ref,
      seeds: [1, 2, 3, 4, 5],
      engine: 'both',
      isolate: 'inline',
      parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt.scenes).toEqual([id]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
    for (const run of result.receipt.runs) {
      expect(run.verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 60_000);
