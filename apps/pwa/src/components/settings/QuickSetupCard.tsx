'use client';

// PWA mirror PR 2 + PR 3 — Chat backend Quick Setup card.
//
// Mirrors the TUI Settings tab's Quick Setup card (g.2) for mobile /
// iOS / remote PWA users. PR 3 adds the refresh button (`r` key
// mirror) + chat backend swap dropdown (`global.chat.defaultBackend`
// switch via existing PUT /v1/config/switches/:id endpoint).
//
// Data source = GET /v1/nexus/chat-backend-detection (PR 1 endpoint).

import { useCallback, useEffect, useState } from 'react';
import type {
  ChatBackendDetection,
  ChatBackendEntry,
  ChatBackendKind,
} from '@/nexus/client';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { Button } from '@/components/ui/button';
import { PlainError } from '@/components/shell/PlainError';
import { useWords } from '@/lib/screen-words';
import { SELECT_CLASS, SettingsCard } from './SettingsCard';

type CardState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; snapshot: ChatBackendDetection }
  | { status: 'error'; error: string };

type SwapState =
  | { status: 'idle' }
  | { status: 'mutating'; target: ChatBackendKind }
  | { status: 'error'; error: string };

const SWAP_OPTIONS: readonly { value: ChatBackendKind; label: string }[] = [
  { value: 'none',         label: 'Choose for me' },
  { value: 'codex',        label: 'OpenAI Codex (ChatGPT sign-in or API key)' },
  { value: 'claude-code',  label: 'Claude Code (its own sign-in)' },
];

export function QuickSetupCard() {
  const t = useWords();
  const client = useOptionalNexusClient();
  const [state, setState] = useState<CardState>({ status: 'idle' });
  const [swap, setSwap] = useState<SwapState>({ status: 'idle' });
  // Hydration safety: SSR has no NexusProvider, so `client` is null
  // server-side. Returning `null` server-side and a `<section>`
  // client-side made React #418 (hydration mismatch). Defer the
  // null-check until after mount so the FIRST client render still
  // matches the SSR HTML (both render `null`); the second render
  // (post-effect) is a normal update, not a hydration step.
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const refresh = useCallback(async () => {
    if (!client) return;
    setState({ status: 'loading' });
    try {
      const snapshot = await client.getChatBackendDetection();
      setState({ status: 'ok', snapshot });
    } catch (err) {
      setState({ status: 'error', error: (err as Error).message });
    }
  }, [client]);

  const swapBackend = useCallback(async (target: ChatBackendKind) => {
    if (!client) return;
    setSwap({ status: 'mutating', target });
    try {
      await client.putSwitch('global.chat.defaultBackend', { value: target });
      // Re-fetch so the displayed `detection.backend` reflects the
      // newly-saved switch (auto-detect runs on next NEXUS boot;
      // detection itself doesn't change because env / OAuth haven't —
      // but the user expects to see the chosen value reflected).
      await refresh();
      setSwap({ status: 'idle' });
    } catch (err) {
      setSwap({ status: 'error', error: (err as Error).message });
    }
  }, [client, refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // SSG-safe: NexusProvider 미mount (next build prerender) 시 silent hide.
  // Also pre-mount client guard above prevents hydration mismatch.
  if (!mounted || !client) return null;

  return (
    <SettingsCard
      data-testid="quick-setup-card"
      title={t('Chat AI')}
      lead={t('Which AI answers in chat. One is enough.')}
      actions={(
        <Button
          data-testid="quick-setup-refresh"
          variant="outline"
          disabled={state.status === 'loading'}
          onClick={() => void refresh()}
          title={t('Looks again for sign-ins and keys on this computer')}
        >
          {state.status === 'loading' ? '…' : t('Refresh')}
        </Button>
      )}
    >
      {(state.status === 'idle' || state.status === 'loading') && (
        <p data-testid="quick-setup-loading" className="text-sm text-muted-foreground">
          {t('Loading…')}
        </p>
      )}

      {state.status === 'error' && (
        <PlainError data-testid="quick-setup-error" raw={state.error}>
          {t('Could not see which AI is ready. Press Refresh to try again.')}
        </PlainError>
      )}

      {state.status === 'ok' && (
        <CardBody
          snapshot={state.snapshot}
          swap={swap}
          onSwap={swapBackend}
        />
      )}
    </SettingsCard>
  );
}

interface CardBodyProps {
  snapshot: ChatBackendDetection;
  swap: SwapState;
  onSwap: (target: ChatBackendKind) => void;
}

function CardBody({ snapshot, swap, onSwap }: CardBodyProps) {
  const t = useWords();
  const wired = snapshot.detection.backend !== 'none';
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <label className="block text-xs font-medium" htmlFor="quick-setup-swap">{t('AI for new chats')}</label>
        <select
          id="quick-setup-swap"
          data-testid="quick-setup-swap"
          value={snapshot.detection.backend}
          disabled={swap.status === 'mutating'}
          onChange={(e) => onSwap(e.target.value as ChatBackendKind)}
          className={SELECT_CLASS}
        >
          {SWAP_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {t(opt.label)}
            </option>
          ))}
        </select>
        {swap.status === 'mutating' && (
          <p className="text-xs text-muted-foreground">{t('Saving…')} <code>{swap.target}</code></p>
        )}
        {swap.status === 'error' && (
          <PlainError data-testid="quick-setup-swap-error" raw={swap.error}>{t('Not changed. Try again in a moment.')}</PlainError>
        )}
        <p className="text-xs text-muted-foreground">{t('Used from the next new chat. Chats that are already open keep their AI.')}</p>
      </div>

      <div data-testid="quick-setup-status" className="text-xs text-muted-foreground">
        {wired ? (
          <>{t('In use now:')} <code className="rounded bg-muted px-1 font-mono text-foreground">{snapshot.detection.backend}</code> ({snapshot.detection.source})</>
        ) : t('None is ready yet. Sign in to one of these:')}
      </div>

      <ul className="divide-y divide-border" data-testid="quick-setup-entries">
        {snapshot.entries.map((entry) => (
          <ProviderRow
            key={entry.provider}
            entry={entry}
            wired={snapshot.detection.backend === entry.provider}
          />
        ))}
      </ul>

      <p className="text-xs text-muted-foreground">
        {t('Grok, Kimi, Qwen, GLM and DeepSeek are chosen in the terminal:')}{' '}
        <code className="rounded bg-muted px-1">elanous legacy</code>
      </p>
    </div>
  );
}

/** What to do for one way, in the person's language; the service's own line is written for a Korean terminal. */
export function pathHint(path: ChatBackendEntry['paths'][number], t: ReturnType<typeof useWords>): string {
  if (path.tag === 'OAuth') return t('Run “elanous login codex” in a terminal. The quickest way, about 30 seconds.');
  if (path.tag.endsWith('_API_KEY')) return t('Set {name} as an environment variable on this computer.', { name: path.tag });
  return path.hint;
}

function ProviderRow({
  entry,
  wired,
}: {
  entry: ChatBackendEntry;
  wired: boolean;
}) {
  const t = useWords();
  return (
    <li
      data-testid={`quick-setup-provider-${entry.provider}`}
      data-wired={wired ? 'true' : 'false'}
      className="py-2 first:pt-0 last:pb-0"
    >
      <div className="flex items-baseline justify-between gap-2 text-sm font-medium">
        <span>{entry.label}</span>
        {wired && <span className="text-xs font-normal text-emerald-700 dark:text-emerald-400">{t('In use')}</span>}
      </div>
      <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
        {entry.paths.map((p) => (
          <li
            key={p.tag}
            data-testid={`quick-setup-path-${entry.provider}-${p.tag}`}
            data-detected={p.detected ? 'true' : 'false'}
            className="flex gap-2"
          >
            <span className={`shrink-0 ${p.detected ? 'text-emerald-700 dark:text-emerald-400' : ''}`}>{p.detected ? t('Found') : t('Not found')}</span>
            <span className="shrink-0 font-mono text-[11px]">{p.tag}</span>
            <span className="min-w-0">{pathHint(p, t)}</span>
          </li>
        ))}
      </ul>
    </li>
  );
}
