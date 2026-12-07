import { expect, test } from 'bun:test';
import { handleAcpProviderCatalog } from './acp-provider-catalog.js';

test('catalog route authorizes both reads and registrations on the daemon', async () => {
  const added: string[] = [];
  const catalog = {
    list: async () => ({ providers: [], registryUnavailable: false }),
    add: async (id: string) => { added.push(id); },
  };
  const url = new URL('/v1/acp/provider-catalog', 'http://localhost');
  const post = () => new Request(url, { method: 'POST', body: JSON.stringify({ id: 'fixture-provider' }) });
  expect((await handleAcpProviderCatalog(new Request(url), () => false, catalog)).status).toBe(401);
  expect((await handleAcpProviderCatalog(post(), () => false, catalog)).status).toBe(401);
  expect(added).toEqual([]);
  expect(await (await handleAcpProviderCatalog(new Request(url), () => true, catalog)).json())
    .toEqual({ providers: [], registryUnavailable: false });
  expect(await (await handleAcpProviderCatalog(post(), () => true, catalog)).json()).toEqual({ ok: true });
  expect(added).toEqual(['fixture-provider']);
});
