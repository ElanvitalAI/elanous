import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { readSimWorldExpectTable } from '../expect-load.js';

test('an explicit same-row compatibility alias does not weaken ordinary duplicate rejection', () => {
  const root = mkdtempSync(join(tmpdir(), 'expect-alias-'));
  try {
    const dir = join(root, 'expect', 'supervisors');
    mkdirSync(dir, { recursive: true });
    const row = { expect: 'green', reason: 'same', greenSince: 'today' };
    const entries = { 'supervisors/SAME-ROW': row };
    writeFileSync(join(dir, 'source.json'), JSON.stringify({ schema: 1, entries }));
    writeFileSync(join(dir, 'alias.json'), JSON.stringify({ schema: 1, duplicateOf: 'supervisors/source.json', entries }));
    expect<unknown>(readSimWorldExpectTable(join(root, 'sim-world-expect.json')).entries['supervisors/SAME-ROW']).toEqual(row);
    writeFileSync(join(dir, 'alias.json'), JSON.stringify({ schema: 1, entries }));
    expect(() => readSimWorldExpectTable(join(root, 'sim-world-expect.json'))).toThrow(/duplicated/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an explicit alias cannot hide a changed expectation', () => {
  const root = mkdtempSync(join(tmpdir(), 'expect-alias-mismatch-'));
  try {
    const dir = join(root, 'expect', 'supervisors');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'source.json'), JSON.stringify({ schema: 1, entries: {
      'supervisors/SAME-ROW': { expect: 'green', reason: 'same', greenSince: 'today' },
    } }));
    writeFileSync(join(dir, 'alias.json'), JSON.stringify({ schema: 1, duplicateOf: 'supervisors/source.json', entries: {
      'supervisors/SAME-ROW': { expect: 'green', reason: 'different', greenSince: 'today' },
    } }));
    expect(() => readSimWorldExpectTable(join(root, 'sim-world-expect.json'))).toThrow(/duplicated/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an explicit alias must declare a non-empty source label', () => {
  const root = mkdtempSync(join(tmpdir(), 'expect-alias-empty-'));
  try {
    const dir = join(root, 'expect', 'supervisors');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'alias.json'), JSON.stringify({ schema: 1, duplicateOf: '   ', entries: {
      'supervisors/SAME-ROW': { expect: 'green', reason: 'same', greenSince: 'today' },
    } }));
    expect(() => readSimWorldExpectTable(join(root, 'sim-world-expect.json'))).toThrow(/duplicateOf must be a non-empty source label/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an explicit alias accepts the same row with different JSON key order', () => {
  const root = mkdtempSync(join(tmpdir(), 'expect-alias-order-'));
  try {
    const dir = join(root, 'expect', 'supervisors');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'source.json'), JSON.stringify({ schema: 1, entries: {
      'supervisors/SAME-ROW': { expect: 'green', reason: 'same', greenSince: 'today' },
    } }));
    writeFileSync(join(dir, 'alias.json'), JSON.stringify({ schema: 1, duplicateOf: 'supervisors/source.json', entries: {
      'supervisors/SAME-ROW': { greenSince: 'today', reason: 'same', expect: 'green' },
    } }));
    expect(readSimWorldExpectTable(join(root, 'sim-world-expect.json')).entries['supervisors/SAME-ROW']).toEqual({ expect: 'green', reason: 'same', greenSince: 'today' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('both proof scenes retain green expectations in the merged world table', () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const entries = readSimWorldExpectTable(join(packRoot, 'sim-world-expect.json')).entries;
  expect(entries['supervisors/SCHEDULE-DEMAND-OVER-CAPACITY']?.expect).toBe('green');
  expect(entries['supervisors/ONE-ITEM-NEVER-ENDS-THE-TICK']?.expect).toBe('green');
});

test('the compatibility shard aliases only its named scene and preserves the other source rows', () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const shard = JSON.parse(readFileSync(join(packRoot, 'expect/supervisors/ONE-ITEM-NEVER-ENDS-THE-TICK.json'), 'utf8'));
  expect(Object.keys(shard.entries)).toEqual(['supervisors/ONE-ITEM-NEVER-ENDS-THE-TICK']);
  const entries = readSimWorldExpectTable(join(packRoot, 'sim-world-expect.json')).entries;
  expect(entries['supervisors/ONE-ITEM-REPAIR-OFF']?.expect).toBe('green');
  expect(entries['supervisors/ONE-ITEM-SYNTHETIC-LEDGER']?.expect).toBe('green');
});

const SCENES = [
  'SCHEDULE-DEMAND-OVER-CAPACITY',
  'ONE-ITEM-NEVER-ENDS-THE-TICK',
] as const;

for (const id of SCENES) {
  const ref = `supervisors/${id}`;

  test(`${id} is registered in supervisors world pack and expect file`, () => {
    const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
    expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
    expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
    expect(read(`src/ux-sim/worlds/expect/supervisors/${id}.json`).entries[ref]?.expect).toBe('green');
  });

  test(`${id} passes on both engines across 5 seeds`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), `${id.toLowerCase()}-`));
    try {
      const packRoot = resolve(import.meta.dir, '../../worlds');
      for (const seed of [1, 2, 3, 4, 5]) {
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
        expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }): readonly unknown[] => [scenario, engine, expected, actual, verdict])).toEqual([
          [id, 'legacy', 'green', 'pass', 'pass'],
          [id, 'graph', 'green', 'pass', 'pass'],
        ]);
        expect(summary.ok).toBe(true);
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 240_000);
}
