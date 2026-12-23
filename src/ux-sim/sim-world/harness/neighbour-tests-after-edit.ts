// NEIGHBOUR-TESTS-AFTER-EDIT: a body that changes code sees at once which other tests it broke. Real: git, the selection of the gate, the
// test runner, the words the body gets. Synthetic: a small product.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runNeighbourTests } from '../../../self-implement/neighbour-tests.js';
import { composeFeaturePrompt } from '../../../self-implement/seams-prompt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NEIGHBOUR-TESTS-AFTER-EDIT',
  title: 'An edit that breaks a test of other code is seen before the gate, committed or not',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'); mkdirSync(join(repo, 'src'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const put = (file: string, text: string) => writeFileSync(join(repo, file), text);
    const testOf = (name: string, from: string, want: string) => `import { expect, test } from 'bun:test'; import { ${name} } from './${from}.js'; test('${name} answers', () => { expect(${name}()).toBe('${want}'); });\n`;
    put('src/part.ts', "export const part = () => 'one';\n"); put('src/part.test.ts', testOf('part', 'part', 'one'));
    put('src/user.ts', "import { part } from './part.js'; export const user = () => `uses ${part()}`;\n"); put('src/user.test.ts', "import { part } from './part.js';\n" + testOf('user', 'user', 'uses one') + 'void part;\n');
    put('src/far.ts', "export const far = () => 'far';\n"); put('src/far.test.ts', testOf('far', 'far', 'not this'));   // red before the change, and no user of it
    git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'first'); const first = git('rev-parse', 'HEAD').trim(); git('add', '.'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', 'HEAD'); git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    const clean = runNeighbourTests(repo);
    put('src/part.ts', "export const part = () => 'two';\n"); put('src/part.test.ts', testOf('part', 'part', 'two')); // the body repairs its own test
    const open = runNeighbourTests(repo);
    git('add', '.'); git('commit', '-qm', 'part');
    const committed = runNeighbourTests(repo);
    put('src/part.ts', "export const part = () => ['one'].join('');\n"); put('src/part.test.ts', testOf('part', 'part', 'one'));
    const repaired = runNeighbourTests(repo);
    // A checkout made today on a server whose copy of the default branch is old: only its own changes count, not what landed since.
    const fresh = join(ctx.universeRoot, 'fresh'); git('add', '.'); git('commit', '-qm', 'repaired'); git('worktree', 'add', '-q', '--detach', fresh, 'HEAD'); git('update-ref', 'refs/remotes/origin/main', first);
    writeFileSync(join(fresh, 'src/far.ts'), "export const far = () => 'not this';\n");
    const old = runNeighbourTests(fresh), told = composeFeaturePrompt('goal', undefined, undefined, [], '').includes('self tests');
    ctx.recorder.event('neighbour-tests', { clean, open: open.code, committed: committed.code, repaired, old, told });
    const names = (r: { text: string }) => [r.text.includes('(fail) user answers'), r.text.includes('part answers [') && r.text.includes('(fail) part'), r.text.includes('far answers')];
    const got = { clean: [clean.code, clean.text.startsWith('NOT MEASURED')], open: [open.code, ...names(open)], committed: [committed.code, ...names(committed)], repaired: [repaired.code, repaired.text.includes('src/user.test.ts')], old: [old.code, old.text], told };
    const want = { clean: [0, true], open: [1, true, false, false], committed: [1, true, false, false], repaired: [0, true], old: [0, '1 test files pass: src/far.test.ts'], told: true };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a broken neighbour was not named at once', diff: JSON.stringify({ got, open: open.text.slice(0, 600), repaired: repaired.text.slice(0, 600) }) };
  },
}];
