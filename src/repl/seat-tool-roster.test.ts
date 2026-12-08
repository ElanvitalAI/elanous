import { expect, test } from 'bun:test';
import { guardSeatToolRoster } from './seat-tool-roster.js';

test('restores a missing registered core tool once and leaves absent tools absent', () => {
  const read = { name: 'Read', description: 'Read a file', parameters: {} };
  const other = { name: 'Grep', description: 'Find a match', parameters: {} };
  const specs = [read, other];
  const events: Array<readonly string[]> = [];
  const readSpecs = guardSeatToolRoster(specs, restored => events.push(restored));
  specs.splice(0, 1);
  expect(readSpecs()).toEqual([read, other]);
  expect(readSpecs()[0]).toBe(read);
  expect(events).toEqual([['Read']]);
});
