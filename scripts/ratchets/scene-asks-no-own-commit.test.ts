import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { runGitCommand } from '../../src/git-fs/runner.js';
import { addedLines, scenesAskingOwnCommit } from '../../src/ux-sim/sim-world/own-commit-check.js';

const repo = resolve(import.meta.dir, '../..');
const policy = parse(readFileSync(resolve(repo, 'graphs/policies/pregate-light.yaml'), 'utf8'));

test('a new or changed scene asks main for no commit of its own pull request', () => {
  const read = (...args: string[]) => runGitCommand(repo, args);
  const git = (...args: string[]) => {
    const result = read(...args);
    if (result.status !== 0) throw new Error(result.stderr || 'Cannot read the changed scenes');
    return result.stdout;
  };
  const ref = process.env.ELANOUS_GATE_BASE_SHA || process.env.RATCHET_BASE_REF || 'origin/main';
  const base = git('merge-base', ref, 'HEAD').trim();
  const lines = addedLines(git('diff', '--no-ext-diff', '--no-renames', '--no-color', '--diff-filter=AM', '--unified=0', base, '--', 'src/ux-sim/sim-world/*.ts'));
  const offMain = (commit: string) => read('cat-file', '-e', `${commit}^{commit}`).status === 0 && read('merge-base', '--is-ancestor', commit, base).status !== 0;
  expect(scenesAskingOwnCommit(lines, offMain)).toEqual([]);
}, policy.ratchet.per_test_timeout_sec * 1000);

test('the check knows an asked commit from one that is only named', () => {
  const file = 'src/ux-sim/sim-world/supervisors/x.ts';
  const said = (...texts: string[]) => scenesAskingOwnCommit(texts.map((text, i) => ({ file, line: i + 1, text })), commit => commit.startsWith('3840c8e85d0c')).map(row => row.slice(file.length + 1).split(' ')[0]);
  expect(said("const old = '3840c8e85d0c';", "git('merge-base', '--is-ancestor', old, 'HEAD');")).toEqual(['1']);
  expect(said("spawnSync('git', ['show', '3840c8e85d0c:src/a.test.ts']);")).toEqual(['1']);
  expect(said("for (const parent of ['3840c8e85d0c', '86d7ae4976af']) {", "  git('merge-base', '--is-ancestor', parent, 'HEAD');")).toEqual(['1']);
  expect(said("execFileSync('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD']);")).toEqual(['1']);
  // on main already · only named · made-up data
  expect(said("git('show', '86d7ae4976af:src/a.ts');", '// repaired at 3840c8e85d0c', "const receipt = { head: '3840c8e85d0c' };", "git('diff', from, to);")).toEqual([]);
  expect(addedLines('--- a/a.ts\n+++ b/a.ts\n@@ -3,0 +4,2 @@\n+one\n+two\n')).toEqual([{ file: 'a.ts', line: 4, text: 'one' }, { file: 'a.ts', line: 5, text: 'two' }]);
});
