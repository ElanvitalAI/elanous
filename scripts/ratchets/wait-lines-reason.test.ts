// WAIT-LINES-NEED-REASON guard — new or modified wait lines in src/ scripts/ apps/ require a reason comment; legacy lines stay green.
import { expect, setDefaultTimeout, test } from 'bun:test';
setDefaultTimeout(60_000);
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exempt, findWaitLinesWithoutReason, runWaitLinesReasonGate, scanTsWaitLinesWithoutReason } from './wait-lines-reason.js';

const diff = (file: string, lines: string[], startLine = 10) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,0 +${startLine},${lines.length} @@\n${lines.map(l => `+${l}`).join('\n')}\n`;

test('added wait lines without a reason comment fail with file:line', () => {
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['const x = 1;', 'await sleep(50);']))).toEqual([
    { file: 'src/a/b.ts', line: 11, text: 'await sleep(50);' },
  ]);
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['await Bun.sleep(20);']))).toHaveLength(1);
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['await delay(10);']))).toHaveLength(1);
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['Atomics.wait(ia, 0, 0, 100);']))).toHaveLength(1);
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['await new Promise(r => setTimeout(r, 25));']))).toHaveLength(1);
  expect(findWaitLinesWithoutReason(diff('scripts/ops/wait.sh', ['sleep 5']))).toHaveLength(1);
  // Empty comments do not count as a reason.
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['await sleep(10); //   ']))).toHaveLength(1);
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['//', 'await sleep(10);']))).toHaveLength(1);
});

test('added wait lines with a reason comment pass', () => {
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['await sleep(50); // wait for child stderr drain']))).toEqual([]);
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['// wait for child stderr drain', 'await Bun.sleep(20);']))).toEqual([]);
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['/* allow lock release */', 'await delay(10);']))).toEqual([]);
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', [
    '// wait at most one timeout before next tick',
    'await Promise.race([',
    '  inflight,',
    '  sleep(100),',
    ']);',
  ]))).toEqual([]);
  expect(findWaitLinesWithoutReason(diff('scripts/ops/wait.sh', ['# allow daemon socket to bind', 'sleep 2']))).toEqual([]);
});

test('non-calls, comments, strings, tests, sims, and docs pass', () => {
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', [
    '// await sleep(10);',
    "const s = 'await Bun.sleep(10)';",
    'export interface Clock { sleep(ms: number): Promise<void>; }',
    'export function sleep(ms: number): Promise<void> { return Promise.resolve(); }',
  ]))).toEqual([]);
  expect(findWaitLinesWithoutReason(diff('src/a/b.test.ts', ['await sleep(10);']))).toEqual([]);
  expect(findWaitLinesWithoutReason(diff('src/ux-sim/sim-world/supervisors/x.ts', ['await Bun.sleep(10);']))).toEqual([]);
  expect(findWaitLinesWithoutReason(diff('docs/notes.md', ['await sleep(10);']))).toEqual([]);
  expect(exempt('src/a/fixtures/x.ts')).toBe(true);
});

test('legacy unreasoned wait lines stay green while new or modified wait lines without reason fail', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wait-reason-git-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'worker.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  await sleep(10);\n  return 1;\n}\n');
    git('add', '-A'); git('commit', '-qm', 'base with legacy wait'); git('checkout', '-qb', 'pr');

    // Unrelated edit in same file keeps legacy wait line green.
    writeFileSync(join(dir, 'src', 'worker.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  await sleep(10);\n  return 2;\n}\n');
    expect(runWaitLinesReasonGate({ cwd: dir, base: 'main', log: () => {} })).toBe(0);

    // Modifying the wait line without a reason fails red.
    writeFileSync(join(dir, 'src', 'worker.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  await sleep(25);\n  return 2;\n}\n');
    const logsRed: string[] = [];
    expect(runWaitLinesReasonGate({ cwd: dir, base: 'main', log: m => logsRed.push(m) })).toBe(1);
    expect(logsRed.join('\n')).toContain('src/worker.ts:2');

    // Adding a reason comment turns it green.
    writeFileSync(join(dir, 'src', 'worker.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  // backoff before retrying lock acquisition\n  await sleep(25);\n  return 2;\n}\n');
    expect(runWaitLinesReasonGate({ cwd: dir, base: 'main', log: () => {} })).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scripts/ratchets gate preserves old waits but rejects added and modified unreasoned waits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wait-reason-ratchets-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const file = 'scripts/ratchets/worker.ts';
  const source = (waits: string, result: number) => `export async function run() {\n${waits}\n  return ${result};\n}\n`;
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'scripts/ratchets'), { recursive: true });
    writeFileSync(join(dir, file), source('  await sleep(10);', 1));
    git('add', '-A'); git('commit', '-qm', 'legacy wait');

    const check = (expected: number) => {
      const logs: string[] = [];
      expect(runWaitLinesReasonGate({ cwd: dir, base: 'main', log: m => logs.push(m) })).toBe(expected);
      return logs.join('\n');
    };
    writeFileSync(join(dir, file), source('  await sleep(10);', 2));
    expect(check(0)).toContain('ok');

    writeFileSync(join(dir, file), source('  await sleep(10);\n  await sleep(20);', 2));
    expect(check(1)).toContain(`${file}:3`);

    writeFileSync(join(dir, file), source('  await sleep(25);', 2));
    expect(check(1)).toContain(`${file}:2`);

    writeFileSync(join(dir, file), source('  await sleep(25); // Allow the worker to settle before retrying.', 2));
    expect(check(0)).toContain('ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a reason below a template with a substitution counts, and a wait inside or below one still needs its own', () => {
  const tpl = 'const say = (a: string) => `run ${a}: `;\nconst word = `x ${say("1")} // not a reason ${say("2")}`;\n';
  const lines = (body: string) => scanTsWaitLinesWithoutReason(tpl + body, 'src/a.ts').map(o => o.line);
  expect(lines('Bun.sleepSync(2); // keeps the look from spinning\n')).toEqual([]);
  expect(lines('// keeps the look from spinning\nBun.sleepSync(2);\n')).toEqual([]);
  expect(lines('Bun.sleepSync(2);\n')).toEqual([3]);
  expect(lines('Bun.sleepSync(2); const url = "http://x"; const re = /\\/\\/ x/;\n')).toEqual([3]);
  expect(scanTsWaitLinesWithoutReason('const a = () => <b onClick={() => { Bun.sleepSync(2); }}>// not a reason</b>;\n', 'src/a.tsx').length).toBe(1);
  expect(lines('const s = `${Bun.sleepSync(2)} // not a reason`;\n')).toEqual([3]);
});

test('this tree adds no unreasoned wait line against its merge base', () => {
  const logs: string[] = [];
  expect(runWaitLinesReasonGate({ log: m => logs.push(m) })).toBe(0);
});

test('main verification deadline carries a reason recognized by the gate', () => {
  const file = 'src/land-graph/train/main-refresh.ts';
  const source = readFileSync(file, 'utf8');
  const reason = '// Bound the lock lifetime by the configured check limit; abort also signals the verifier to stop.';
  expect(source).toContain(reason);
  expect(source).toContain('timer = setTimeout(');
  const line = source.split('\n').findIndex(s => s.includes('timer = setTimeout(')) + 1;
  expect(scanTsWaitLinesWithoutReason(source, file).some(row => row.line === line)).toBe(false);
  expect(scanTsWaitLinesWithoutReason(source.replace(reason, ''), file).some(row => row.line === line)).toBe(true);
});

test('fleet scene deadline carries a reason recognized by the gate', () => {
  const file = 'src/worker/fleet-child-harness.ts';
  const source = readFileSync(file, 'utf8');
  const reason = '// Bound the scene process lifetime so a hung scene cannot stall the fleet worker.';
  expect(source).toContain(reason);
  expect(source).toContain('const timer = setTimeout(');
  const line = source.split('\n').reduce((last, s, i) => s.includes('const timer = setTimeout(') ? i + 1 : last, 0);
  expect(scanTsWaitLinesWithoutReason(source, file).some(row => row.line === line)).toBe(false);
  expect(scanTsWaitLinesWithoutReason(source.replace(reason, ''), file).some(row => row.line === line)).toBe(true);
});

test('multiline wait call fails when only an argument line is modified without a reason', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wait-reason-multi-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'multi.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  await sleep(\n    10,\n  );\n}\n');
    git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'pr');

    writeFileSync(join(dir, 'src', 'multi.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  await sleep(\n    25,\n  );\n}\n');
    const logs: string[] = [];
    expect(runWaitLinesReasonGate({ cwd: dir, base: 'main', log: m => logs.push(m) })).toBe(1);
    expect(logs.join('\n')).toContain('src/multi.ts:2');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('shell sleep handles quoted vars and decimals while ignoring quoted strings', () => {
  expect(findWaitLinesWithoutReason(diff('scripts/ops/wait.sh', ['#!/usr/bin/env bash', 'sleep "$duration"'], 1))).toHaveLength(1);
  expect(findWaitLinesWithoutReason(diff('scripts/ops/wait.sh', ['sleep .5']))).toHaveLength(1);
  expect(findWaitLinesWithoutReason(diff('scripts/ops/wait.sh', ['echo "sleep 5"', "MSG='sleep 5'"]))).toEqual([]);
  expect(findWaitLinesWithoutReason(diff('scripts/ops/wait.sh', ['# wait for port', 'sleep "$duration"', '# short pause', 'sleep .5']))).toEqual([]);
});

test('unrelated trailing comment on preceding code line does not satisfy reason requirement', () => {
  expect(findWaitLinesWithoutReason(diff('src/a/b.ts', ['doOther(); // unrelated', 'await sleep(1);']))).toHaveLength(1);
  expect(findWaitLinesWithoutReason(diff('scripts/ops/wait.sh', ['do_other # unrelated', 'sleep 1']))).toHaveLength(1);
});

test('missing or unresolvable --base fails with a diagnostic instead of passing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wait-reason-badbase-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const x = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'init');
    const logs: string[] = [];
    expect(runWaitLinesReasonGate({ cwd: dir, base: 'no-such-branch', log: m => logs.push(m) })).toBe(1);
    expect(logs.join('\n')).toContain('no-such-branch');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
