import { expect, test } from 'bun:test';
import { memberList, readMemberLine } from './member-lines.js';

test('what is written is read back: one place for each part, whatever the words hold', () => {
  let last: string[] = [];
  const line = memberList((lines) => { last = lines; }).member('Mina · one', 'Read\nboth · done');
  line.working(); line.said('done · '); line.said(`working ${'x'.repeat(200)}`); line.ended(true);
  expect(last).toHaveLength(1);
  const read = readMemberLine(last[0]!)!;
  expect(read).toMatchObject({ name: 'Mina, one', part: 'Read both, done', state: 'done' });
  expect(read.words!.length).toBeLessThanOrEqual(80);
  expect(readMemberLine('first · Compare · first [chat-proof:first#1] · waiting 3 seconds')).toBeNull(); // a line of an older version
});

test('an answer in JSON shows the sentence in it, never the braces', () => {
  const seen: string[] = [];
  const line = memberList((lines) => { seen.push(lines[0]!); }).member('Mina', 'Debate turn');
  line.working(); for (const piece of ['{"ans', 'wer":"', 'Take the \\"small\\" one', '","newFacts":[]}']) line.said(piece);
  line.ended(true);
  expect(seen.at(-1)).toBe('Mina · Debate turn · done · Take the "small" one');
  expect(seen.join('')).not.toContain('{');
});

test('a member that takes the next task keeps its line; two at work at the same time have two', () => {
  let last: string[] = [];
  const list = memberList((lines) => { last = lines; });
  const one = list.member('alice', 'first'); one.working(); one.ended(true);
  const two = list.member('alice', 'second'); two.working();
  expect(last).toEqual(['alice · second · working']);
  list.member('alice', 'third').working();
  expect(last).toHaveLength(2);
  two.ended(false);
  expect(last[0]).toBe('alice · second · no answer');
  list.stop(); one.ended(false);
  expect(last[0]).toBe('alice · second · no answer');
});
