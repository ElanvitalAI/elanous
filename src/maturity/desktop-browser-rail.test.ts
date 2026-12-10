// DESKTOP-BROWSER-FULL (Terra #44174 r5 · r6) — the full view's browser request, answered by id.
import { expect, test } from 'bun:test';
import { addFullRequest, fullRequestId, fullRequestStep } from './desktop-browser-rail';

test('a main that answers by id: «closed» reports and other ids keep the request; only its own docked answer ends it', () => {
  const req = { ids: [fullRequestId('pageB', 1)] };
  expect(fullRequestStep(req, { docked: false, answered: '' })).toEqual({ keep: true, next: req });
  expect(fullRequestStep(req, { docked: false, answered: 'pageA-1' })).toEqual({ keep: true, next: req });
  expect(fullRequestStep(req, { docked: true, answered: 'pageB-1' })).toEqual({ keep: true, next: null });
});

test('another id on a docked report (the person\'s own browser · an old page\'s answer) follows the normal focus rule', () => {
  const req = { ids: ['pageB-1'] };
  expect(fullRequestStep(req, { docked: true, answered: 'pageA-1' })).toEqual({ keep: false, next: req });
});

test('older main (no answered): no focus is kept for the request (edge · a late open may take it)', () => {
  expect(fullRequestStep({ ids: ['p-1'] }, { docked: false })).toEqual({ keep: false, next: null });
  expect(fullRequestStep({ ids: ['p-1'] }, { docked: true })).toEqual({ keep: false, next: null });
  expect(fullRequestStep(null, { docked: true, answered: 'x' })).toEqual({ keep: false, next: null });
  expect(fullRequestId('n0nce', 3)).toBe('n0nce-3');
});

test('two requests before an answer: each answer ends its own id; the request ends with the last (Terra #44174 r8)', () => {
  const two = addFullRequest(addFullRequest(null, 'p-1'), 'p-2');
  expect(two).toEqual({ ids: ['p-1', 'p-2'] });
  const first = fullRequestStep(two, { docked: true, answered: 'p-1' });
  expect(first).toEqual({ keep: true, next: { ids: ['p-2'] } });
  expect(fullRequestStep(first.next, { docked: true, answered: 'p-2' })).toEqual({ keep: true, next: null });
});
