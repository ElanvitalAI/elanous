import { expect, test } from 'bun:test';
import { plainSpaces, typedDelta } from './input';

test('two spaces typed in Safari reach the shell as two spaces', () => {
  let held = '', sent = '';
  // What WebKit keeps in the field, one key at a time: the new space is a no-break space until a letter follows.
  for (const value of ['ls', 'ls\u00a0', 'ls \u00a0', 'ls \u00a0-', 'ls \u00a0-l']) { const now = plainSpaces(value); sent += typedDelta(held, now); held = now; }
  expect(sent).toBe('ls  -l');
});
