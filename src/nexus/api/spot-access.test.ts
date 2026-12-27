import { expect, test } from 'bun:test';
import { spotAccess } from './spot-access.js';

const request = () => new Request('http://localhost/v1/usage');

test('ordinary peers continue synchronously without an identity lookup', () => {
  let calls = 0;
  const lookup = async () => { calls++; throw new Error('unexpected lookup'); };
  for (const peer of [undefined, '203.0.113.1', '127.0.0.1', '2001:db8::1']) {
    expect(spotAccess(request(), peer, lookup)).toBe('ordinary');
  }
  expect(calls).toBe(0);
});

test('tailnet peers wait for identity and fail closed on missing or failed answers', async () => {
  let release!: (value: unknown) => void;
  let calls = 0;
  const pending = spotAccess(request(), '100.64.0.1', () => {
    calls++;
    return new Promise<unknown>((resolve) => { release = resolve; });
  });
  expect(pending).toBeInstanceOf(Promise);
  expect(calls).toBe(1);
  release({ Node: { User: 1 } });
  expect(await pending).toBe('ordinary');
  for (const peer of ['100.64.0.1', 'fd7a:115c:a1e0::1', '::ffff:100.64.0.1']) {
    expect(await spotAccess(request(), peer, async () => ({}))).toBe('deny');
    expect(await spotAccess(request(), peer, async () => { throw new Error('offline'); })).toBe('deny');
  }
});
