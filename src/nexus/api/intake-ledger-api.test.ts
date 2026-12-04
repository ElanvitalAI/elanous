import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleIntakeLedgerList, handleIntakeLedgerPost } from './intake-ledger-api';

const root = mkdtempSync(join(tmpdir(), 'intake-list-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('the Absorb list shows what the app dropped in, newest first, without the text', async () => {
  const post = (items: unknown[], now: string) => handleIntakeLedgerPost(
    new Request('http://device/v1/intake-ledger/items', { method: 'POST', body: JSON.stringify({ items }) }),
    { root: () => root, now: () => now });
  expect((await post([{ url: 'https://example.test/a', title: 'First' }], '2026-12-04T01:00:00.000Z')).status).toBe(200);
  expect((await post([{ text: 'private thought' }], '2026-12-04T02:00:00.000Z')).status).toBe(200);
  const body = await handleIntakeLedgerList(new URL('http://device/v1/intake-ledger/items?limit=10'), { root: () => root }).json() as { items: Record<string, unknown>[] };
  expect(body.items.map((i) => i.status)).toEqual(['new', 'new']);
  expect(body.items[1]).toMatchObject({ url: 'https://example.test/a', title: 'First' });
  expect(JSON.stringify(body)).not.toContain('private thought');
});
