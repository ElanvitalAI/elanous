import { expect, test } from 'bun:test';
import { choiceNeedsFinger } from './choice-needs-finger.js';

test('a destructive consequence requires a finger even when its label is neutral', () => {
  const entry = { category: 'other' as const, title: 'Choose an action', options: [
    { key: 'a', label: 'Continue', consequence: 'Delete the files' },
    { key: 'b', label: 'Cancel', consequence: 'Do nothing', refuses: true as const },
  ] };
  expect(choiceNeedsFinger(entry, 'a')).toBe('choice');
  expect(choiceNeedsFinger(entry, 'b')).toBe(false);
});
