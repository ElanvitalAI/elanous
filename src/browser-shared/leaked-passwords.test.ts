import { expect, test } from 'bun:test';
import { localPasswordHealth, type PasswordHealth, type PasswordHealthResult } from './leaked-passwords.js';

test('local health names reused and short sites without values, including multiple accounts', async () => {
  const values: Record<string, string> = {
    'site:one.invalid:password': 'synthetic-shared-long',
    'site:two.invalid:password-1234567890abcdef': 'synthetic-shared-long',
    'site:short.invalid:password': 'tiny',
    'site:good.invalid:password': 'synthetic-unique-long',
  };
  const check = () => localPasswordHealth(async () => Object.keys(values), async id => values[id]);
  const expected: PasswordHealth[] = [
    { site: 'one.invalid', reasons: ['reused'] },
    { site: 'two.invalid', reasons: ['reused'] },
    { site: 'short.invalid', reasons: ['short'] },
  ];
  const result: PasswordHealthResult = { sites: expected, leakStatus: 'disabled' };
  expect(await check()).toEqual(result);
  expect(await Promise.all([check(), check()])).toEqual([result, result]);
  expect(await localPasswordHealth(async () => [], async () => undefined)).toEqual({ sites: [], leakStatus: 'disabled' });
});

test('unavailable, empty and malformed leak answers remain unknown without losing local results', async () => {
  const list = async () => ['site:short.invalid:password'];
  const read = async () => 'tiny';
  for (const answer of [undefined, '', 'invalid']) {
    const fake = (async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => { if (answer === undefined) throw Error('offline'); return new Response(answer); }) as typeof fetch;
    expect(await localPasswordHealth(list, read, { enabled: true, fetch: fake })).toEqual({ sites: [{ site: 'short.invalid', reasons: ['short'] }], leakStatus: 'unavailable' });
  }
});

test('a failed or missing vault read fails the whole check rather than reporting clean', async () => {
  await expect(localPasswordHealth(async () => ['site:one.invalid:password'], async () => undefined)).rejects.toThrow();
  await expect(localPasswordHealth(async () => { throw Error('unavailable'); }, async () => undefined)).rejects.toThrow();
});
