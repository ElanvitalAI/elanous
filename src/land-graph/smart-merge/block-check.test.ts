import { expect, test } from 'bun:test';
import { askBlock, blockFaults, ownLines, patchOf, readBlock } from './block-check.js';

const BLOCK = ['<<<<<<< HEAD', 'const wait = pick(own, 5);', 'log(own);', '||||||| base', 'const wait = pick(5);', '=======', 'const wait = pick(5, now);', 'ring();', '>>>>>>> main'].join('\n');
const BOTH = ['const wait = pick(own, 5, now);', 'log(own);', 'ring();'].join('\n');

test('a block is read with its base; without one it is not judged', () => {
  expect(readBlock(BLOCK)).toEqual({ ours: 'const wait = pick(own, 5);\nlog(own);', base: 'const wait = pick(5);', theirs: 'const wait = pick(5, now);\nring();' });
  expect(readBlock(BLOCK.replace('||||||| base\nconst wait = pick(5);\n', ''))).toBeNull();
});
test('the patch names only the lines that changed', () => {
  expect(patchOf('a.ts', 'one\ntwo\nthree', 'one\n2\nthree\nfour').split('\n').slice(3)).toEqual(['@@ -2,1 +2,1 @@', '-two', '+2', '@@ -3,0 +4,1 @@', '+four', '']);
});
test('an answer with both changes passes; a lost line, a copied side and an old line that comes back do not', () => {
  const b = readBlock(BLOCK)!;
  expect(blockFaults('a.ts', b, BOTH)).toEqual([]);
  expect(blockFaults('a.ts', b, BOTH.replace('\nring();', ''))).toEqual(['this line, or what it adds, is missing: ring();']);
  expect(blockFaults('a.ts', b, BOTH.replace('\nring();', ''), 'ring();')).toEqual([]);
  expect(blockFaults('a.ts', b, b.theirs)).toEqual(['the answer is a copy of one side']);
  expect(blockFaults('a.ts', b, `const wait = pick(5);\n${BOTH}`)[0]).toMatch(/brings it back/u);
});
test('the same brain gets the block back with what is wrong, and stops when it is right or the tries are over', async () => {
  const asked: string[] = [], answers = [readBlock(BLOCK)!.ours, BOTH.replace('\nring();', ''), `\`\`\`ts\n${BOTH}\n\`\`\``, 'never asked'];
  const ask = async (more: string): Promise<string> => { asked.push(more); return answers[asked.length - 1]!; };
  expect(await askBlock('a.ts', BLOCK, '', 4, ask)).toContain(BOTH);
  expect(asked.length).toBe(3);
  expect(asked[1]).toContain('a copy of one side'); expect(asked[2]).toContain('is missing: ring();');
  asked.length = 0;
  expect(await askBlock('a.ts', BLOCK, '', 2, ask)).toBe(answers[1]!);
});

test('three lines both sides rewrote may each become one line that carries both; a word of main that is gone is told', () => {
  const line = (n: number, a = '', b = ''): string => `run${n}(${a}choice, q${b});`, three = (a?: string, b?: string): string => [1, 2, 3].map(n => line(n, a, b)).join('\n'); // not-policy: three calls
  const b = { base: three(), ours: three('', ', own'), theirs: three('main, ') };
  expect(blockFaults('a.ts', b, three('main, ', ', own'))).toEqual([]);
  expect(blockFaults('a.ts', b, three('', ', own')).length).toBeGreaterThan(0);
  expect(blockFaults('a.ts', b, three('main, ')).length).toBeGreaterThan(0);
});
test('a brain that once did not answer is asked again; one that never answers is an error', async () => {
  let n = 0;
  expect(await askBlock('a.ts', BLOCK, '', 3, async () => { if (!n++) throw Error('503'); return BOTH; })).toBe(BOTH);
  await expect(askBlock('a.ts', BLOCK, '', 2, async () => { throw Error('503'); })).rejects.toThrow('503');
});
test('a code fence around an answer never reaches the file', async () => {
  expect(await askBlock('a.ts', BLOCK, '', 3, async () => '```ts\n' + BOTH + '\n```')).toBe(BOTH);
});
test('a change of ours that is not in the answer is told line by line', () => {
  const b = { base: 'old(1);\nkeep();\nend();', ours: 'keep();\nend();', theirs: 'old(1);\nkeep();\nend();\nring();' };
  expect(blockFaults('a.ts', b, 'old(1);\nkeep();\nend();\nring(2);').join()).toContain('ours takes out: old(1);');
  expect(ownLines(['-a();', '+b();', '+c();', '+'])).toBe('ours takes out: a(); · ours adds: b(); ⏎ c();');
});
