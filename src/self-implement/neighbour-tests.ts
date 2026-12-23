// NEIGHBOUR-TESTS-AFTER-EDIT: the tests the gate will pick for what this checkout changed, run at once and without the type check. A body
// was told to run only the test files it had edited, so a test of code that uses its change broke unseen until the gate (12-23: the first
// goal of the graph went back to work twice for four such tests, about 25 minutes).
// 세 얼굴: 관측 = the line of counts · 판단 근거 = the gate's own selection (gate-cli.ts selectGateTestFiles) · 수복 = the failing names and what each expected.
import { spawnSync } from 'node:child_process';
import { runGitCommand } from '../git-fs/runner.js';
import { defaultBranchRef } from './seams.js';
import { selectGateTestFiles } from './gate-cli.js';

/** Test files for the changes of this checkout, committed since the default branch or not. */
export function neighbourTests(cwd: string): string[] {
  const git = (...args: string[]): string => { const r = runGitCommand(cwd, args); return r.status === 0 ? r.stdout : ''; };
  // The later of two commits: where this checkout left the default branch, and where it was made. A server's copy of the default branch can be
  // days old, and then the first one names hundreds of files nobody here changed.
  const main = defaultBranchRef(cwd), left = main ? git('merge-base', main, 'HEAD').trim() : '', made = git('reflog', 'show', '--format=%H', 'HEAD').trim().split('\n').at(-1) ?? '';
  const baseRef = made && (!left || git('merge-base', left, made).trim() === left) && git('merge-base', made, 'HEAD').trim() === made ? made : left || 'HEAD';
  const files = [...new Set(`${git('diff', '--name-only', baseRef)}\n${git('ls-files', '--others', '--exclude-standard')}`.split('\n').filter(Boolean))];
  return [...selectGateTestFiles(cwd, {}, { changedFiles: () => ({ files, baseRef }) }).testFiles].sort();
}

export function runNeighbourTests(cwd: string): { code: number; text: string } {
  const files = neighbourTests(cwd);
  if (!files.length) return { code: 0, text: 'NOT MEASURED: no test uses what this checkout changed. Add one that is red without your change.' };
  const run = spawnSync(process.execPath, ['test', ...files.map(f => `./${f}`), '--timeout', '60000'], { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 64 * 1024 * 1024 });
  const out = `${run.stdout ?? ''}${run.stderr ?? ''}`, red = out.split('\n').filter(l => /^\(fail\)/.test(l));
  return run.status === 0 ? { code: 0, text: `${files.length} test files pass: ${files.join(', ')}` }
    : { code: 1, text: `${red.length || 'no named'} failing tests in ${files.length} files. Repair the cause; a test that was green before your change is not the thing to edit.\n${red.join('\n')}\n\n${out.slice(-8_000)}` };
}
