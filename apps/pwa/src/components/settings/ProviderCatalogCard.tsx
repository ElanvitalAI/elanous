'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { NexusApiError, type NexusClient } from '@/nexus/client';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import type { ProviderCatalogResult } from '../../../../../src/acp/provider-catalog-contract';

type CatalogClient = Pick<NexusClient, 'getProviderCatalog' | 'addCatalogProvider'>;

function errorText(error: unknown): string {
  if (error instanceof NexusApiError && error.body && typeof error.body === 'object'
    && 'error' in error.body && typeof error.body.error === 'string') {
    return error.body.error;
  }
  return 'Could not contact the daemon. Try again.';
}

function installLink(value: string | undefined): string | undefined {
  try {
    if (value && new URL(value).protocol === 'https:') return value;
  } catch {
    // Ignore malformed links from catalog entries.
  }
}

export function ProviderCatalogCard() {
  const client = useOptionalNexusClient();
  const [open, setOpen] = useState(false);

  return (
    <section id="providers" aria-label="Agent providers" className="scroll-mt-8 space-y-3 rounded border border-border bg-card p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Agent providers</h2>
        <Button type="button" variant="outline" className="min-h-11" aria-expanded={open}
          aria-controls="provider-catalog" onClick={() => setOpen(!open)}>
          {open ? 'Close catalog' : '+ Provider'}
        </Button>
      </header>
      <div id="provider-catalog" hidden={!open}>
        {open && (client
          ? <Catalog client={client} />
          : <p className="text-sm text-muted-foreground">Connect to a daemon to browse providers.</p>)}
      </div>
    </section>
  );
}

function Catalog({ client }: { client: CatalogClient }) {
  const [result, setResult] = useState<{ client: CatalogClient; data: ProviderCatalogResult }>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState<string>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const requestRef = useRef<AbortController | null>(null);
  const data = result?.client === client ? result.data : undefined;

  useEffect(() => {
    const request = new AbortController();
    requestRef.current = request;
    setLoading(true);
    setError('');
    setNotice('');
    setAdding(undefined);
    void client.getProviderCatalog(request.signal).then((data) => {
      if (!request.signal.aborted) setResult({ client, data });
    }, (error: unknown) => {
      if (!request.signal.aborted) setError(errorText(error));
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [client, refresh]);

  async function add(id: string) {
    const request = requestRef.current;
    if (!request || request.signal.aborted || loading || adding) return;
    setAdding(id);
    setError('');
    setNotice('');
    try {
      await client.addCatalogProvider(id, request.signal);
      if (request.signal.aborted) return;
      setResult((current) => current?.client !== client ? current : {
        client,
        data: { ...current.data, providers: current.data.providers.map((provider) => (
          provider.id === id ? { ...provider, added: true } : provider
        )) },
      });
      setNotice('Provider added. Sign in using the provider’s CLI, then verify the connection.');
    } catch (error) {
      if (!request.signal.aborted) setError(errorText(error));
    } finally {
      if (!request.signal.aborted) setAdding(undefined);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Installation is checked on the daemon host.</p>
        <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={loading || !!adding}
          onClick={() => setRefresh((value) => value + 1)}>Refresh installation status</Button>
      </div>
      {loading && <p role="status" className="text-sm">Loading providers…</p>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {data?.registryUnavailable && <p className="text-sm">The ACP Registry is unavailable. Refresh to retry.</p>}
      {data && data.providers.length === 0 && <p className="text-sm">No providers available.</p>}
      <ul className="divide-y divide-border" aria-label="Provider catalog">
        {data?.providers.map((provider) => {
          const href = installLink(provider.installUrl);
          return (
            <li key={provider.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
              <div className="min-w-0 space-y-1">
                <p className="break-words text-sm font-medium">{provider.name}</p>
                <p className="text-xs text-muted-foreground">
                  {provider.kind === 'native' ? 'Native' : 'ACP'} · {provider.installed ? 'Installed' : 'Not installed'}
                </p>
                {!provider.installed && provider.packageName && (
                  <p className="break-all text-xs">Install package <code>{provider.packageName}</code> on the daemon host.</p>
                )}
                {!provider.installed && href && (
                  <a href={href} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-xs underline">
                    Provider setup
                  </a>
                )}
                {provider.installed && provider.added && (
                  <p className="break-all text-xs">Verify after sign-in with <code>eln acp test --backend {provider.id}</code>.</p>
                )}
              </div>
              {provider.added
                ? <span className="text-xs text-muted-foreground">Added</span>
                : provider.installed && (
                  <Button type="button" size="sm" className="min-h-11" aria-label={`Add ${provider.name}`}
                    disabled={loading || !!adding} onClick={() => void add(provider.id)}>
                    {adding === provider.id ? 'Adding…' : 'Add'}
                  </Button>
                )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
