// A-SUCCESSOR-KEEPS-THE-HOLD: what counts as «continues», who may let the successor go, and what an unreadable record means.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { continuesFile, goalSuccessors, inheritedHold, namedByItself, noteContinues, noteLetGo, readContinues } from './inherited-hold.js';

const by = (who: string, at = '2026-12-30T00:00:00Z') => ({ reason: 'read first', by: who, at });
const yes = () => true;
const world = (run: (root: string) => void) => { const root = mkdtempSync(join(tmpdir(), 'inherited-')); try { run(root); } finally { rmSync(root, { recursive: true, force: true }); } };

test('the branch, the title and the text name the older one; a denial, a quotation and code do not', () => {
  const says = (body: string, more = {}) => namedByItself({ number: 9, body, ...more });
  expect(says('Continues #1.')).toEqual([1]);
  expect(says('Replaces #1, #2 and #3; see #4.')).toEqual([1, 2, 3]);
  expect(says('- Supersedes: PR #7')).toEqual([7]);
  expect(says('This does not replace #1. It never supersedes #2.')).toEqual([]);
  expect(says('> Continues #1\n`Replaces #2`\n```\nReplaces #3\n```\n~~Replaces #4~~')).toEqual([]);
  // A sentence that speaks of the words, and a line further down, is none
  expect(says('A fleet repair opened «Continues #1», and it landed.\n"Continues #1"\n“Replaces #2”\nIt replaces #3.\nContinues #4 is what the old text said')).toEqual([]);
  expect(says('What it does.\n\n## Example\nContinues #1.')).toEqual([]);
  expect(says('Read first: DIRECTOR\n\nReplaces #1 (same work, one repair on top).')).toEqual([1]);
  expect(says('Continues #9')).toEqual([]);
  expect(says('', { headRef: 'fleet/proposal-12-0123456789ab' })).toEqual([12]);
  expect(says('', { title: 'fleet proposal for #13' })).toEqual([13]);
});

test('the records of the conductor: the goal and the proposal each name the older one', () => {
  expect(goalSuccessors({ 'LAND-REPAIR-1': { pr: 2 }, 'FINISH-PR-3-REST': { pr: 4 }, 'LAND-REPAIR-5': { pr: 5 }, OTHER: { pr: 6 }, 'LAND-REPAIR-7': {} }, { 8: { pr: 7 } }))
    .toEqual([{ pr: 2, of: [1], goal: 'LAND-REPAIR-1' }, { pr: 4, of: [3], goal: 'FINISH-PR-3-REST' }, { pr: 8, of: [7] }]);
});

test('kept once seen: the last look has only the number', () => world(root => {
  expect(inheritedHold(root, { number: 2, body: 'Continues #1.' }, { 1: by('DIRECTOR') }, yes)).toContain('it continues #1, held by DIRECTOR: read first');
  expect(inheritedHold(root, { number: 2 }, { 1: by('DIRECTOR') }, yes)).toContain('#1');
  expect(inheritedHold(root, { number: 2, body: 'the text was changed' }, { 1: by('DIRECTOR') }, yes)).toBeNull();
  expect(inheritedHold(root, { number: 2 }, { 1: by('DIRECTOR') }, yes)).toBeNull();
  // what the goal says stays, whatever the text says
  noteContinues(root, [{ pr: 4, of: [1] }]);
  expect(inheritedHold(root, { number: 4, body: 'no word of it' }, { 1: by('DIRECTOR') }, yes)).toContain('#1');
  expect(inheritedHold(root, { number: 2 }, {}, yes)).toBeNull();
  expect(inheritedHold(root, { number: 2 }, { 1: by('MK') }, () => false)).toBeNull();
}));

test('the holder lets the successor go; another one does not, and a later hold counts again', () => world(root => {
  noteContinues(root, [{ pr: 2, of: [1] }]);
  noteLetGo(root, 2, 'OP', new Date('2026-12-31T00:00:00Z'));
  expect(inheritedHold(root, { number: 2 }, { 1: by('DIRECTOR') }, yes)).toContain('DIRECTOR');
  expect(inheritedHold(root, { number: 2 }, { 1: by('OP') }, yes)).toBeNull();
  noteLetGo(root, 2, 'DIRECTOR', new Date('2026-12-31T00:00:00Z'));
  expect(inheritedHold(root, { number: 2 }, { 1: by('DIRECTOR') }, yes)).toBeNull();
  expect(inheritedHold(root, { number: 2 }, { 1: by('OP', '2026-12-31T01:00:00Z') }, yes)).toContain('held by OP');
  expect(readContinues(root)?.[2]?.of).toEqual([1]);
  noteContinues(root, [{ pr: 3, of: [1] }]); noteLetGo(root, 3, 'OP', new Date('2026-12-31T00:00:00Z'), 'not before 06:00');
  expect(inheritedHold(root, { number: 3 }, { 1: by('OP') }, yes)).toContain('read first');
  expect(inheritedHold(root, { number: 3 }, { 1: { ...by('OP'), reason: 'not before 06:00' } }, yes)).toBeNull();
}));

test('a holder who let the middle one go let it go for the next one too, on that way only', () => world(root => {
  noteContinues(root, [{ pr: 2, of: [1] }, { pr: 3, of: [2] }]);
  noteLetGo(root, 2, 'DIRECTOR', new Date('2026-12-31T00:00:00Z'));
  expect(inheritedHold(root, { number: 3 }, { 1: by('DIRECTOR') }, yes)).toBeNull();
  expect(inheritedHold(root, { number: 3 }, { 1: by('DIRECTOR', '2026-12-31T01:00:00Z') }, yes)).toContain('#1');
  noteContinues(root, [{ pr: 3, of: [1] }]);
  expect(inheritedHold(root, { number: 3 }, { 1: by('DIRECTOR') }, yes)).toContain('#1');
  noteContinues(root, [{ pr: 1, of: [2] }]);   // a ring ends
  expect(inheritedHold(root, { number: 3 }, {}, yes)).toBeNull();
}));

test('«replaced by #2» holds the old one back for #2, and a landed one holds nobody', () => world(root => {
  noteContinues(root, [{ pr: 2, of: [1] }, { pr: 20, of: [1] }]);
  const holds = { 1: { reason: 'replaced by #2', by: 'OP' } };
  expect(inheritedHold(root, { number: 2 }, holds, yes)).toBeNull();
  expect(inheritedHold(root, { number: 20 }, holds, yes)).toContain('#1');
  writeFileSync(join(root, 'land-graph', 'ended-holds.json'), JSON.stringify({ 1: { state: 'MERGED', until: 0 } }));
  expect(inheritedHold(root, { number: 20 }, holds, yes)).toBeNull();
}));

test('a record that cannot be read is a hold, and is not written over', () => world(root => {
  mkdirSync(dirname(continuesFile(root)), { recursive: true }); writeFileSync(continuesFile(root), '{ broken');
  expect(inheritedHold(root, { number: 2 }, {}, yes)).toContain('cannot be read');
  expect(inheritedHold(root, { number: 2, body: 'x', headRef: 'fleet/x' }, {}, yes)).toContain('cannot be read');
  expect(inheritedHold(root, { number: 2, body: 'x', headRef: 'OP/x' }, {}, yes)).toBeNull();
  noteContinues(root, [{ pr: 2, of: [1] }]);
  expect(readContinues(root)).toBeNull();
}));

test('holds that cannot be read hold a successor, and only a successor', () => world(root => {
  expect(inheritedHold(root, { number: 2, body: 'Continues #1.' }, {}, yes, 'broken')).toContain('counts as held');
  expect(inheritedHold(root, { number: 3, body: 'new work', headRef: 'OP/x' }, {}, yes, 'broken')).toBeNull();
}));
