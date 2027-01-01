'use client';

// §3.6 (2026-05-10) — Settings card consumer for FU.A3 multi-host
// hot-reload (#2118). Lets users add/remove Anthropic / Gemini / vLLM
// / Ollama hosts at runtime without editing `ELANOUS_LLM_HOSTS` JSON.
//
// Architecture (from BACKLOG §3.6 + FU.A3):
//   - GET  /v1/llm/hosts → list with `source: 'override'|'env'|'legacy'`.
//     `apiKey` is `[redacted]` on the wire — daemon-side guard against
//     accidental exposure in DevTools / screenshots.
//   - PUT  /v1/llm/hosts (full replace) → installs an in-memory override
//     for the daemon's host resolver. Restart reverts to env / legacy.
//   - DELETE /v1/llm/hosts → clear override.
//
// Limitation worth surfacing in the UI: PUT is full-replace, and the
// existing Anthropic apiKey shows up as `[redacted]` on GET — meaning
// we can't preserve it across an Add/Remove without asking the user
// to re-enter. Hint text spells this out so dogfood doesn't surprise.

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useDaemon } from '../providers/DaemonProvider';
import { Button } from '../ui/button';
import { PlainError } from '@/components/shell/PlainError';
import { useWords } from '@/lib/screen-words';
import { SELECT_CLASS, SettingsCard } from './SettingsCard';
import { Input } from '../ui/input';
import {
  type LlmHostConfig,
  type LlmHostKind,
  type LlmHostsResponse,
} from '@/lib/daemon-client';

// RFC #2161 Phase 4 — `'anthropic'` kind renamed to
// `'anthropic-openai-wrap'` so it's clearly distinguished from the
// canonical 'anthropic' provider in the registry catalog. The daemon
// still accepts the legacy alias for one release with a deprecation
// warning surfaced via the GET response's `deprecations` field.
const KIND_OPTIONS: ReadonlyArray<LlmHostKind> = [
  'lm-studio',
  'vllm',
  'ollama',
  'anthropic-openai-wrap',
];

const KIND_DEFAULT_ENDPOINT: Record<LlmHostKind, string> = {
  'lm-studio': 'http://localhost:1234',
  vllm: 'http://localhost:8000',
  ollama: 'http://localhost:11434',
  'anthropic-openai-wrap': 'https://api.anthropic.com',
};

interface CardState {
  status: 'idle' | 'loading' | 'ok' | 'error';
  data?: LlmHostsResponse;
  error?: string;
}

export function LlmHostsCard() {
  const t = useWords();
  const { client, config } = useDaemon();
  const [state, setState] = useState<CardState>({ status: 'idle' });
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<LlmHostKind>('anthropic-openai-wrap');
  const [endpoint, setEndpoint] = useState(KIND_DEFAULT_ENDPOINT['anthropic-openai-wrap']);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!config.baseUrl) {
      setState({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setState({ status: 'loading' });
    void (async () => {
      try {
        const res = await client.getLlmHosts();
        if (!cancelled) setState({ status: 'ok', data: res });
      } catch (e) {
        if (!cancelled) {
          setState({
            status: 'error',
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, config.baseUrl, refreshNonce]);

  const refresh = useCallback(() => setRefreshNonce((n) => n + 1), []);

  const onKindChange = useCallback((next: LlmHostKind) => {
    setKind(next);
    setEndpoint(KIND_DEFAULT_ENDPOINT[next]);
  }, []);

  const handleAdd = useCallback(async () => {
    const cleanName = name.trim();
    const cleanEndpoint = endpoint.trim();
    const cleanKey = apiKey.trim();
    if (!cleanName || !cleanEndpoint) {
      toast.error(t('Enter a name and an address.'));
      return;
    }
    if (kind === 'anthropic-openai-wrap' && !cleanKey) {
      toast.error(t('This kind needs an API key.'));
      return;
    }
    setBusy(true);
    try {
      const current = state.data?.hosts ?? [];
      // Strip `apiKey: '[redacted]'` markers so daemon validation
      // doesn't reject — we lose existing Anthropic keys here, which
      // the hint text below warns about.
      const next: LlmHostConfig[] = [
        ...current
          .filter((h) => h.name !== cleanName)
          .map((h) => {
            const base: LlmHostConfig = {
              name: h.name,
              kind: h.kind,
              endpoint: h.endpoint,
            };
            if (h.apiKey && h.apiKey !== '[redacted]') {
              base.apiKey = h.apiKey;
            }
            return base;
          }),
        {
          name: cleanName,
          kind,
          endpoint: cleanEndpoint,
          ...(cleanKey ? { apiKey: cleanKey } : {}),
        },
      ];
      await client.setLlmHosts(next);
      toast.success(t('Added {name}', { name: cleanName }));
      setName('');
      setApiKey('');
      setShowAdd(false);
      refresh();
    } catch (e) {
      toast.error(t('Not saved. Try again in a moment.'), { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }, [client, name, kind, endpoint, apiKey, state.data, refresh, t]);

  const handleRemove = useCallback(
    async (target: string) => {
      setBusy(true);
      try {
        const current = state.data?.hosts ?? [];
        const next: LlmHostConfig[] = current
          .filter((h) => h.name !== target)
          .map((h) => {
            const base: LlmHostConfig = {
              name: h.name,
              kind: h.kind,
              endpoint: h.endpoint,
            };
            if (h.apiKey && h.apiKey !== '[redacted]') {
              base.apiKey = h.apiKey;
            }
            return base;
          });
        await client.setLlmHosts(next);
        toast.success(t('Removed {name}', { name: target }));
        refresh();
      } catch (e) {
        toast.error(t('Not saved. Try again in a moment.'), { description: e instanceof Error ? e.message : String(e) });
      } finally {
        setBusy(false);
      }
    },
    [client, state.data, refresh, t],
  );

  const handleReset = useCallback(async () => {
    setBusy(true);
    try {
      await client.clearLlmHosts();
      toast.success(t('Back to the servers from the start-up settings'));
      refresh();
    } catch (e) {
      toast.error(t('Not saved. Try again in a moment.'), { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }, [client, refresh, t]);

  if (!config.baseUrl) return null;

  const data = state.data;

  return (
    <SettingsCard
      data-testid="llm-hosts-card"
      title={t('AI servers of your own')}
      lead={t('Addresses of AI servers Elanous may use, on this computer or elsewhere.')}
      actions={(
        <>
          {data && <span data-testid="llm-hosts-source-badge">{t(data.source === 'override' ? 'Set here' : 'From the start-up settings')}</span>}
          <span data-testid="llm-hosts-count">
            {data ? t('{count} servers', { count: data.count }) : state.status === 'loading' ? t('Loading…') : ''}
          </span>
          <Button
            variant="outline"
            onClick={refresh}
            disabled={state.status === 'loading' || busy}
            data-testid="llm-hosts-refresh"
          >
            {t('Refresh')}
          </Button>
        </>
      )}
    >
      <div className="space-y-3 text-sm">
        {/* RFC #2161 Phase 4 — server flags legacy `'anthropic'` kind
            usage. Yellow banner so users migrate before the next
            release removes the alias. */}
        {data?.deprecations && data.deprecations.length > 0 && (
          <div
            className="text-xs text-amber-700 dark:text-amber-400"
            data-testid="llm-hosts-deprecations"
          >
            <p className="font-medium">{t('These still work, but will be removed in a later version:')}</p>
            <ul className="ml-4 list-disc">
              {data.deprecations.map((msg) => (
                <li key={msg} className="font-mono text-[11px]">
                  {msg}
                </li>
              ))}
            </ul>
          </div>
        )}
        {state.status === 'error' && (
          <PlainError data-testid="llm-hosts-error" raw={state.error}>{t('Could not read the list of servers. Press Refresh to try again.')}</PlainError>
        )}
        {data && data.hosts.length === 0 && (
          <p className="text-muted-foreground">
            {t('No server yet. Add one to use an AI that runs somewhere else.')}
          </p>
        )}
        {data && data.hosts.length > 0 && (
          <ul className="divide-y divide-border" data-testid="llm-hosts-list">
            {data.hosts.map((h) => (
              <li
                key={h.name}
                className="flex items-center gap-2 py-2 first:pt-0"
                data-testid={`llm-host-row-${h.name}`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <span>{h.name}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {h.kind}
                    </span>
                    {h.apiKey === '[redacted]' && (
                      <span
                        className="text-xs font-normal text-emerald-700 dark:text-emerald-400"
                        title={t('A key is saved. It is never shown here.')}
                        data-testid={`llm-host-key-badge-${h.name}`}
                      >
                        {t('Key saved')}
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">
                    {h.endpoint}
                  </div>
                </div>
                {data.source === 'override' && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      void handleRemove(h.name);
                    }}
                    disabled={busy}
                    data-testid={`llm-host-remove-${h.name}`}
                  >
                    {t('Remove')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            variant="outline"
            onClick={() => setShowAdd((v) => !v)}
            disabled={busy}
            data-testid="llm-hosts-add-toggle"
          >
            {showAdd ? t('Cancel') : t('Add a server')}
          </Button>
          {data?.source === 'override' && (
            <Button
              variant="ghost"
              onClick={() => {
                void handleReset();
              }}
              disabled={busy}
              data-testid="llm-hosts-reset"
            >
              {t('Back to the start-up settings')}
            </Button>
          )}
        </div>

        {showAdd && (
          <div
            className="space-y-2 border-t border-border pt-3"
            data-testid="llm-hosts-add-form"
          >
            <label className="block space-y-1 text-xs">
              <span className="font-medium">{t('Name')}</span>
              <Input
                value={name}
                placeholder="anthropic-cloud"
                onChange={(e) => setName(e.target.value)}
                data-testid="llm-hosts-add-name"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium">{t('Kind')}</span>
              <select
                value={kind}
                onChange={(e) => onKindChange(e.target.value as LlmHostKind)}
                className={SELECT_CLASS}
                data-testid="llm-hosts-add-kind"
              >
                {KIND_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium">{t('Address')}</span>
              <Input
                value={endpoint}
                placeholder="https://"
                onChange={(e) => setEndpoint(e.target.value)}
                data-testid="llm-hosts-add-endpoint"
              />
            </label>
            {kind === 'anthropic-openai-wrap' && (
              <label className="block space-y-1 text-xs">
                <span className="font-medium">{t('API key')}</span>
                <Input
                  type="password"
                  value={apiKey}
                  placeholder="sk-ant-…"
                  onChange={(e) => setApiKey(e.target.value)}
                  data-testid="llm-hosts-add-apikey"
                />
              </label>
            )}
            <Button
              variant="outline"
              onClick={() => {
                void handleAdd();
              }}
              disabled={busy || !name.trim() || !endpoint.trim()}
              data-testid="llm-hosts-add-submit"
            >
              {busy ? t('Saving…') : t('Save')}
            </Button>
          </div>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        {t('Kept until Elanous restarts. To keep it for good, set this in the start-up settings:')} <code className="rounded bg-muted px-1">ELANOUS_LLM_HOSTS</code>.{' '}
        {t('Adding or removing a server writes the whole list again, and saved keys of the other servers are lost: enter them again.')}
      </p>
    </SettingsCard>
  );
}
