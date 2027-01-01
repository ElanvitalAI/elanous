import { expect, test } from 'bun:test';
import { pageResultForModel } from '../../../browser-shared/page-result-for-model.js';
import { pageResult } from '../../../browser-shared/page-trust.js';
import { simWorldScenarios } from './chat-page-sent-once.js';

test('a page the AI reads goes to it once, whole and marked as data', async () => {
  expect(await simWorldScenarios[0]!.run({ recorder: { event() {} } } as never)).toEqual({ ok: true });
});

test('results that are no page record stay as they are', () => {
  for (const result of ['text', null, { ok: true, output: 'clicked' }, { trust: 'untrusted', output: 'not json' }, { trust: 'untrusted', output: '{"trust":"trusted","data":{}}' }]) {
    expect(pageResultForModel(result)).toBe(result);
  }
});

test('a field that differs from the record is kept', () => {
  const seen = pageResultForModel({ ...pageResult({ ok: true, snapshot: 'a', title: 'one' }), title: 'two', handoff: { mode: 'returned' } }) as Record<string, unknown>;
  expect(seen).toMatchObject({ ok: true, title: 'two', handoff: { mode: 'returned' }, output: { trust: 'untrusted', data: { snapshot: 'a', title: 'one' } } });
  expect('snapshot' in seen).toBe(false);
});
