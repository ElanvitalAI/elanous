// BODY-RUNS-THE-REFUSING-RATCHETS: the rules program itself, run for real in a small repository: a failure the base has too does not
// count, a new one does, and what a run started ends with it. Expectations are literals.
import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { beforePushCheck } from '../../scripts/ratchets/before-push-check.js';

const REPO = resolve(import.meta.dir, '../..');
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const rule = (name: string, file: string) => `import { expect, test } from 'bun:test';\nimport { existsSync } from 'node:fs';\ntest('${name}', () => {\n  expect(existsSync('${file}'), 'take ${file} out').toBe(false);\n});\n`;

/** A small repository with the real program, resolver and comparison, and a list of two rules: one about a file the base already has. */
function repoWith(list: readonly string[]): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), 'before-push-real-')); roots.push(dir);
  for (const f of ['scripts/ratchets/always-ratchets.ts', 'scripts/ratchets/before-push-check.ts', 'src/kit/gate-desk/failure-compare.ts', 'graphs/policies/pregate-light.yaml']) {
    mkdirSync(dirname(join(dir, f)), { recursive: true }); copyFileSync(join(REPO, f), join(dir, f));
  }
  mkdirSync(join(dir, 'checks')); mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'checks/old.test.ts'), rule('the old file is gone', 'src/old.ts'));
  writeFileSync(join(dir, 'checks/new.test.ts'), rule('no new slip', 'src/slip.ts'));
  writeFileSync(join(dir, 'graphs/policies/always-ratchets.yaml'), `schema: 1\ntests:\n  - checks/old.test.ts\n  - checks/new.test.ts\nbefore_push:\n${list.map(f => `  - ${f}\n`).join('')}`);
  writeFileSync(join(dir, 'src/old.ts'), 'export const old = 1;\n');   // the base itself fails the first rule
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'base');
  return { dir, base: git(dir, 'rev-parse', 'HEAD') };
}
const commit = (dir: string, file: string) => { writeFileSync(join(dir, file), 'export const x = 1;\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', file); };
// source: #65104 (the limits of this test's own runs: seconds for two tiny files and their base, and the sizes shown)
const ask = (dir: string, base: string, halves = 2) => beforePushCheck({ cwd: dir, base, halves, timeoutMs: 120_000, saidMax: 200, rowsMax: 8 });

test('a failure the base has too does not count; a new one is red, with the rule\'s own words', async () => {
  const { dir, base } = repoWith(['checks/old.test.ts', 'checks/new.test.ts']);
  commit(dir, 'src/work.ts');
  expect(await ask(dir, base)).toEqual({ state: 'green', files: 2, onBase: 1 }); // source: #65104 (two rules in this repository's list, one red on its base)
  commit(dir, 'src/slip.ts');
  const red = await ask(dir, base);
  expect(red.state).toBe('red');
  if (red.state !== 'red') throw new Error('unreachable');
  expect(red.reds.map(r => r.test)).toEqual(['checks/new.test.ts > no new slip']);
  expect(red.reds[0]!.said).toContain('take src/slip.ts out');
  expect(red.more).toBe(0);
  expect(await ask(dir, base, 1)).toMatchObject({ state: 'red', files: 2 }); // source: #65104 (one part gives the same answer; two rules in the list)
  expect(git(dir, 'worktree', 'list').split('\n').length).toBe(1);             // the base's folder is gone again
}, 180_000); // source: #65104 (eight short bun runs on a busy check server)

test('all green; no list; and a commit that is not there', async () => {
  const { dir, base } = repoWith(['checks/new.test.ts']);
  commit(dir, 'src/work.ts');
  expect(await ask(dir, base)).toEqual({ state: 'green', files: 1, onBase: 0 }); // source: #65104 (one rule in this list, green on both)
  const none = repoWith([]);
  expect(await ask(none.dir, none.base)).toEqual({ state: 'unmeasured', why: 'this checkout names no before-push files' });
  commit(dir, 'src/slip.ts');
  const lost = await ask(dir, '0'.repeat(40));
  expect(lost.state).toBe('unmeasured');
  expect(lost.state === 'unmeasured' ? lost.why : '').toContain('the base could not be checked out');
}, 180_000); // source: #65104 (as above)

test('out of time is «not measured», never red', async () => {
  const { dir, base } = repoWith(['checks/new.test.ts']);
  commit(dir, 'src/slip.ts');
  expect(await beforePushCheck({ cwd: dir, base, halves: 1, timeoutMs: 1, saidMax: 200, rowsMax: 8 })).toEqual({ state: 'unmeasured', why: 'the files did not finish in the time given' }); // source: #65104 (one millisecond: no run can end in it)
}, 60_000); // source: #65104
