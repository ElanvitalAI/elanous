import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { patchOf } from './block-check.js';
import { clashFaults } from './clash-faults.js';
import { exerciseSameLineCombine } from '../../ux-sim/sim-world/ops/smart-merge-revert-guard.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { mergeUndisputed, mergeWords } from './word-merge.js';

test('changes of other words of one line are both kept', () => {
  expect(mergeWords('run(a, b);', 'run(a, b, mine);', 'run(first, b);')).toBe('run(first, b, mine);');
  expect(mergeWords('const x = run(a, b); // old', 'const x = run(a, b, mine); // old', 'const y = run(a, b); // old')).toBe('const y = run(a, b, mine); // old');
  expect(mergeWords('a one\nb two\nc three', 'a one\nb mine\nc three', 'a main\nb two\nc three')).toBe('a main\nb mine\nc three');
});

test('one word both sides want, neighbours, a deletion around an edit and an empty base stay a clash', () => {
  for (const [base, own, main] of [
    ['x = 1;', 'x = 2;', 'x = 3;'], // the same word
    ['if (ready) go();', 'if (!ready) go();', 'if (await ready) go();'], // both before one word
    ['call(a, b);', 'call(x, b);', 'call(a, y);'], ['x = 1;', 'x = 2;', 'x = 1; // why'], // only signs between them
    ['a b c d', 'a c d', 'a b mine c d'], // taken out beside a new word
    ['call(one, two, three);', 'done();', 'call(one, new2, three);'], // rewritten whole
    ['', 'mine', 'main'], ['same', 'same', 'main'],
  ] as const) expect(mergeWords(base, own, main)).toBeNull();
});

test('a file keeps its disputed blocks as a clash, with every marker', () => {
  const block = (o: string, b: string, t: string): string => `<<<<<<< HEAD\n${o}\n||||||| base\n${b}\n=======\n${t}\n>>>>>>> main`;
  const hard = block('x = 2;', 'x = 1;', 'x = 3;'), easy = block('p(q, mine) end', 'p(q) end', 'p(q) end // main');
  expect(mergeUndisputed(`top\n${easy}\nmid\n${hard}\nend\n`)).toEqual({ text: `top\np(q, mine) end // main\nmid\n${hard}\nend\n`, merged: 1, left: 1 });
  expect(mergeUndisputed('no clash\n')).toEqual({ text: 'no clash\n', merged: 0, left: 0 });
});

test('unchanged sensitive names may carry both undisputed edits', () => {
  const faults = (word: string): string[] => {
    const base = `run(${word}, one, two, three);\nend here\n`, own = `run(${word}, one, two, three, mine);\nend here\n`, main = `run(${word}, first, two, three);\nend here\n`;
    return clashFaults(base, { text: own, patch: patchOf('src/plain.ts', base, own) }, { text: main, patch: patchOf('src/plain.ts', base, main) }, `run(${word}, first, two, three, mine);\nend here\n`);
  };
  expect([faults('owner'), faults('key')]).toEqual([[], []]);
  expect([faults('account'), faults('permission'), faults('apiKey')]).toEqual([[], [], []]);
});

test('words nobody reads again are pushed only on types and tests that ran', async () => {
  const root = mkdtempSync(join(tmpdir(), 'words-run-'));
  const sides = { base: 'const x = pick(one, two, three);', own: 'const x = pick(one, two, three, mine);' }, theirs = 'const x = pick(first, two, three);';
  const run = async (name: string, more: Parameters<typeof exerciseSameLineCombine>[3]) => {
    let asked = 0;
    const r = await exerciseSameLineCombine({ universeRoot: root } as SimWorldScenarioContext, name, '', { brain: () => async () => { asked++; return ''; }, ...more }, theirs, sides);
    return [r.result.outcome === 'merged', r.remoteHead !== r.head, asked > 0];
  };
  const typesHere = () => ({ ok: true, why: '' }), testsHere = () => ({ ok: true, why: '' });
  try {
    expect(await run('read', { secondRead: async () => null })).toEqual([true, true, false]);
    expect(await run('ran', { typesHere, testsHere })).toEqual([true, true, false]);
    expect(await run('no-tests', { typesHere, testsHere: () => ({ ok: false, unmeasured: true, why: 'nothing could be run' }) })).toEqual([false, false, false]);
    expect(await run('no-types', { testsHere, typesHere: () => ({ ok: false, unmeasured: true, why: 'did not run' }) })).toEqual([false, false, false]);
    expect(await run('neither', {})).toEqual([false, false, true]); // the block goes to a brain
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('lost operators on account, permission and apiKey lines are refused', () => {
  for (const [base, own, main] of [
    ['run(account.blocked, ready);', 'run(account.blocked, ready, mine);', 'run(!account.blocked, ready);'],
    ['run(permission.level >= wanted, flag);', 'run(permission.level >= wanted, flag, mine);', 'run(permission.level > wanted, flag);'],
    ['run(apiKey === wanted, flag);', 'run(apiKey === wanted, flag, mine);', 'run(apiKey !== wanted, flag);'],
  ] as const) {
    expect(clashFaults(base, { text: own, patch: patchOf('src/plain.ts', base, own) }, { text: main, patch: patchOf('src/plain.ts', base, main) }, own).join()).toContain('word for word');
  }
});
