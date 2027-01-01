'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';
import { NexusApiError, type NexusClient } from '@/nexus/client';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import type { ProviderCatalogResult } from '../../../../../src/acp/provider-catalog-contract';

type CatalogClient = Pick<NexusClient, 'getProviderCatalog' | 'addCatalogProvider'>;

function errorText(error: unknown): string {
  // Keep transport/provider internals out of the visible sentence. The
  // expandable/raw diagnostic belongs to a deliberate technical surface, not
  // the settings copy that follows the screen language.
  if (error instanceof NexusApiError && error.body && typeof error.body === 'object'
    && 'error' in error.body && typeof error.body.error === 'string' && error.body.error === 'registry-unavailable') {
    return 'The ACP Registry is unavailable. Refresh to retry.';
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
  const t = useWords();
  const client = useOptionalNexusClient();
  const [open, setOpen] = useState(false);

  return (
    <SettingsCard
      id="providers"
      aria-label={t('Agent providers')}
      className="scroll-mt-8"
      title={t('Agent providers')}
      lead={t('Other AI programs Elanous can work with.')}
      actions={(
        <Button type="button" variant="outline" aria-expanded={open}
          aria-controls="provider-catalog" onClick={() => setOpen(!open)}>
          {open ? t('Close catalog') : t('+ Provider')}
        </Button>
      )}
    >
      <div id="provider-catalog" hidden={!open}>
        {open && (client
          ? <Catalog client={client} />
          : <p className="text-sm text-muted-foreground">{t('Connect to a daemon to browse providers.')}</p>)}
      </div>
    </SettingsCard>
  );
}

function Catalog({ client }: { client: CatalogClient }) {
  const t = useWords();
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
        <p className="text-xs text-muted-foreground">{t('Installation is checked on the daemon host.')}</p>
        <Button type="button" variant="outline" disabled={loading || !!adding}
          onClick={() => setRefresh((value) => value + 1)}>{t('Refresh installation status')}</Button>
      </div>
      {loading && <p role="status" className="text-sm">{t('Loading providers…')}</p>}
      {notice && <p role="status" className="text-sm">{t(notice)}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
      {data?.registryUnavailable && <p className="text-sm">{t('The ACP Registry is unavailable. Refresh to retry.')}</p>}
      {data && data.providers.length === 0 && <p className="text-sm">{t('No providers available.')}</p>}
      <ul className="divide-y divide-border" aria-label={t('Provider catalog')}>
        {data?.providers.map((provider) => {
          const href = installLink(provider.installUrl);
          return (
            <li key={provider.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
              <div className="min-w-0 space-y-1">
                <p className="break-words text-sm font-medium">{provider.name}</p>
                <p className="text-xs text-muted-foreground">
                  {provider.kind === 'native' ? t('Built in') : 'ACP'} · {provider.installed ? t('Installed') : t('Not installed')}
                </p>
                {!provider.installed && provider.packageName && (
                  <p className="break-all text-xs">{t('Install this package on the daemon host:')} <code>{provider.packageName}</code></p>
                )}
                {!provider.installed && href && (
                  <a href={href} target="_blank" rel="noreferrer" className="text-xs text-link underline underline-offset-4">
                    {t('Provider setup')}
                  </a>
                )}
                {provider.installed && provider.added && (
                  <p className="break-all text-xs">{t('Verify after sign-in with')} <code>eln acp test --backend {provider.id}</code></p>
                )}
              </div>
              {provider.added
                ? <span className="text-xs text-muted-foreground">{t('Added')}</span>
                : provider.installed && (
                  <Button type="button" variant="outline" aria-label={t('Add {name}', { name: provider.name })}
                    disabled={loading || !!adding} onClick={() => void add(provider.id)}>
                    {adding === provider.id ? t('Adding…') : t('Add')}
                  </Button>
                )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
