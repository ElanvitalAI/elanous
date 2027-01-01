import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY, type GitRun } from '../git-fs/smart-run.js';
import { measureCellCode, patiently } from './cell-review-code.js';

test('every git read has a deadline and any timeout invalidates the entire measurement', () => {
  const main = 'a'.repeat(40), parent = 'b'.repeat(40);
  const replies: Record<string, string> = {
    'rev-parse': `${main}\n`, 'merge-base': '',
    'rev-list --parents': `${main} ${parent}\n`, 'rev-list': `${main}\n`,
    diff: 'code.txt\0', 'cat-file': '', show: 'reviewed source\n',
    blame: `${main} 1 1 1\n\treviewed source\n`,
  };
  const commands: string[] = [];
  const read: GitRun = (args, opts) => {
    expect(opts?.timeoutMs).toBeGreaterThan(0);
    expect(opts?.timeoutMs).toBeLessThanOrEqual(10_000);
    commands.push(args.join(' '));
    return { status: 0, stdout: replies[args.slice(0, 2).join(' ')] ?? replies[args[0]!] ?? '', stderr: '' };
  };
  expect(measureCellCode('/unused', main, [{ pr: 1, landing: main }], read).files[0]?.remaining).toBe(true);
  expect(commands.some(c => c.startsWith('blame '))).toBe(true);
  // Inject the transport's timeout result at each read, with no wall clock wait.
  for (const command of [...commands]) {
    const timeout: GitRun = (args, opts) => args.join(' ') === command
      ? { status: null, stdout: '', stderr: 'deadline reached', timedOut: true }
      : read(args, opts);
    expect(() => measureCellCode('/unused', main, [{ pr: 1, landing: main }], timeout)).toThrow('timed out');
  }
});

test('a command waits for a slow repository where the judge comes back next tick', () => {
  const slow: GitRun = (_args, opts) => (opts?.timeoutMs ?? 0) <= 10_000
    ? { status: null, stdout: '', stderr: 'deadline reached', timedOut: true } : { status: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
  expect(slow(['rev-parse', 'HEAD'], { timeoutMs: 10_000 }).timedOut).toBe(true);
  expect(patiently(slow)(['rev-parse', 'HEAD'], { timeoutMs: 10_000 }).stdout).toBe(`${'a'.repeat(40)}\n`);
});

test('exports on main are visible even when no landing lines survive', () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-exports-'));
  const git = gitAt(root);
  const run = (...args: string[]) => { const out = git([...SMART_MERGE_IDENTITY, ...args]); if (out.status !== 0) throw new Error(out.stderr); return out.stdout.trim(); };
  try {
    run('init', '-q');
    writeFileSync(join(root, 'code.ts'), 'export function before() { return 1; }\n');
    run('add', '.'); run('commit', '-qm', 'landing');
    const landing = run('rev-parse', 'HEAD');
    writeFileSync(join(root, 'code.ts'), 'export function present() { return 2; }\nexport const again = () => 3;\n');
    run('add', '.'); run('commit', '-qm', 'replace');
    const result = measureCellCode(root, run('rev-parse', 'HEAD'), [{ pr: 1, landing }]);
    expect(result.files[0]?.remaining).toBe(false);
    expect(result.files[0]?.exports).toEqual(['present', 'again']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real git: reviewed source changes age the measurement but unrelated files do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-code-'));
  const git = gitAt(root);
  const run = (...args: string[]) => { const out = git([...SMART_MERGE_IDENTITY, ...args]); if (out.status !== 0) throw new Error(out.stderr); return out.stdout.trim(); };
  try {
    run('init', '-q');
    writeFileSync(join(root, 'code.txt'), Array.from({ length: 120 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
    run('add', '.'); run('commit', '-qm', 'base');
    const lines = Array.from({ length: 120 }, (_, i) => `line ${i + 1}`);
    lines[59] = 'owned line';
    writeFileSync(join(root, 'code.txt'), lines.join('\n') + '\n');
    run('add', '.'); run('commit', '-qm', 'landing');
    const landing = run('rev-parse', 'HEAD');
    const landings = [{ pr: 1, landing }];
    const initial = measureCellCode(root, landing, landings);
    expect(initial.files[0]?.text).toContain('owned line');
    expect(initial.files[0]?.text).toContain('60: owned line');
    expect(initial.files[0]?.text).toContain('line 35');
    expect(initial.files[0]?.text).not.toContain('line 34');
    writeFileSync(join(root, 'other.txt'), 'unrelated\n'); run('add', '.'); run('commit', '-qm', 'unrelated');
    expect(measureCellCode(root, run('rev-parse', 'HEAD'), landings).hash).toBe(initial.hash);
    lines.unshift('unrelated insertion');
    writeFileSync(join(root, 'code.txt'), lines.join('\n') + '\n'); run('add', '.'); run('commit', '-qm', 'insert outside excerpt');
    const shifted = measureCellCode(root, run('rev-parse', 'HEAD'), landings);
    expect(shifted.hash).toBe(initial.hash);
    expect(shifted.files[0]?.text).toContain('61: owned line');
    lines[60] = 'changed line';
    writeFileSync(join(root, 'code.txt'), lines.join('\n') + '\n'); run('add', '.'); run('commit', '-qm', 'change reviewed line');
    expect(measureCellCode(root, run('rev-parse', 'HEAD'), landings).hash).not.toBe(initial.hash);
    expect(() => measureCellCode(root, run('rev-parse', 'HEAD~2'), [{ pr: 1, landing: run('rev-parse', 'HEAD') }])).toThrow('not on measured main');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
