import { expect, test } from 'bun:test';
import { bodyNoGit, doorPermanentRefusal } from './elan-body-no-git.js';

test('ELAN-BODY-NO-GIT: a document Elan in a plain folder delivers from its own contract dir — git never called · code still needs a checkout', async () => {
  const r = await bodyNoGit();
  expect([r.ok, r.reason ?? '']).toEqual([true, '']);
  expect(r.observed.needs).toEqual({ document: false, data: false, code: true });
  expect(r.observed.gitCalls).toEqual([]);
}, 30_000);

test('DOOR-PERMANENT-REFUSAL: one owner card per refusal reason · no run spent · «stop» ends the organ undelivered', async () => {
  const r = await doorPermanentRefusal();
  expect([r.ok, r.reason ?? '']).toEqual([true, '']);
  expect([r.observed.cards, r.observed.stopped, r.observed.delivered]).toEqual([1, true, false]);
}, 30_000);
