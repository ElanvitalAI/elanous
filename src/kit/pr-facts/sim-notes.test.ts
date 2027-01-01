import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simNotes, type NotesAsk } from './sim-notes.js';

const NOW = new Date('2026-12-29T00:00:00Z'), later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const note = (runId: string) => `Measured:\n\`\`\`json\n${JSON.stringify({ schema: 'sim-world.summary/1', runId, scenarios: [] })}\n\`\`\``;
let home = '', asked: string[] = [];
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'sim-notes-')); asked = []; });
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** A forge where every PR has one note in its text and one in a comment. `long` = the PRs with more comments than one page. */
const forge = (long: readonly number[] = [], broken = false): NotesAsk => args => {
  if (args[0] === 'pr') { asked.push(`one ${args[2]}`); return { exitCode: 0, stdout: JSON.stringify({ body: note(`text-${args[2]}`), comments: [{ body: note(`comment-${args[2]}`) }] }) }; }
  const prs = [...args.at(-1)!.matchAll(/pullRequest\(number:(\d+)\)/gu)].map(m => Number(m[1]));
  asked.push(`group of ${prs.length}`);
  if (broken) return { exitCode: 1, stdout: '' };
  return { exitCode: 0, stdout: JSON.stringify({ data: { repository: Object.fromEntries(prs.map(pr => [`p${pr}`, pr === 7 ? null
    : { number: pr, body: note(`text-${pr}`), comments: { nodes: [{ body: note(`comment-${pr}`) }], pageInfo: { hasNextPage: long.includes(pr) } } }])) } }) };
};
const open = (ask: NotesAsk, now = NOW, time = 30_000) => simNotes(home, now, ask, () => time);
const ids = (rows: ReadonlyArray<{ runId: string }>) => rows.map(row => row.runId);

test('a round asks once for many PRs and reads the same notes as one by one', () => {
  const prs = Array.from({ length: 60 }, (_, i) => i + 100);
  const together = open(forge());
  for (const ask of together.ahead([...prs, ...prs])) ask();
  const read = prs.map(pr => together.read(pr));
  expect(asked).toEqual(['group of 25', 'group of 25', 'group of 10']); // 출처: 60 PRs in groups of 25
  rmSync(join(home, 'pr-sim-comments.json'));
  const alone = open(forge());
  expect(read).toEqual(prs.map(pr => alone.read(pr)));
  expect(ids(read[0]!)).toEqual(['text-100', 'comment-100']);
});

test('a PR that the group did not answer in full is asked by itself', () => {
  const notes = open(forge([5]));
  for (const ask of notes.ahead([5, 6, 7])) ask();
  expect([5, 6, 7].map(pr => ids(notes.read(pr))[0])).toEqual(['text-5', 'text-6', 'text-7']);
  expect(asked).toEqual(['group of 3', 'one 5', 'one 7']);
  asked = [];
  const refused = open(forge([], true), later(31));
  for (const ask of refused.ahead([5, 6])) ask();
  expect(ids(refused.read(6))).toEqual(['text-6', 'comment-6']);
  expect(asked).toEqual(['group of 2', 'one 6']);
});

test('an answer serves for 30 minutes and is asked again after that; no time left asks nothing', () => {
  for (const ask of open(forge()).ahead([5])) ask();
  expect(open(forge(), later(29)).ahead([5])).toEqual([]);
  expect(ids(open(forge(), later(29)).read(5))).toEqual(['text-5', 'comment-5']);
  asked = [];
  open(forge(), later(31)).read(5);
  expect(asked).toEqual(['one 5']);
  asked = [];
  const none = open(forge(), later(62), 0);
  for (const ask of none.ahead([5, 6])) ask();
  expect([ids(none.read(5)), none.read(6)]).toEqual([['text-5', 'comment-5'], []]); // the last known answer, or nothing, as before
  expect(asked).toEqual([]);
});
