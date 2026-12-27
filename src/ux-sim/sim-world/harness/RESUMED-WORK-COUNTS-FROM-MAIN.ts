// RESUMED-WORK-COUNTS-FROM-MAIN. 12-24: a goal was cut at its 90 minutes and another body went on from the saved commit. Both new tests were already in that commit,
// so the last gate, which compared with it, found «0 tests that fail without the change» and refused finished work three times. 7 of 38 such runs met it in a day.
// The repository, the work folder made from the saved commit, the test run and the gate are the real ones.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSeams } from '../../../self-implement/seams.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'RESUMED-WORK-COUNTS-FROM-MAIN', title: 'A body that goes on from saved work is judged on what the goal changed since main', async run(ctx) {
  const gateOf = async (name: string, saved: (write: (file: string, text: string) => void) => void, after: (write: (file: string, text: string) => void) => void = () => {}) => {
    const repo = join(ctx.universeRoot, name), git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();
    const writer = (cwd: string) => (file: string, text: string): void => { mkdirSync(join(cwd, file, '..'), { recursive: true }); writeFileSync(join(cwd, file), text); };
    mkdirSync(repo, { recursive: true }); git(repo, 'init', '-q', '-b', 'main'); const write = writer(repo);
    write('package.json', '{"type":"module"}\n'); write('add.js', 'export const add = (a, b) => a - b;\n'); write('test/old.test.js', "import { expect, test } from 'bun:test'; test('old', () => expect(1).toBe(1));\n");
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'main'); const main = git(repo, 'rev-parse', 'HEAD'); git(repo, 'update-ref', 'refs/remotes/origin/main', main);
    git(repo, 'switch', '-qc', 'saved'); saved(write); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'checkpoint'); const base = git(repo, 'rev-parse', 'HEAD'); git(repo, 'switch', '-q', 'main');
    const options: { repoRoot?: string; gateSteps: ['test'] } = { repoRoot: repo, gateSteps: ['test'] }, seams = defaultSeams(options);
    const tree = await seams.createWorktree({ branch: `body-${name}`, base, runId: name } as never); assert.equal(tree.resolvedBase, base);
    delete options.repoRoot;   // it only told where the repository is; at the gate it would mean «somebody else's project», which has another gate
    after(writer(tree.path));
    const gate = await seams.gate(tree.path, { runId: name } as never);
    assert.ok(typeof gate.log === 'string', 'gate must return its log');
    const said = /\[changed-test-evidence\][^\n]*/u.exec(gate.log)?.[0] ?? gate.log.slice(-600);
    ctx.recorder.event('gate', { name, passed: gate.passed, said }); return { passed: gate.passed, said };
  };
  const FIX = 'export const add = (a, b) => a + b;\n', TEST = "import { expect, test } from 'bun:test'; import { add } from '../add.js'; test('adds', () => expect(add(1, 2)).toBe(3));\n";
  const all = (write: (file: string, text: string) => void): void => { write('add.js', FIX); write('test/add.test.js', TEST); };

  // Cut after the work, and the next body only adds its notes.
  const went = await gateOf('went-on', all, write => write('notes.md', 'what I checked\n'));
  assert.equal(went.passed, true, went.said); assert.match(went.said, /verdict=proved.*measured-from=main-merge-base/u);
  // A test that was on main before and is red there without the fix.
  const old = "import { expect, test } from 'bun:test'; import { add } from '../add.js'; test('old', () => expect(add(1, 2)).toBe(3));\n";
  const known = await gateOf('known-test', write => { write('add.js', FIX); write('test/old.test.js', old); }); assert.equal(known.passed, true, known.said); assert.match(known.said, /base-fail=1\/1.*measured-from=main-merge-base/u);
  // Not looser: a test that is green on main too proves nothing, wherever the work goes on from.
  const empty = await gateOf('proves-nothing', write => { write('add.js', FIX); write('test/old.test.js', "import { expect, test } from 'bun:test'; test('old, reworded', () => expect(1).toBe(1));\n"); });
  assert.equal(empty.passed, false, empty.said); assert.match(empty.said, /verdict=unproved/u);
  // A body whose own change has the proof is judged as before.
  const own = await gateOf('own-proof', write => write('notes.md', 'the plan\n'), all); assert.equal(own.passed, true, own.said); assert.doesNotMatch(own.said, /measured-from/u);
  return { ok: true };
} }];
