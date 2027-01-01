'use client';

// RFC #2161 Phase 7 (2026-05-11) — Settings card for the registry
// catalog (Layer A) + resolved live state (Layer B).
//
// Shows the canonical provider list + per-provider model list grouped
// by family, with capability badges driven by the registry catalog.
// Refresh button triggers the on-demand discovery run (Phase 6) so
// the card stays current with the upstream `/v1/models` endpoints.
//
// Sibling card to ProviderCapabilityCard (legacy `/v1/providers` view).
// Phase 8 cleanup retires the legacy endpoint and lets this card take
// over the capability matrix display.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Minus, RefreshCw } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { PlainError } from '@/components/shell/PlainError';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';
import { useResolvedView } from '@/lib/showroom/use-resolved-view';

const CAPABILITY_GLYPH: Record<string, string> = {
  skills: '🛠️',
  toolRestrictions: '🔒',
  structuredOutput: '📋',
  thinkingControl: '💭',
  effortControl: '⚙️',
  sessionResume: '↩️',
  mcp: '🧩',
  hooks: '🪝',
  agents: '🤖',
  envInjection: '🔑',
  costControl: '💰',
  fallbackModel: '🔁',
  sandbox: '🧱',
  multiHostFanout: '🌐',
};

interface DiscoveryRunStatus {
  state: 'idle' | 'running' | 'ok' | 'error';
  detail?: string;
}

type ViewMode = 'list' | 'matrix';

export function LlmCatalogCard() {
  const t = useWords();
  const { client, config } = useDaemon();
  const view = useResolvedView(client);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [discoveryStatus, setDiscoveryStatus] = useState<DiscoveryRunStatus>({ state: 'idle' });
  const [viewMode, setViewMode] = useState<ViewMode>('list');

  // FU A4 — capability matrix view derives the column set from the
  // first provider's capability map. All catalog providers ship the
  // same shape (PROVIDER_CAPABILITIES_NONE template), so the column
  // order stays stable.
  const capabilityKeys = useMemo<string[]>(() => {
    const first = view.providers[0];
    if (!first) return [];
    return Object.keys(first.capabilities).sort();
  }, [view.providers]);

  // Auto-collapse all providers on first paint so the card opens compact.
  useEffect(() => {
    if (view.providers.length > 0 && Object.keys(expanded).length === 0) {
      const init: Record<string, boolean> = {};
      for (const p of view.providers) init[p.id] = false;
      setExpanded(init);
    }
  }, [view.providers, expanded]);

  const toggle = useCallback((id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const refresh = useCallback(async () => {
    setDiscoveryStatus({ state: 'running' });
    try {
      const url = `${config.baseUrl?.replace(/\/$/, '') ?? ''}/v1/registry/discovery`;
      const headers: Record<string, string> = {};
      if (config.token) headers.authorization = `Bearer ${config.token}`;
      const res = await fetch(url, { method: 'POST', headers });
      if (!res.ok) {
        setDiscoveryStatus({ state: 'error', detail: `HTTP ${res.status}` });
        return;
      }
      await view.reload();
      setDiscoveryStatus({ state: 'ok' });
    } catch (e) {
      setDiscoveryStatus({
        state: 'error',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }, [config.baseUrl, config.token, view]);

  return (
    <SettingsCard
      data-testid="llm-catalog-card"
      title={t('Every AI model Elanous knows')}
      actions={(
        <>
          <span data-testid="llm-catalog-summary">
            {view.loading
              ? t('Loading…')
              : t('{providers} providers · {models} models', { providers: view.providers.length, models: view.models.length })}
          </span>
          <button
            type="button"
            onClick={() => setViewMode((m) => (m === 'list' ? 'matrix' : 'list'))}
            aria-label={t('Show as a list or as a table')}
            data-testid="llm-catalog-view-toggle"
            className="h-8 rounded-lg px-2.5 text-[13px] font-medium text-foreground hover:bg-muted"
          >
            {viewMode === 'list' ? t('Table') : t('List')}
          </button>
          <button
            type="button"
            onClick={refresh}
            disabled={discoveryStatus.state === 'running' || view.loading}
            aria-label={t('Look for new models')}
            title={t('Look for new models')}
            data-testid="llm-catalog-refresh"
            className="rounded-lg p-1.5 hover:bg-muted"
          >
            <RefreshCw className={`h-4 w-4 ${discoveryStatus.state === 'running' ? 'animate-spin' : ''}`} />
          </button>
        </>
      )}
    >

      {view.error && (
        <PlainError data-testid="llm-catalog-error">{t('Could not read the list of models. Press the round arrow to try again.')}</PlainError>
      )}
      {discoveryStatus.state === 'error' && (
        <PlainError>{t('Could not look for new models. Try again in a moment.')}</PlainError>
      )}
      {discoveryStatus.state === 'ok' && (
        <p className="text-xs text-muted-foreground">
          {t('The list is up to date.')}
        </p>
      )}

      {view.providers.length > 0 && viewMode === 'matrix' && (
        <div
          className="overflow-x-auto"
          data-testid="llm-catalog-matrix"
        >
          <table className="min-w-full text-[11px]">
            <thead className="bg-muted">
              <tr>
                <th className="sticky left-0 z-10 bg-muted px-2 py-1 text-left font-medium">
                  {t('Provider')}
                </th>
                {capabilityKeys.map((k) => (
                  <th
                    key={k}
                    className="px-1.5 py-1 text-center font-medium uppercase text-muted-foreground"
                    title={t(k)}
                  >
                    {CAPABILITY_GLYPH[k] ?? k.slice(0, 3)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.providers.map((p) => (
                <tr
                  key={p.id}
                  className="border-t border-border/40"
                  data-testid={`llm-catalog-matrix-row-${p.id}`}
                >
                  <td className="sticky left-0 z-10 bg-card px-2 py-1 font-mono text-[11px]">
                    {p.id}
                  </td>
                  {capabilityKeys.map((k) => {
                    const v = (p.capabilities as Record<string, boolean>)[k];
                    return (
                      <td
                        key={k}
                        className="px-1.5 py-1 text-center"
                        title={`${t(p.displayName)} · ${t(k)}: ${v ? t('yes') : t('no')}`}
                      >
                        {v ? (
                          <Check className="mx-auto h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Minus className="mx-auto h-3 w-3 text-muted-foreground/50" />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {view.providers.length > 0 && viewMode === 'list' && (
        <ul
          className="divide-y divide-border"
          data-testid="llm-catalog-provider-list"
        >
          {view.providers.map((p) => {
            const models = view.modelsByProvider(p.id);
            const isOpen = expanded[p.id] ?? false;
            const capFlags = Object.entries(p.capabilities)
              .filter(([, v]) => v === true)
              .map(([k]) => k);
            return (
              <li key={p.id} data-testid={`llm-catalog-provider-${p.id}`}>
                <button
                  type="button"
                  onClick={() => toggle(p.id)}
                  aria-expanded={isOpen}
                  className="flex w-full items-start justify-between gap-2 py-2 text-left rounded hover:bg-muted"
                  data-testid={`llm-catalog-provider-toggle-${p.id}`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 text-sm font-medium">
                      {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      <span>{p.displayName}</span>
                    </div>
                    <div className="pl-4 text-[11px] text-muted-foreground">
                      {capFlags.map((key) => t(key)).join(' · ')}
                    </div>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t('{count} models', { count: models.length })}
                  </span>
                </button>
                {isOpen && (
                  <ul
                    className="pb-2 pl-4"
                    data-testid={`llm-catalog-models-${p.id}`}
                  >
                    {models.length === 0 && (
                      <li className="py-1 text-[11px] text-muted-foreground">
                        {t('No models for this provider.')}
                      </li>
                    )}
                    {models.map((m) => (
                      <li
                        key={m.id}
                        className="flex items-center justify-between gap-2 py-0.5 font-mono text-[11px]"
                        data-testid={`llm-catalog-model-${m.id}`}
                      >
                        <span className="truncate" title={m.id}>
                          {m.id}
                        </span>
                        <span className="shrink-0 text-muted-foreground">
                          {m.contextSize ? `${Math.round(m.contextSize / 1000)}k ctx` : '—'}
                          {m.pricing
                            ? ` · $${m.pricing.inputPerMTok}/$${m.pricing.outputPerMTok}`
                            : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </SettingsCard>
  );
}
