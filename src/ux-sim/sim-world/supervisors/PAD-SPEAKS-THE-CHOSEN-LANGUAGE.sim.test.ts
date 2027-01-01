import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'PAD-SPEAKS-THE-CHOSEN-LANGUAGE';
const ref = `supervisors/${id}`;

test('handwriting button localizes its label and records guest activity', () => {
  const ear = readFileSync(resolve(import.meta.dir, '../../../../apps/stage-devices/apple/Pad/Ear.swift'), 'utf8');
  expect(ear).toContain('Button(PadTongue.writeByHand(tongue)) { touch(); writing = true }');
  expect(ear).not.toMatch(/^(<<<<<<< |=======|>>>>>>> )/m);
});

test('PAD-SPEAKS-THE-CHOSEN-LANGUAGE is registered in supervisors world pack and expect file', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  expect(read(`src/ux-sim/worlds/expect/supervisors/${id}.json`).entries[ref]?.expect).toBe('green');
});

test('PAD-SPEAKS-THE-CHOSEN-LANGUAGE passes on both engines across 3 seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'pad-language-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: id,
        expectBaseFile: null,
        runId: `${id}-seed-${seed}`,
        stateRoot,
        packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'),
        isolate: 'inline',
      });
      expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
        [id, 'legacy', 'green', 'pass', 'pass'],
        [id, 'graph', 'green', 'pass', 'pass'],
      ]);
      expect(summary.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
