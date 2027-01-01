'use client';

// BACKLOG #2 — Platform connections card.
//
// 6-row Badge list showing whether the user has wired credentials /
// config for each integration channel (Discord, Telegram, Pushcut,
// ACP, Tailscale share). Reads GET /v1/platforms (sync · 30s
// refetch). Connected rows show a brief detail; not-configured
// rows show the setup hint.

import { CheckCircle2, Circle, RefreshCw } from 'lucide-react';
import type { PlatformEntry } from '@/nexus/client';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { usePlatforms } from '@/nexus/hooks/use-platforms';
import { PlainError } from '@/components/shell/PlainError';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

export function PlatformConnectionsCard() {
  // Mirror QuickSetupCard's gating — when no Nexus client is in
  // context (SSR / dev without a daemon), the card is silently absent
  // rather than rendering an error.
  const client = useOptionalNexusClient();
  if (!client) return null;

  return <PlatformConnectionsCardInner />;
}

function PlatformConnectionsCardInner() {
  const t = useWords();
  const { data, isLoading, error, refetch, isFetching } = usePlatforms();

  const platforms = data?.platforms ?? [];
  const connectedCount = platforms.filter((p) => p.status === 'connected').length;

  return (
    <SettingsCard
      data-testid="platform-connections-card"
      title={t('Connected services')}
      actions={(
        <>
          <span data-testid="platform-summary">
            {data ? t('{count} of {total} connected', { count: connectedCount, total: platforms.length }) : isLoading ? t('Loading…') : ''}
          </span>
          <button
            type="button"
            onClick={() => refetch()}
            disabled={isFetching}
            aria-label={t('Check the connections again')}
            title={t('Check the connections again')}
            className="rounded-lg p-1.5 hover:bg-muted"
          >
            <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
          </button>
        </>
      )}
    >
      {error && (
        <PlainError raw={error instanceof Error ? error.message : null}>
          {t('Could not read the list of services. Press the round arrow to try again.')}
        </PlainError>
      )}

      {data && (
        <ul className="divide-y divide-border" role="list">
          {platforms.map((p) => (
            <PlatformRow key={p.id} entry={p} />
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

interface PlatformRowProps {
  entry: PlatformEntry;
}

export function PlatformRow({ entry }: PlatformRowProps) {
  const t = useWords();
  const connected = entry.status === 'connected';
  return (
    <li
      data-testid={`platform-row-${entry.id}`}
      data-status={entry.status}
      className="flex items-start gap-3 py-2 first:pt-0 last:pb-0"
    >
      <div className="mt-0.5 flex-shrink-0">
        {connected ? (
          <CheckCircle2 className="h-4 w-4 text-green-600" aria-label={t('Connected')} />
        ) : (
          <Circle className="h-4 w-4 text-muted-foreground" aria-label={t('Not connected')} />
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-medium">{entry.label}</span>
          <span className={`shrink-0 text-xs ${connected ? 'text-green-700 dark:text-green-400' : 'text-muted-foreground'}`}>
            {connected ? t('Connected') : t('Not connected')}
          </span>
        </div>
        <div className="text-xs text-muted-foreground">{entry.detail}</div>
        {!connected && entry.hint && (
          <div className="text-xs text-muted-foreground">{entry.hint}</div>
        )}
      </div>
    </li>
  );
}
