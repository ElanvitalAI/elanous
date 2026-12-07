import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from 'react-test-renderer';
import { createNexusClient } from '@/nexus/client';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import type { ProviderCatalogResult } from '../../../../../src/acp/provider-catalog-contract';
import { ProviderCatalogCard } from './ProviderCatalogCard';

test('opens the native and ACP catalog, shows setup guidance and adds an installed provider', async () => {
  const snapshot: ProviderCatalogResult = {
    providers: [
      { id: 'fixture-native', name: 'Native fixture', kind: 'native', installed: true, added: true },
      { id: 'fixture-acp', name: 'ACP fixture', kind: 'acp', installed: true, added: false },
      { id: 'fixture-missing', name: 'Missing fixture', kind: 'acp', installed: false, added: false,
        packageName: 'fixture-missing@1.0.0', installUrl: 'https://example.com/setup' },
    ],
    registryUnavailable: false,
  };
  const calls: Array<{ method?: string; url: string; token: string | null; body?: string }> = [];
  const client = createNexusClient({
    baseUrl: 'https://example.com',
    token: 'fixture-token',
    fetchImpl: Object.assign(async (...[input, init]: Parameters<typeof fetch>) => {
      calls.push({ method: init?.method, url: String(input), token: new Headers(init?.headers).get('authorization'),
        body: init?.body as string | undefined });
      return Response.json(init?.method === 'POST' ? { ok: true } : snapshot);
    }, { preconnect: () => {} }),
  });

  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(<NexusProvider client={client}><ProviderCatalogCard /></NexusProvider>);
  });
  try {
    expect(calls).toEqual([]);
    const browse = tree.root.findAllByType('button').find((button) => button.props['aria-expanded'] === false);
    expect(browse?.children).toContain('+ Provider');
    await act(async () => { browse!.props.onClick(); });
    const rendered = JSON.stringify(tree.toJSON());
    expect(rendered).toContain('Native fixture');
    expect(rendered).toContain('ACP fixture');
    expect(rendered).toContain('Not installed');
    expect(rendered).toContain('fixture-missing@1.0.0');
    expect(tree.root.findByType('a').props.href).toBe('https://example.com/setup');
    const addButtons = tree.root.findAllByType('button').filter((button) => button.props['aria-label']?.startsWith('Add '));
    expect(addButtons.map((button) => button.props['aria-label'])).toEqual(['Add ACP fixture']);

    await act(async () => { addButtons[0]!.props.onClick(); });
    expect(calls).toEqual([
      { method: 'GET', url: 'https://example.com/v1/acp/provider-catalog', token: 'Bearer fixture-token', body: undefined },
      { method: 'POST', url: 'https://example.com/v1/acp/provider-catalog', token: 'Bearer fixture-token',
        body: JSON.stringify({ id: 'fixture-acp' }) },
    ]);
    expect(JSON.stringify(tree.toJSON())).toContain('Provider added.');
    expect(tree.root.findAllByType('code').map((node) => node.children.join(''))).toContain('eln acp test --backend fixture-acp');
  } finally {
    await act(async () => { tree.unmount(); });
  }
});

test('prerenders with the catalog closed and no daemon client', () => {
  expect(renderToStaticMarkup(<ProviderCatalogCard />)).toContain('+ Provider');
});
