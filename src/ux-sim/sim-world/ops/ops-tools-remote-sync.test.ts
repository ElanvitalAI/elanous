import { expect, test } from 'bun:test';
import { identifiesToolOwner } from './ops-tools-remote-sync.js';

test('tool diagnostics identify the owner without directing users to generic RES', () => {
  expect(identifiesToolOwner('contact RES-INFRA')).toBe(true);
  expect(identifiesToolOwner('contact RES; contact RES-INFRA')).toBe(false);
  expect(identifiesToolOwner('contact RES. contact RES-INFRA')).toBe(false);
  expect(identifiesToolOwner('contact the guardian')).toBe(true);
  expect(identifiesToolOwner('contact nobody')).toBe(false);
});
