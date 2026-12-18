// OPS-VALUES-YAML-ONLY — a registered operating value moved in YAML fails (→ eln ops-value set) · ops-default-change passes ·
// structure (added / removed keys) and unregistered keys are not judged · this tree moves none.
import { expect, setDefaultTimeout, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseOpsRegistry } from '../../src/kit/ops-values/index.js';
import { movedDefaults, runOpsValuesGate } from './ops-values-yaml-only.js';

setDefaultTimeout(60_000);

const REG_YAML = `version: 1
writers: [OP]
classes: { money: { max_age_min: 60, on_stale: fail-closed }, throughput: { max_age_min: 1440, on_stale: last-value } }
keys:
  pool.yaml#hand_pool.hands: { class: throughput, type: int, min: 1, max: 200 }
  pool.yaml#hand_pool.spend: { class: money, type: number, min: 0, max: 3000 }
  pool.yaml#mix.*.*: { class: throughput, type: map-number, min: 0, max: 100, sum: 100 }
`;
const reg = parseOpsRegistry(parse(REG_YAML));

test('pure: a moved number and a moved mix row are named · added keys and unregistered keys are not', () => {
  const base = { hand_pool: { hands: 30, spend: 1200, quarantine_h: 6 }, mix: { easy: { sub: { a: 50, b: 50 } } } };
  const head = { hand_pool: { hands: 40, spend: 1200, quarantine_h: 2 }, mix: { easy: { sub: { a: 60, b: 40 } }, hard: { sub: { a: 100 } } } };
  expect(movedDefaults(reg, 'pool.yaml', base, head).map(m => m.key)).toEqual(['pool.yaml#hand_pool.hands', 'pool.yaml#mix.easy.sub']);
  expect(movedDefaults(reg, 'pool.yaml', base, base)).toEqual([]);
});

test('gate: a YAML-only value move fails with the door to use · ops-default-change in a commit passes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ovl-ratchet-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'graphs', 'policies'), { recursive: true });
    writeFileSync(join(dir, 'graphs', 'policies', 'ops-values.yaml'), REG_YAML);
    writeFileSync(join(dir, 'graphs', 'policies', 'pool.yaml'), 'hand_pool: { hands: 30, spend: 1200 }\n');
    git('add', '-A'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'pr');
    writeFileSync(join(dir, 'graphs', 'policies', 'pool.yaml'), 'hand_pool: { hands: 30, spend: 1500 }\n');
    git('commit', '-qam', 'raise budget');
    const log: string[] = [];
    expect(runOpsValuesGate({ cwd: dir, base: 'main', log: m => log.push(m), prBody: '' })).toBe(1);
    expect(log.join('\n')).toContain('eln ops-value set pool.yaml#hand_pool.spend');
    expect(runOpsValuesGate({ cwd: dir, base: 'main', log: () => {}, prBody: 'ops-default-change: new baseline for every install' })).toBe(0);
    git('commit', '-q', '--allow-empty', '-m', 'note\n\nops-default-change: the baseline every fresh install starts from');
    expect(runOpsValuesGate({ cwd: dir, base: 'main', log: () => {}, prBody: '' })).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('this tree moves no registered operating value against its merge base', () => {
  const log: string[] = [];
  expect(runOpsValuesGate({ log: m => log.push(m), prBody: '' })).toBe(0);
});
