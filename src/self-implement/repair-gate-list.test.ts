import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultSeams } from './seams.js';

test('repair timeout and incomplete lists defer, but actual failures and unknown output do not pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-list-test-'));
  const repo = join(root, 'repo'), body = join(root, 'body');
  mkdirSync(repo); mkdirSync(body);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
    writeFileSync(join(repo, 'x.ts'), 'export const x = 1;');
    for (let i = 0; i < 175; i++) writeFileSync(join(repo, `${i}.test.ts`), 'import { x } from "./x";');
    git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'x.ts'), 'export const x = 2;'); git('commit', '-qam', 'repair');
    writeFileSync(join(body, 'repair-gate.json'), JSON.stringify({ base, capMs: 600_000 }));
    const invoke = async (code: number, output: string, timedOut = false) => {
      const calls: string[][] = [];
      const gate = await defaultSeams({ repoRoot: repo, repairGateEnv: { ELANOUS_ELAN_BODY: 'child-harness', TMPDIR: body },
        repairRunCmd: async (_cmd, args) => { calls.push(args); return { code, stdout: '', stderr: output, timedOut }; } }).gate(repo);
      return { gate, calls };
    };
    const complete = await invoke(0, '175 pass\n0 fail\nRan 175 tests across 175 files.');
    expect([complete.gate.passed, complete.gate.deferredToPrCheck, complete.calls.length, complete.calls[0]?.length]).toEqual([true, undefined, 1, 176]);
    const short = await invoke(0, '174 pass\n0 fail\nRan 174 tests across 174 files.');
    expect([short.gate.passed, short.gate.deferredToPrCheck, short.gate.log?.includes('tests not finished')]).toEqual([false, true, true]);
    const timeout = await invoke(124, '(pass) x\n', true);
    expect([timeout.gate.passed, timeout.gate.deferredToPrCheck, timeout.calls.length]).toEqual([false, true, 1]);
    for (const output of ['(fail) nearest\n', '1 fail\n']) {
      const failure = await invoke(124, output, true);
      expect([failure.gate.passed, failure.gate.deferredToPrCheck]).toEqual([false, undefined]);
    }
    for (const output of ['', 'unknown', 'Ran broken']) {
      const unknown = await invoke(0, output);
      expect([unknown.gate.passed, unknown.gate.deferredToPrCheck]).toEqual([false, undefined]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
