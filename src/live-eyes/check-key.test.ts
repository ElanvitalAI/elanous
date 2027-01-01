import { expect, test } from 'bun:test';
import { checkLiveKey, type ModelRequest } from './check-key.js';

const key = 'made-up-secret';
const model = 'synthetic-live-model';
const answer = (response: Response): ModelRequest => async () => response;

test('model list reports access without starting a session', async () => {
  const calls: { url: string; method?: string }[] = [];
  const request: ModelRequest = async (url, init) => {
    calls.push({ url: String(url), method: init?.method });
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`);
    return Response.json({ data: [{ id: 'synthetic-live-model' }] });
  };
  expect(await checkLiveKey(key, model, request)).toBe('available');
  expect(calls).toEqual([{ url: 'https://api.openai.com/v1/models', method: 'GET' }]);
  expect(await checkLiveKey(key, model, answer(Response.json({ data: [{ id: 'other' }] })))).toBe('unavailable');
});

test('missing, refused, malformed and failed checks never become available', async () => {
  expect(await checkLiveKey('', model, async () => { throw new Error('unexpected'); })).toBe('missing');
  expect(await checkLiveKey(key, model, answer(new Response('', { status: 401 })))).toBe('invalid');
  expect(await checkLiveKey(key, model, answer(new Response('', { status: 403 })))).toBe('unknown');
  expect(await checkLiveKey(key, model, answer(Response.json({ data: [{}] })))).toBe('unknown');
  expect(await checkLiveKey(key, model, answer(new Response('broken')))).toBe('unknown');
  expect(await checkLiveKey(key, model, async () => { throw new Error('secret echoed'); })).toBe('unknown');
});
