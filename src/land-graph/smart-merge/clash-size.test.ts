import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { GitWorld } from '../../kit/smart-merge/fixture.js';
import { clashSizes, countBlocks, measureClashes, sizeRank } from './clash-size.js';

test('the conflict blocks of a head are counted without a work folder; a deleted file is one block, an unknown head is no number', () => {
  const git = new GitWorld();
  try {
    const lines = (n: Record<number, string>): string => Array.from({ length: 40 }, (_, i) => n[i] ?? `line ${i}`).join('\n') + '\n'; // not-policy: fixture length
    const base = git.onMain({ a: lines({}), gone: 'x\n' });
    const own = git.onBranch('pr', { a: lines({ 5: 'pr', 30: 'pr' }), gone: 'pr\n' }, 'pr', base), free = git.onBranch('free', { b: 'new\n' }, 'free', base);
    git.checkout('main'); git.a(['rm', '-q', 'gone']); git.commit('gone'); git.a(['push', '-q', 'origin', 'main']);
    const main = git.onMain({ a: lines({ 5: 'main', 30: 'main' }) });
    git.l(['fetch', '-q', 'origin']);
    expect([countBlocks(git.landRun, main, own), countBlocks(git.landRun, main, free), countBlocks(git.landRun, main, 'f'.repeat(40))]).toEqual([3, 0, null]); // not-policy: two blocks and one deleted file
  } finally { git.dispose(); }
});

test('each head is counted once, inside the time of a turn; heads that left are forgotten; an uncounted one stands in the middle', () => {
  const root = mkdtempSync(join(tmpdir(), 'clash-size-'));
  try {
    let now = 0; const asked: string[] = [], count = (h: string): number | null => { asked.push(h); now += 10; return h === 'torn' ? null : h.length; }; // not-policy: a clock of the test
    expect(measureClashes(root, ['a', 'torn', 'ccc', 'dddd'], count, 30, () => now)).toEqual({ a: 1, ccc: 3 }); // not-policy: time for three
    expect(measureClashes(root, ['ccc', 'dddd'], count, 30, () => now)).toEqual({ ccc: 3, dddd: 4 }); // not-policy: the lengths above
    expect(asked).toEqual(['a', 'torn', 'ccc', 'dddd']);
    expect(clashSizes(root)).toEqual({ ccc: 3, dddd: 4 }); // not-policy: the lengths above
    const sizes = { one: 1, lots: 50 }; // not-policy: fixture sizes
    expect(['lots', 'new', 'one'].sort((a, b) => sizeRank(sizes, a) - sizeRank(sizes, b))).toEqual(['one', 'new', 'lots']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
