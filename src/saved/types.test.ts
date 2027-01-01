import { expect, test } from 'bun:test';
import { SAVED_KINDS, WAYS } from './types';
import { SAVED_KINDS as storeKinds, WAYS as storeWays } from './store';

test('the wire and store expose the same saved kinds and ways', () => {
  expect(SAVED_KINDS).toEqual(['page', 'video', 'x', 'note', 'picture', 'sketch', 'sound', 'idea']);
  expect(WAYS).toEqual(['chat', 'design', 'build']);
  expect(storeKinds).toBe(SAVED_KINDS);
  expect(storeWays).toBe(WAYS);
});
