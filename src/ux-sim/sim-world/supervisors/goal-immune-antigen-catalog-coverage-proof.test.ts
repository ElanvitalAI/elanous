import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { catalogGaps } from '../../../kit/immune/catalog-patrol.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const policies = resolve(import.meta.dir, '../../../../graphs/policies');
const load = (file: string) => parse(readFileSync(join(policies, file), 'utf8'));

test('all shipped antigens and chaos references have declared detector/healer pairs', () => {
  expect(catalogGaps(load('immune.yaml'), load('chaos-monkeys.yaml'))).toEqual([]);
});

test('each catalog field and each chaos pairing is enforced independently', () => {
  for (const field of ['door', 'owner', 'normal', 'zone', 'action', 'undo', 'grade']) {
    const immune = load('immune.yaml');
    for (const row of immune.antigens) {
      const target = ['action', 'undo', 'grade'].includes(field) ? row.first_aid : row;
      const value = target[field];
      target[field] = ' ';
      expect(catalogGaps(immune, load('chaos-monkeys.yaml')).map(g => g.id)).toContain(row.id);
      target[field] = value;
    }
  }
  const immune = load('immune.yaml');
  immune.antigens = immune.antigens.filter((r: { id: string }) => r.id !== 'fleet.batch-brain-unleased');
  expect(catalogGaps(immune, load('chaos-monkeys.yaml'))).toContainEqual({ id: 'fleet.batch-brain-unleased', missing: ['catalog-entry'] });
  for (const field of ['detect_by', 'heal_by']) {
    const chaos = load('chaos-monkeys.yaml');
    const monkey = chaos.monkeys.find((m: { antigen?: string }) => m.antigen);
    monkey.expect[field] = [];
    expect(catalogGaps(load('immune.yaml'), chaos)).toContainEqual({ id: monkey.antigen, missing: [`chaos.${field}`] });
  }
  const malformed = load('immune.yaml');
  malformed.antigens[0].first_aid.grade = ['auto'];
  expect(catalogGaps(malformed, load('chaos-monkeys.yaml'))).toEqual([
    { id: malformed.antigens[0].id, missing: ['first_aid.grade'] },
  ]);
  const duplicate = load('immune.yaml');
  duplicate.antigens.push(duplicate.antigens[0]);
  expect(catalogGaps(duplicate, load('chaos-monkeys.yaml'))[0]!.missing).toContain('duplicate-id');
  expect(() => catalogGaps({ antigens: [] }, load('chaos-monkeys.yaml'))).toThrow();
});

test('Guardian catalog patrol detects, retries delivery, deduplicates and resolves in both sim engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'immune-catalog-proof-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-IMMUNE-ANTIGEN-CATALOG-COVERAGE-PROOF', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/immune-antigen-catalog-coverage.json'), expectBaseFile: null, runDir,
    });
    expect(out.rows.map(r => [r.engine, r.actual, r.verdict, r.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
