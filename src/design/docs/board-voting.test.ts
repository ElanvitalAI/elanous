import { expect, test } from 'bun:test';
import { endRound, placeDot, placeStamp, retractDot, sortSection, startRound, visibleCount, type BoardNote } from './board-voting';

test('two participants have three dots, hidden until the round ends; a departure keeps votes', () => {
  const round = startRound('r1', 3);
  let notes: readonly BoardNote[] = [{ id: 'other' }, { id: 'popular', customData: { theirs: 1 } }];
  for (const voter of ['A', 'A', 'A', 'B']) notes = placeDot(notes, round, 'popular', voter);
  notes = placeDot(notes, round, 'other', 'B');
  expect(notes.map(note => visibleCount(note, round))).toEqual([null, null]);
  expect(placeDot(notes, round, 'other', 'A')).toBe(notes);
  const ended = endRound(round);
  expect(visibleCount(notes[1]!, ended)).toBe(4);
  expect(notes[1]!.customData!.elanous!.votes!.map(v => v.voterId)).toEqual(['A', 'A', 'A', 'B']);
  expect(sortSection(notes, ended, ['popular', 'other']).map(note => note.id)).toEqual(['popular', 'other']);
  expect(endRound(ended)).toBe(ended);
  expect(placeDot(notes, ended, 'other', 'B')).toBe(notes);
});

test('each participant can have a configured allowance and an unknown participant has none', () => {
  const round = startRound('round', { A: 3, B: 1 });
  let notes: readonly BoardNote[] = [{ id: 'a' }, { id: 'b' }];
  notes = placeDot(notes, round, 'a', 'A');
  notes = placeDot(notes, round, 'b', 'A');
  notes = placeDot(notes, round, 'a', 'A');
  expect(placeDot(notes, round, 'b', 'A')).toBe(notes);
  notes = placeDot(notes, round, 'a', 'B');
  expect(placeDot(notes, round, 'b', 'B')).toBe(notes);
  expect(placeDot(notes, round, 'a', 'C')).toBe(notes);
  expect(notes.flatMap(note => note.customData?.elanous?.votes ?? []).map(vote => vote.voterId).sort()).toEqual(['A', 'A', 'A', 'B']);
});

test('retract returns a dot and a stamp preserves existing custom data', () => {
  const round = startRound('round', 1);
  let notes: readonly BoardNote[] = [{ id: 'a', customData: { existing: 'kept' } }, { id: 'b' }];
  notes = placeDot(notes, round, 'a', 'A');
  notes = retractDot(notes, round, 'a', 'B');
  expect(placeDot(notes, round, 'b', 'A')).toBe(notes);
  notes = retractDot(notes, round, 'a', 'A');
  notes = placeDot(notes, round, 'b', 'A');
  expect(visibleCount(notes[1]!, endRound(round))).toBe(1);
  const stamped = placeStamp(notes[0]!, 'A', '👍', 'A');
  expect(stamped.customData!.existing).toBe('kept');
  expect(stamped.customData!.elanous!.stamps).toEqual([{ voterId: 'A', mark: '👍' }]);
  expect(placeStamp(stamped, 'A', 'x', 'A')).toBe(stamped);
});
