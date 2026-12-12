import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { buildUserConfig } from '../src/user-config.js';

const readers: Record<string, string[]> = {
  'dig.autoGoal.enabled': ['src/dispatch/dig-goal-armer.ts', 'src/nexus/index.ts', 'src/domains/dashboard-data.ts'],
  'dig.autoGoal.maxPerDay': ['src/dispatch/dig-goal-armer.ts'],
  'dig.autoGoal.maxTurns': ['src/dispatch/dig-goal-armer.ts'],
  'dig.autoGoal.independentChecker': ['src/dispatch/dig-goal-armer.ts'],
  'kg.extract.enabled': ['src/domains/kg-extract.ts', 'src/domains/kg-consolidate.ts'],
  'kg.anomalyDig.enabled': ['src/domains/kg-consolidate.ts'],
  'replay.autoGoal.enabled': ['src/dispatch/replay-goal-armer.ts', 'src/nexus/index.ts', 'src/domains/dashboard-data.ts'],
  'replay.autoGoal.maxTurns': ['src/dispatch/replay-goal-armer.ts'],
  'replay.autoGoal.tokenCap': ['src/dispatch/replay-goal-armer.ts'],
  'replay.autoGoal.windowStartHour': ['src/dispatch/replay-goal-armer.ts'],
  'replay.autoGoal.windowEndHour': ['src/dispatch/replay-goal-armer.ts'],
  'relaxedGates': ['src/nexus/api/trade-proposal.ts'],
};

const rows = [
  ['dig.autoGoal.enabled', false], ['dig.autoGoal.maxPerDay', 2],
  ['dig.autoGoal.maxTurns', 6], ['dig.autoGoal.independentChecker', false],
  ['kg.extract.enabled', false], ['kg.anomalyDig.enabled', false],
  ['replay.autoGoal.enabled', false], ['replay.autoGoal.maxTurns', 3],
  ['replay.autoGoal.tokenCap', 80000], ['replay.autoGoal.windowStartHour', 6],
  ['replay.autoGoal.windowEndHour', 7], ['relaxedGates', false],
] as const;

test('Every targeted finance key has an evidence-backed scope decision', () => {
  const report = readFileSync('scripts/finance-defaults-scope.md', 'utf8');
  const config = buildUserConfig('/dev/null').finance;
  const found = [...report.matchAll(/^\| `([^`]+)` \| `(false|\d+)` \((boolean|number)\) \| (.+) \|$/gm)];
  expect(found.map(row => row[1]).sort()).toEqual(rows.map(row => row[0]).sort());
  for (const [key, value] of rows) {
    const actual = key.split('.').reduce<unknown>((v, part) => (v as Record<string, unknown>)[part], config);
    expect(actual).toBe(value);
    const row = found.find(item => item[1] === key)!;
    expect(row[2]).toBe(String(value));
    expect(row[3]).toBe(typeof value);
    const paths = [...row[4]!.matchAll(/`(src\/[^`:]+):\d/g)].map(m => m[1]!);
    expect(paths.sort()).toEqual(readers[key]!.slice().sort());
    for (const path of paths) expect(existsSync(path)).toBe(true);
  }
  expect(report).toContain('All twelve leaves have a **real generic user preference writer**');
  expect(report).toContain('src/index.ts:9248-9254,9270-9283');
  expect(report).toContain('initializes a disarmed isolated instance, not a user preference');
  expect(report).toContain('at least 12 files');
  expect(report).toContain('candidate *file list* was not supplied');
  expect(report).toContain('approximately ten **does not fit**');
});

test('OP retains all twelve settings and permits no retirement files', () => {
  const report = readFileSync('scripts/finance-defaults-scope.md', 'utf8');
  expect(report).toContain('Audit all 12 leaves');
  expect(report).toContain('**Retire none**');
  expect(report).toContain('permitted file list for retirement is empty');
  expect(report).toContain('msg #369388');
});
