import { expect, test } from 'bun:test';
import { mayGo, namedLinesRead } from './named-lines.js';

test('an import, a comment and words for people may go; what decides, checks or guards may not', () => {
  for (const l of ["import { a, b } from './live.js';", '// why this is so', "  : 'Codex mirror ' + r.failure + ' on a host. Point the mirror at it again.',", "title: 'The line moves by itself',"]) expect([l, mayGo(l)]).toEqual([l, true]);
  for (const l of ['const a = 1;', "if (x) say('two words');", "return 'two words here';", "throw Error('two words');", "await say('two words');", "check('two words', true);", "log('two words');", 'a && b,', "const t = 'two words';",
    "import { secret } from './vault.js';", "// the owner may read it", '// what it deletes', "import { apiKey } from './x.js';", "import { removeOld } from './x.js';", "x ? 'two words' : y === 1 ? 'a b' : 'c d',", 'const m = await import("./x.js");', '', '}']) expect([l, mayGo(l)]).toEqual([l, false]);
});
test('another brain answers for each line by its number; no answer, no word and no other brain are no', async () => {
  const ask = { path: 'a.ts', solver: 'door', own: '@@ -1,1 +1,1 @@\n-a\n+b\n', main: '', solved: '' }, read = (text: string) => namedLinesRead(ask, ['// one', '// two'], async () => text);
  expect(await read('1 STANDS line 4\n2 STANDS main removed it')).toBeNull();
  expect(await read('1 STANDS line 4\n2 GONE the reason')).toContain('// two');
  expect(await read('1 STANDS line 4')).toContain('// two');
  expect(await read('1 STANDS\n1 GONE\n2 STANDS')).toContain('// one');
  expect(await namedLinesRead(ask, ['// one'], undefined)).toContain('nobody else could check it');
  expect(await namedLinesRead(ask, ['// one'], async () => { throw Error('503'); })).toContain('503');
});
