import { expect, test } from 'bun:test';
import { connectNotes } from './board-connect';
import { createSticky } from './board-sticky';

test('connecting two notes creates one arrow bound at both ends', () => {
  const first = createSticky([], 'First', 'Tester', { x: 10, y: 20 });
  const second = createSticky(first.elements, 'Second', 'Tester', { x: 400, y: 20 });
  const elements = connectNotes(second.elements, first.id, second.id);
  const arrows = elements.filter(one => one.type === 'arrow');
  expect(arrows).toHaveLength(1);
  expect(arrows[0]?.startBinding).toMatchObject({ elementId: first.id });
  expect(arrows[0]?.endBinding).toMatchObject({ elementId: second.id });
  expect(() => connectNotes(elements, first.id, first.id)).toThrow();
  expect(() => connectNotes(elements, first.id, 'absent')).toThrow();
});
