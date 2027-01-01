import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALL_KO, screenWords } from '../screen-words';
import * as WORD_LISTS from './all';

const lines = readFileSync(join(import.meta.dir, 'all.ts'), 'utf8').split('\n').filter(line => line && !line.startsWith('//'));
const files = lines.map(line => /^export \{ \w+(?:, \w+)* \} from '\.\/([\w-]+)';$/u.exec(line)?.[1] ?? line);

test('each word file has one line, in the order of the alphabet', () => {
  const place = (file: string) => { const before = files.filter(f => f < file).sort().at(-1); return before ? `after ${before}` : 'first'; };
  expect(files.filter((file, i) => i > 0 && files[i - 1]! >= file).map(file => `${file}: put its line ${place(file)}`)).toEqual([]);
});

/** Read by the card itself, whose words mean something else there than on the other pages. */
const OWN = ['my-apps', 'design-system-names'];

test('no word file is forgotten: a list that nobody reads shows its screen in English', () => {
  const old = readFileSync(join(import.meta.dir, '../screen-words.ts'), 'utf8');
  const forgotten = readdirSync(import.meta.dir).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts') && name !== 'all.ts').map(name => name.slice(0, -3))
    .filter(file => /^export const \w+_KO\b/mu.test(readFileSync(join(import.meta.dir, `${file}.ts`), 'utf8')) && !files.includes(file) && !OWN.includes(file) && !old.includes(`'./words/${file}'`));
  expect(forgotten.map(file => `${file}: add its line to words/all.ts`)).toEqual([]);
});

test('every word of the lists in all.ts is shown', () => {
  expect(Object.values(WORD_LISTS).flatMap(list => Object.keys(list)).filter(key => !Object.hasOwn(ALL_KO, key))).toEqual([]);
  const [english] = Object.keys(WORD_LISTS.SIGNUP_KO);
  expect(screenWords(english!, true)).not.toBe(english!);
});
