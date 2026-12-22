import { expect, test } from 'bun:test';
import { hostExpensePortal } from './fake-portal.js';

test('expense hosting rejects invalid entries and isolates each session', async () => {
  const first = hostExpensePortal(), second = hostExpensePortal();
  try {
    const body = new FormData();
    body.set('action', 'next');
    expect((await fetch(new URL('/expenses', first.url), { method: 'POST', body })).status).toBe(400);
    body.set('name', 'Synthetic travel expense');
    expect(await (await fetch(new URL('/expenses', first.url), { method: 'POST', body })).json()).toEqual({ status: 'saved', count: 1 });
    expect(first.rows).toEqual([{ name: 'Synthetic travel expense', action: 'next' }]);
    expect(second.rows).toEqual([]);
    expect((await fetch(new URL('/missing', first.url))).status).toBe(404);
  } finally {
    first.stop();
    second.stop();
  }
});
