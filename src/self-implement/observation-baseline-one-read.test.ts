// OBSERVATION-BASELINE-ONE-READ: the baseline is read with one process and holds exactly what one `git show` per file returned.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setGitCommandRunnerForTesting } from '../git-fs/runner.js';
import { baselineObservationSource } from './observation-measurement.js';

const repos: string[] = [];
afterEach(() => {
  setGitCommandRunnerForTesting(undefined);
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});
const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
};
const FILES: Record<string, string | Buffer> = {
  'src/a.ts': "debug.log('cat', 'one', { a: 1 });\n",
  'src/no-final-newline.ts': "observeRun('two', { 한글: 1 })",
  'src/blank-end.ts': "observeRun('three');\n\n\n",
  'src/header-like.ts': `// ${'a'.repeat(40)} blob 12\nobserveRun('four');\n`,
  'src/not-utf8.ts': Buffer.concat([Buffer.from("observeRun('five'); // "), Buffer.from([0xff, 0xfe, 0xc3]), Buffer.from('\r\n')]),
  'src/with space/한글.ts': "observeRun('six');\n",
  'src/silent.ts': 'export const x = 1;\n',
  'src/a.test.ts': "observeRun('left-out');\n",
};
function repository(): { repo: string; base: string } {
  const repo = mkdtempSync(join(tmpdir(), 'observation-baseline-'));
  repos.push(repo);
  git(repo, 'init', '-q');
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  return { repo, base: git(repo, 'rev-parse', 'HEAD').trim() };
}

describe('OBSERVATION-BASELINE-ONE-READ', () => {
  test('one read returns the same text as one git show per file, in the same order', () => {
    const { repo, base } = repository();
    // `git grep` quotes a path outside ASCII, so that file was unreadable before and must be read now.
    const wanted = git(repo, '-c', 'core.quotePath=false', 'grep', '-l', '-I', '-E', '(debug[.]log|observe[A-Za-z0-9_]*)', base, '--', '*.ts')
      .split('\n').filter((line) => line && !line.endsWith('.test.ts')).map((line) => git(repo, 'show', line));
    expect(wanted).toHaveLength(6);
    expect(baselineObservationSource(repo, base)).toBe(wanted.join('\n'));
  });

  test('two git processes read the baseline, however many files it holds', () => {
    const { repo, base } = repository();
    const calls: string[] = [];
    setGitCommandRunnerForTesting((cwd, args, options) => {
      calls.push(args.find((arg) => arg === 'grep' || arg === 'cat-file' || arg === 'show') ?? args[0]!);
      const result = spawnSync('git', args, { cwd, encoding: 'utf8', input: options.input });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    });
    expect(baselineObservationSource(repo, base)).toContain("'two'");
    expect(calls).toEqual(['grep', 'cat-file']);
  });

  test('a file git cannot read leaves the baseline unmeasured', () => {
    const { repo, base } = repository();
    setGitCommandRunnerForTesting((cwd, args, options) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8', input: options.input });
      return { status: result.status, stdout: args.includes('grep') ? `${result.stdout}${base}:src/gone.ts\n` : result.stdout, stderr: result.stderr };
    });
    expect(baselineObservationSource(repo, base)).toBeUndefined();
  });
});
