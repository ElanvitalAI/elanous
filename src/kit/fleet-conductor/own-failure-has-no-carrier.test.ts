// OWN-FAILURE-HAS-NO-CARRIER: which names of a red receipt the pull request's own files cause, and that those are shared with nobody.
import { expect, test } from 'bun:test';
import { sharableNames, sharedRedNames } from './light-repair.js';
import { failingNames, ownNames } from './pregate-red.js';

const receipt = (row: object): string => JSON.stringify({ pr: 7, head: 'a'.repeat(40), status: 'RED', ...row });
const logs = (files: Record<string, string>) => (step: string): string | null => files[step] ?? null;

test('a ratchet, a type error in the change and a file it lacks are its own; a red on main is no name at all', () => {
  const text = receipt({ failure: 'rules-and-ratchets_RED', steps: [{ name: 'rules-and-ratchets', exit: 1 }, { name: 'changed-tsc', exit: 1 }, { name: 'contract-scenes', exit: 1, missing: ['fleet/SCENE-X'] }] });
  const raw = logs({
    'rules-and-ratchets': '(fail) no two tracked files have names that differ only in case [115.28ms]\n(fail) red on main too [1.00ms]\n(pass) other\n',
    'baseline-ratchets': '(fail) red on main too [1.00ms]\n',
    'changed-tsc': "src/new.ts(3,4): error TS2322: Type 'string' is not assignable to type 'number'.\n",
  });
  const names = failingNames(text, raw);
  expect(names).toEqual(['no two tracked files have names that differ only in case', "src/new.ts(3,4): error TS2322: Type 'string' is not assignable to type 'number'.", 'contract-scenes: missing fleet/SCENE-X']);
  expect(ownNames(text, raw)).toEqual(names);
});

test('a failing test is its own only when it stands in a file the pull request changes', () => {
  const text = receipt({ failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }],
    gradeDetail: { files: [{ path: 'src/mine.test.ts' }, { path: 'src/mine.ts' }] },
    focusedBaseline: { newFailures: ['src/mine.test.ts: (fail) mine > says so [2.10ms]', 'src/neighbour.test.ts: (fail) neighbour > still adds'] } });
  const raw = logs({ focused: '(fail) mine > says so [2.10ms]\n(fail) neighbour > still adds [1.00ms]\n' });
  expect(failingNames(text, raw)).toEqual(['mine > says so', 'neighbour > still adds']);
  expect(ownNames(text, raw)).toEqual(['mine > says so']);
  // no list of changed files or of new failures: nothing is taken as own
  expect(ownNames(receipt({ failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }] }), raw)).toEqual([]);
});

test('a gate whose own server failed names nothing as own', () => {
  expect(ownNames(receipt({ failure: 'TimeoutExpired', steps: [] }), logs({}))).toEqual([]);
});

test('own names are shared with nobody; the other names still are', () => {
  expect(sharableNames({ names: ['own', 'outside'], own: ['own'] })).toEqual(['outside']);
  expect(sharableNames({ names: ['a', 'b'] })).toEqual(['a', 'b']);
  const group = sharedRedNames(new Map([
    [41, { present: true, reds: [{ head: 'a', at: 1, names: ['only in case', 'outside'], own: ['only in case'] }] }],
    [42, { present: true, reds: [{ head: 'b', at: 1, names: ['only in case', 'outside'], own: ['only in case'] }] }],
    [43, { present: true, reds: [{ head: 'c', at: 1, names: ['only in case'], own: ['only in case'] }] }],
  ]));
  expect([...group]).toEqual([['outside', [41, 42]]]);
});
