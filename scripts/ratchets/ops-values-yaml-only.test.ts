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

test('money and paid defaults cannot be added or removed, even when the registration is downgraded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ovl-money-structure-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  try {
    git('init', '-q'); const policies = join(dir, 'graphs/policies'); mkdirSync(policies, { recursive: true });
    const registry = join(policies, 'ops-values.yaml');
    const money = 'version: 1\nwriters: [OP]\nkeys:\n  pool.yaml#budget: { type: money, currency: USD, min: 0, max: 100 }\n  pool.yaml#paid: { type: paid-int, min: 0, max: 10 }\n  pool.yaml#ordinary: { type: int, min: 0, max: 10 }\n';
    writeFileSync(registry, money); const policy = join(policies, 'pool.yaml'); writeFileSync(policy, 'ordinary: 1\n');
    git('add', 'graphs'); git('commit', '-qm', 'base');
    const gate = () => runOpsValuesGate({ cwd: dir, base: 'HEAD', prBody: 'ops-default-change: new baseline for all', log: () => {} });
    writeFileSync(policy, 'ordinary: 1\nbudget: 0\n'); expect(gate()).toBe(1);
    writeFileSync(policy, 'ordinary: 1\npaid: 10\n'); expect(gate()).toBe(1);
    writeFileSync(policy, 'ordinary: 1\nbudget: 5\npaid: 3\n'); git('add', 'graphs'); git('commit', '-qm', 'money present');
    writeFileSync(policy, 'ordinary: 1\npaid: 3\n'); expect(gate()).toBe(1);
    writeFileSync(registry, money.replace('type: money, currency: USD', 'type: number'));
    expect(gate()).toBe(1);
    writeFileSync(policy, 'budget: 5\npaid: 3\n'); expect(gate()).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('this tree moves no registered operating value against its merge base', () => {
  const log: string[] = [];
  expect(runOpsValuesGate({ log: m => log.push(m), prBody: '' })).toBe(0);
});


test('new legacy rows are allowed for pre-piece branches, then require their policy piece after the folder lands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ovl-pieces-gate-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8' });
  try {
    git('init', '-q'); const policies = join(dir, 'graphs/policies'); mkdirSync(policies, { recursive: true });
    const registry = join(policies, 'ops-values.yaml'); writeFileSync(registry, REG_YAML);
    git('add', 'graphs'); git('commit', '-qm', 'old base');
    const old = git('rev-parse', 'HEAD').trim();
    const added = REG_YAML + '  new.yaml#limit: { type: int }\n'; writeFileSync(registry, added);
    expect(runOpsValuesGate({ cwd: dir, base: old, log: () => {} })).toBe(0);
    writeFileSync(registry, REG_YAML); mkdirSync(join(policies, 'ops-values'));
    writeFileSync(join(policies, 'ops-values', 'README.md'), 'pieces\n');
    git('add', 'graphs'); git('commit', '-qm', 'pieces available');
    const current = git('rev-parse', 'HEAD').trim();
    writeFileSync(registry, added); const messages: string[] = [];
    expect(runOpsValuesGate({ cwd: dir, base: current, log: line => messages.push(line) })).toBe(1);
    expect(messages.join('\n')).toContain('ops-values/new.yaml');
    const withDeferred = `${REG_YAML}deferred:\n  new.yaml#deferred_limit: reason\n`;
    writeFileSync(registry, withDeferred);
    git('add', 'graphs'); git('commit', '-qm', 'deferred at base');
    const deferredBase = git('rev-parse', 'HEAD').trim();
    writeFileSync(registry, `${REG_YAML}  new.yaml#deferred_limit: { type: int }\n`);
    const promotedMessages: string[] = [];
    expect(runOpsValuesGate({ cwd: dir, base: deferredBase, log: line => promotedMessages.push(line) })).toBe(1);
    expect(promotedMessages.join('\n')).toContain('ops-values/new.yaml');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
