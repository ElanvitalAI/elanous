import { expect, test } from 'bun:test';
import { parseOpenPrPages } from './pr-land-conductor-map.js';

// REPAIR-MANY-REST-LIST: the many-repair door reads every open PR from one paged REST list, not one GraphQL view per PR.
test('the paged REST list gives each open PR its head and draft mark', () => {
  const pages = JSON.stringify([[{ number: 1, draft: false, head: { sha: 'a'.repeat(40) } }, { number: 2, draft: true, head: { sha: 'b'.repeat(40) } }],
    [{ number: 3, head: { sha: 'c'.repeat(40) } }, { number: 'x', head: {} }]]);
  const open = parseOpenPrPages(pages)!;
  expect([...open.keys()]).toEqual([1, 2, 3]);
  expect(open.get(2)).toEqual({ head: 'b'.repeat(40), isDraft: true });
  expect(open.get(3)).toEqual({ head: 'c'.repeat(40), isDraft: false });
});

test('a list that cannot be read is no list (each PR is then read as before)', () => {
  expect(parseOpenPrPages('not json')).toBeNull();
  expect(parseOpenPrPages('{"message":"rate limited"}')).toBeNull();
});
