import { expect, test } from 'bun:test';
import { goalHeading } from './goal-heading.js';

test('heading is read outside fences and never guessed from missing or placeholder headings', () => {
  expect(goalHeading('Read first: DIRECTOR\n```md\n# Not the goal\n```\n# A long goal title')).toBe('A long goal title');
  expect(goalHeading('# None\n# Not a fallback')).toBeUndefined();
  expect(goalHeading('# \n# Not a fallback')).toBeUndefined();
  expect(goalHeading('```\n# Not a heading\n```')).toBeUndefined();
  expect(goalHeading(undefined)).toBeUndefined();
  expect(goalHeading('  # A heading\r\n')).toBe('A heading');
});
