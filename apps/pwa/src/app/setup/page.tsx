'use client';

// PWA `/setup` Phase 1 (2026-05-19) — LLM provider 첫 셋업 page.
//
// v2 단순화: 단일 화면. provider grid → 선택 시 inline ApiKeyField → Save.
// 성공 시 `/setup/done` 으로 이동 (Phase 2). 실패 시 inline error.

import { useRouter } from 'next/navigation';
import { useWords } from '@/lib/screen-words';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { PlainError } from '@/components/shell/PlainError';
import { PwaRolePicker } from '@/components/shell/PwaRolePicker';
import { AnswerDepthCard } from '@/components/settings/AnswerDepthCard';
import { ApiKeyField, validateApiKey } from '@/components/ui/api-key-field';
import { OAuthPasteBack } from '@/components/ui/oauth-paste-back';
import { Button } from '@/components/ui/button';
import type {
  LlmProviderEntry,
  LlmProvidersResponse,
  SetLlmProviderBody,
} from '@/nexus/client';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { cn } from '@/lib/utils';
import { DaemonClient, type CodexLoginStatus } from '@/lib/daemon-client';
import { loadDaemonConfig } from '@/lib/daemon-config';

type LoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; snapshot: LlmProvidersResponse }
  | { status: 'error'; message: string };

type SubmitState =
  | { status: 'idle' }
  | { status: 'mutating' }
  | { status: 'error'; message: string };

const KEY_PREFIX_BY_PROVIDER: Record<string, string | readonly string[] | undefined> = {
  anthropic: 'sk-ant-',
  gemini: ['AQ.', 'AIza'], // new keys since 2026-05 · older ones
  openai: 'sk-',
  // grok / openai-codex / kimi / qwen / glm 은 prefix 강제 없음 (사용자 키
  // 형식이 provider 측 변경에 자주 노출 — minLength 만 검증).
};

function buildValidation(provider: string) {
  const prefix = KEY_PREFIX_BY_PROVIDER[provider];
  return prefix ? { prefix, minLength: 16 } : { minLength: 16 };
}

const CODEX_ERROR_TEXT: Record<string, string> = {
  timeout: 'Sign-in did not finish within 5 minutes. Please try again.',
  'authorization-denied': 'Sign-in was denied. Please try again.',
  'browser-unavailable': 'Could not start browser sign-in. Try a device code.',
  'port-unavailable': 'Port 1455 is already in use. Try a device code.',
  'token-exchange': 'Signed in, but could not receive a token. Please try again.',
  'device-code-failed': 'Could not get a device code. Check your network and try again.',
  'device-poll-failed': 'Connection lost while checking sign-in. Please try again.',
  'config-save-failed': 'Signed in, but could not save settings. Please try again.',
};

export default function SetupPage() {
  const t = useWords();
  const router = useRouter();
  const client = useOptionalNexusClient();

  const [mounted, setMounted] = useState(false);
  const [load, setLoad] = useState<LoadState>({ status: 'idle' });
  const [loadingSince, setLoadingSince] = useState(() => Date.now());
  const [loadingSeconds, setLoadingSeconds] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [submit, setSubmit] = useState<SubmitState>({ status: 'idle' });
  const [codex, setCodex] = useState<CodexLoginStatus>({ state: 'idle' });
  const [codexMode, setCodexMode] = useState<'browser' | 'device' | 'paste'>('device');
  // The browser login calls back to localhost:1455 on the daemon's machine — only usable when this page is on that machine.
  const [codexLocal, setCodexLocal] = useState(false);
  const [codexError, setCodexError] = useState('');
  const [copyHint, setCopyHint] = useState('');
  const [startingCodex, setStartingCodex] = useState(false);
  const loginClient = useMemo(() => mounted ? new DaemonClient(loadDaemonConfig()) : null, [mounted]);

  useEffect(() => {
    if (!mounted) return;
    // SSH -L makes the browser URL look local even though localhost:1455 belongs to
    // the browser host, not the Nexus host. The link marker only chooses a UI flow.
    const remote = new URLSearchParams(window.location.search).get('remote') === '1';
    const local = !remote && ['127.0.0.1', 'localhost'].includes(window.location.hostname);
    setCodexLocal(local);
    setCodexMode(local ? 'browser' : 'device');
  }, [mounted]);

  useEffect(() => {
    if (!loginClient) return;
    let active = true;
    let pending = false;
    const refreshLogin = async () => {
      if (pending) return;
      pending = true;
      try {
        const next = await loginClient.getCodexLogin();
        if (!active) return;
        setCodex(next);
        if (next.state === 'ok') router.push('/setup/done');
        if (next.state === 'error') setCodexError(next.error);
        else setCodexError('');
      } catch (err) {
        if (active) setCodexError(err instanceof Error ? err.message : String(err));
      } finally {
        pending = false;
      }
    };
    void refreshLogin();
    const timer = window.setInterval(() => { void refreshLogin(); }, 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [loginClient, router]);

  const copyCode = useCallback(async (code: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(code);
      setCopyHint('Code copied.');
    } catch {
      setCopyHint('Could not copy. Select and copy the code above.');
    }
  }, [t]);

  const startCodex = useCallback(async (modeOverride?: 'browser' | 'device' | 'paste') => {
    const mode = modeOverride ?? codexMode;
    if (!loginClient || startingCodex) return;
    if (modeOverride) setCodexMode(modeOverride);
    setStartingCodex(true);
    setCodexError('');
    setCopyHint('');
    // Open in the click gesture so popup blockers do not prevent login.
    const tab = mode !== 'device' ? window.open('', '_blank') : null;
    if (tab) tab.opener = null;
    try {
      const next = await loginClient.startCodexLogin(mode);
      setCodex(next);
      if (next.state === 'pending' && next.mode !== 'device' && next.authorizeUrl) {
        if (tab) tab.location.href = next.authorizeUrl;
        else setCodexError('The new tab was blocked. Open the sign-in link below to continue.');
      } else {
        tab?.close();
      }
      if (next.state === 'ok') router.push('/setup/done');
      if (next.state === 'error') setCodexError(next.error);
    } catch (err) {
      tab?.close();
      setCodexError(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingCodex(false);
    }
  }, [loginClient, startingCodex, codexMode, router]);

  useEffect(() => { setMounted(true); }, []);

  const refresh = useCallback(async () => {
    if (!client) return;
    setLoadingSeconds(0);
    setLoadingSince(Date.now());
    setLoad({ status: 'loading' });
    try {
      const snapshot = await client.getLlmProviders();
      setLoad({ status: 'ok', snapshot });
    } catch (err) {
      setLoad({ status: 'error', message: (err as Error).message });
    }
  }, [client]);

  useEffect(() => {
    if (mounted && client) void refresh();
  }, [mounted, client, refresh]);

  useEffect(() => {
    if (load.status !== 'loading') return;
    const timer = window.setInterval(() => setLoadingSeconds(Math.floor((Date.now() - loadingSince) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [load.status, loadingSince]);

  const everyProvider = load.status === 'ok' ? load.snapshot.providers : [];
  const subscriptionProvider = everyProvider.find((provider) => provider.flow === 'codex');
  // ChatGPT has its own card with the sign-in button; the list below is for people who hold a key.
  const providers = everyProvider.filter((provider) => provider.flow !== 'codex');
  const selectedOption: LlmProviderEntry | null = useMemo(
    () => providers.find((p) => p.provider === selected) ?? null,
    [providers, selected],
  );

  const canSubmit = useMemo(() => {
    if (!selectedOption || submit.status === 'mutating') return false;
    if (selectedOption.flow === 'auto') return true;
    if (selectedOption.flow === 'apiKey') {
      return validateApiKey(apiKey, buildValidation(selectedOption.provider)).ok;
    }
    return false;
  }, [selectedOption, apiKey, submit.status]);

  const handleSubmit = useCallback(async () => {
    if (!client || !selectedOption) return;
    const body: SetLlmProviderBody = { provider: selectedOption.provider };
    if (selectedOption.flow === 'apiKey') body.apiKey = apiKey;

    setSubmit({ status: 'mutating' });
    try {
      await client.setLlmProvider(body);
      // success — head to summary
      router.push('/setup/done');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSubmit({ status: 'error', message });
    }
  }, [client, selectedOption, apiKey, router]);

  // SSG safety: browser-only provider data is not rendered before mount.
  if (!mounted || !client) return null;

  if (load.status === 'loading' || load.status === 'idle') {
    return (
      <div className="flex flex-col gap-6">
        <section role="status" aria-live="polite" className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">{t('Finding the AIs you can use · {seconds}s', { seconds: loadingSeconds })}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-hidden="true">
            {[0, 1, 2].map((index) => (
              <div key={index} className="h-24 animate-pulse rounded border border-border bg-card p-3">
                <div className="mb-3 h-4 w-1/2 rounded bg-muted" />
                <div className="h-3 w-3/4 rounded bg-muted" />
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  if (load.status === 'error') {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-3 rounded border border-destructive/40 bg-destructive/5 p-4">
          <PlainError raw={load.message}>{t('Could not load the list of AIs. Try again in a moment.')}</PlainError>
          <Button variant="outline" size="sm" onClick={refresh}>
            {t('Try again')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {subscriptionProvider ? (
        <section data-testid="setup-chatgpt" className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4">
          <div className="flex flex-col gap-1">
            <h2 className="text-base font-semibold">ChatGPT</h2>
            <p className="text-sm text-muted-foreground">{t('If you pay for ChatGPT, use that account. There is no extra charge.')}</p>
          </div>
          {codex.state === 'ok' ? <p role="status">{t('Connected')}</p> : null}
          {codex.state === 'pending' ? (
            codex.mode !== 'device' ? (
              <div role="status" className="flex flex-col gap-2">
                {codex.mode === 'browser' && <p>{t('This screen will advance when sign-in is complete.')}</p>}
                {codex.authorizeUrl ? (
                  <a href={codex.authorizeUrl} target="_blank" rel="noopener noreferrer" className="underline">{t('Open ChatGPT sign-in link')}</a>
                ) : null}
                {codex.mode === 'paste' && loginClient ? (
                  <OAuthPasteBack submit={callbackUrl => loginClient.completeCodexLogin(callbackUrl)} />
                ) : <p className="text-sm text-muted-foreground">{t('If the new tab did not open, open the link above.')}</p>}
                <Button type="button" variant="outline" disabled={startingCodex} onClick={() => { void startCodex('device'); }}>{t('Switch to device code')}</Button>
              </div>
            ) : (
              <div role="status" className="flex flex-col gap-3">
                <p>{t('Enter the code below to sign in to ChatGPT.')}</p>
                <strong className="text-3xl tracking-widest" data-testid="codex-user-code">{codex.userCode ?? t('Preparing code…')}</strong>
                {!codexLocal && <Button type="button" variant="outline" disabled={startingCodex} onClick={() => { void startCodex('paste'); }}>{t('Paste address after browser sign-in')}</Button>}
                {codex.userCode ? <Button type="button" variant="outline" onClick={() => { void copyCode(codex.userCode!); }}>{t('Copy')}</Button> : null}
                {copyHint ? <p role="status" aria-live="polite">{t(copyHint)}</p> : null}
                {codex.verificationUrl ? <a href={codex.verificationUrl} target="_blank" rel="noopener noreferrer" className="underline">{codex.verificationUrl}</a> : null}
              </div>
            )
          ) : null}
          {codexError ? <p role="alert" className="text-sm text-destructive">{t(CODEX_ERROR_TEXT[codexError] ?? codexError)}</p> : null}
          {codex.state !== 'pending' && codex.state !== 'ok' ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={startingCodex} onClick={() => { void startCodex(); }}>
                {codex.state === 'error' ? t('Try again') : t('Sign in with ChatGPT')}
              </Button>
              {!codexLocal && <Button type="button" variant="outline" disabled={startingCodex} onClick={() => { void startCodex(codexMode === 'paste' ? 'device' : 'paste'); }}>
                {codexMode === 'paste' ? t('Sign in with device code') : t('Paste address after browser sign-in')}
              </Button>}
              {codexLocal && (codex.state === 'error' || codexError) ? (
                <Button type="button" variant="outline" onClick={() => { setCodexMode(codexMode === 'browser' ? 'device' : 'browser'); setCodexError(''); }}>
                  {t('Another way') } ({codexMode === 'browser' ? t('Device code') : t('Browser')})
                </Button>
              ) : null}
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">{t('A Claude, Gemini or Grok subscription: in the Elanous app choose File › Connect AI Subscription…, or type eln ai in a terminal.')}</p>
        </section>
      ) : null}
      <ProviderGrid
        providers={providers}
        selected={selected}
        onSelect={(id) => {
          setSelected(id); setApiKey(''); setSubmit({ status: 'idle' });
          window.requestAnimationFrame(() => { document.getElementById('selected-provider')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
        }}
        activeProvider={load.snapshot.activeProvider}
      />

      {selectedOption ? (
        <SelectedProviderPanel
          provider={selectedOption}
          apiKey={apiKey}
          onApiKeyChange={setApiKey}
          submitState={submit}
          canSubmit={canSubmit}
          onSubmit={handleSubmit}
        />
      ) : null}
      <details className="rounded-lg border border-border bg-card">
        <summary className="cursor-pointer p-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{t('More choices (you can skip these)')}</summary>
        <div className="flex flex-col gap-4 p-4 pt-0"><AnswerDepthCard namesOnly /><PwaRolePicker /></div>
      </details>
    </div>
  );
}

interface ProviderGridProps {
  providers: LlmProviderEntry[];
  selected: string | null;
  onSelect: (id: string) => void;
  activeProvider: string;
}

function ProviderGrid({ providers, selected, onSelect, activeProvider }: ProviderGridProps) {
  const t = useWords();
  const recommended = providers.filter((p) => p.recommended);
  const others = providers.filter((p) => !p.recommended);

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">
          {t('Connect with an API key')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('For people who have a key from the AI company. You pay that company for what you use.')}</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {recommended.map((p) => (
            <ProviderCard
              key={p.provider}
              provider={p}
              selected={selected === p.provider}
              active={activeProvider === p.provider}
              onSelect={onSelect}
            />
          ))}
        </div>
      </section>

      {others.length > 0 ? (
        <details className="rounded border border-border bg-card">
          <summary className="cursor-pointer px-3 py-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {t('Other AIs ({count})', { count: others.length })}
          </summary>
          <div className="grid grid-cols-1 gap-2 border-t border-border p-2 sm:grid-cols-2">
            {others.map((p) => (
              <ProviderCard
                key={p.provider}
                provider={p}
                selected={selected === p.provider}
                active={activeProvider === p.provider}
                onSelect={onSelect}
              />
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

/** What a person needs for this AI, in plain words. The server's own line names environment variables and model sizes. */
function providerLine(provider: LlmProviderEntry): string {
  if (provider.flow === 'local') return 'An AI that runs on this computer.';
  if (provider.flow === 'auto') return 'Elanous picks one that is already connected.';
  return KEY_LINES[provider.provider] ?? 'Needs a key from this company.';
}

const KEY_LINES: Readonly<Record<string, string>> = {
  anthropic: 'Claude · needs an Anthropic key.',
  gemini: 'Needs a Google AI key.',
  grok: 'Needs an xAI key.',
  openai: 'GPT · needs an OpenAI key.',
};

interface ProviderCardProps {
  provider: LlmProviderEntry;
  selected: boolean;
  active: boolean;
  onSelect: (id: string) => void;
}

function ProviderCard({ provider, selected, active, onSelect }: ProviderCardProps) {
  const t = useWords();
  return (
    <button
      type="button"
      onClick={() => onSelect(provider.provider)}
      data-testid={`provider-card-${provider.provider}`}
      aria-pressed={selected}
      className={cn(
        'flex flex-col items-start gap-1 rounded border bg-card p-3 text-left transition-colors',
        'hover:border-primary/40 focus-visible:border-primary focus-visible:outline-none',
        selected ? 'border-primary bg-primary/5' : 'border-border',
      )}
    >
      <div className="flex w-full items-center justify-between gap-2">
        <span className="text-sm font-medium">{t(provider.label)}</span>
        <div className="flex gap-1">
          {active ? (
            <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
              {t('Current')}
            </span>
          ) : null}
          {provider.hasSavedKey ? (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
              {t('Key saved')}
            </span>
          ) : null}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{t(providerLine(provider))}</p>
    </button>
  );
}

interface SelectedProviderPanelProps {
  provider: LlmProviderEntry;
  apiKey: string;
  onApiKeyChange: (value: string) => void;
  submitState: SubmitState;
  canSubmit: boolean;
  onSubmit: () => void;
}

function SelectedProviderPanel({
  provider,
  apiKey,
  onApiKeyChange,
  submitState,
  canSubmit,
  onSubmit,
}: SelectedProviderPanelProps) {
  const t = useWords();
  const isApiKeyFlow = provider.flow === 'apiKey';
  const isAutoFlow = provider.flow === 'auto';
  const isInteractiveFlow = provider.flow === 'local';

  return (
    <section id="selected-provider" className="flex flex-col gap-4 rounded border border-border bg-card p-4">
      <header className="flex flex-col gap-1">
        <h3 className="text-base font-semibold">{t(provider.label)}</h3>
        <p className="text-xs text-muted-foreground">{t(providerLine(provider))}</p>
      </header>

      {isApiKeyFlow ? (
        <ApiKeyField
          label={t('{name} key', { name: provider.label })}
          value={apiKey}
          onChange={onApiKeyChange}
          validation={buildValidation(provider.provider)}
          disabled={submitState.status === 'mutating'}
        />
      ) : null}

      {isAutoFlow ? (
        <p className="rounded bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          {t('Elanous looks for an AI that is already connected each time you ask. If none answers, choose one yourself.')}
        </p>
      ) : null}

      {isInteractiveFlow ? (
        <p className="rounded bg-yellow-500/10 px-3 py-2 text-xs text-yellow-700 dark:text-yellow-400">
          {t('This one is set up in a terminal: type elanous setup llm.')}
        </p>
      ) : null}

      {submitState.status === 'error' ? (
        <p className="rounded border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {submitState.message}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button
          type="button"
          onClick={onSubmit}
          disabled={!canSubmit}
          data-testid="setup-submit"
        >
          {submitState.status === 'mutating' ? t('Saving…') : t('Save and start chatting')}
        </Button>
      </div>
    </section>
  );
}
