// A broken line is not a refusal: reading is asked again, a change is not.
import { afterEach, expect, test } from 'bun:test';
import { lineStands, linkClient } from './link-client';

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const played = (answers: readonly (Response | Error)[]): { times: number } => {
  const seen = { times: 0 };
  globalThis.fetch = (async () => { const one = answers[Math.min(seen.times++, answers.length - 1)]!; if (one instanceof Error) throw one; return one; }) as unknown as typeof fetch;
  return seen;
};

test('a question whose line broke is asked again and answered', async () => {
  const seen = played([new TypeError('Failed to fetch'), new Response('{}')]);
  expect((await linkClient.fetchResponse('/v1/design/boards')).ok).toBe(true);
  expect([seen.times, lineStands()]).toEqual([2, true]);
});
test('a change is sent once, and the page knows that the line is gone', async () => {
  const seen = played([new TypeError('Failed to fetch')]);
  await expect(linkClient.fetchResponse('/v1/design/docs?path=docs/a.md', { method: 'PUT', body: '{}' })).rejects.toThrow();
  expect([seen.times, lineStands()]).toEqual([1, false]);
});
test('a refusal is an answer', async () => {
  const seen = played([new Response('{}', { status: 403 })]);
  expect((await linkClient.fetchResponse('/v1/design/boards')).status).toBe(403);
  expect([seen.times, lineStands()]).toEqual([1, true]);
});
