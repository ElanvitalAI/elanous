'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { OAuthPasteBack } from '@/components/ui/oauth-paste-back';
import Link from 'next/link';
import type { CredentialSlotWire } from '@/nexus/client';
import { useWords } from '@/lib/screen-words';
import { PageFrame } from '@/components/shell/PageFrame';
import { buttonVariants } from '@/components/ui/button';

const BUTTON = buttonVariants({ variant: 'outline' });
const ROWS = 'divide-y divide-border rounded-lg border border-border bg-card';

type Inventory = { credentials: CredentialSlotWire[] };
type ImportCandidate = { id: string; name: string; source: string; lastFour: string };
type ViewState = { state: 'loading' | 'error' } | { state: 'ready'; rows: CredentialSlotWire[] };

export function CredentialVaultView({ load, startOpenRouter, completeOpenRouter, listOpenRouterImports, importOpenRouterCandidate }: {
  load: () => Promise<Inventory>;
  startOpenRouter?: (remote?: boolean) => Promise<{ authorizationUrl: string; flowId?: string }>;
  completeOpenRouter?: (flowId: string, code: string) => Promise<{ connected: true }>;
  listOpenRouterImports?: () => Promise<{ candidates: ImportCandidate[] }>;
  importOpenRouterCandidate?: (id: string) => Promise<unknown>;
}): React.ReactNode {
  const t = useWords();
  const [view, setView] = useState<ViewState>({ state: 'loading' });
  const [oauthState, setOauthState] = useState<'idle' | 'starting' | 'error'>('idle');
  const [remoteFlow, setRemoteFlow] = useState<{ authorizationUrl: string; flowId: string }>();
  const [oauthResult, setOauthResult] = useState<'connected' | 'failed' | null>(null);
  const [importResult, setImportResult] = useState<'saved' | null>(null);
  const [candidates, setCandidates] = useState<ImportCandidate[]>([]);
  const [candidateError, setCandidateError] = useState(false);
  const latestRequest = useRef(0);
  const refresh = useCallback(async () => {
    const requestId = ++latestRequest.current;
    setView({ state: 'loading' });
    try {
      const result = await load();
      if (requestId === latestRequest.current) setView({ state: 'ready', rows: result.credentials });
    } catch {
      if (requestId === latestRequest.current) setView({ state: 'error' });
    }
  }, [load]);
  const refreshCandidates = useCallback(async () => {
    if (!listOpenRouterImports) return;
    setCandidateError(false);
    try { setCandidates((await listOpenRouterImports()).candidates); }
    catch { setCandidateError(true); }
  }, [listOpenRouterImports]);
  useEffect(() => { void refresh(); return () => { latestRequest.current += 1; }; }, [refresh]);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const result = url.searchParams.get('openrouter');
    if (result === 'connected' || result === 'failed') setOauthResult(result);
    if (result) {
      url.searchParams.delete('openrouter');
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);
  useEffect(() => { void refreshCandidates(); }, [refreshCandidates]);
  const openRouterRow = view.state === 'ready' ? view.rows.find(row => row.id === 'cred:openrouter.api_key') : undefined;

  const start = (pasteBack: boolean) => {
    if (!startOpenRouter) return;
    setOauthResult(null);
    setRemoteFlow(undefined);
    setOauthState('starting');
    void startOpenRouter(pasteBack).then(({ authorizationUrl, flowId }) => {
      if (pasteBack) {
        if (!flowId) throw new Error('missing-flow');
        setRemoteFlow({ authorizationUrl, flowId });
        setOauthState('idle');
      } else {
        window.location.assign(authorizationUrl);
      }
    }).catch(() => setOauthState('error'));
  };

  const rows = view.state === 'ready' ? view.rows : [];
  const present = rows.filter((row) => row.present), missing = rows.filter((row) => !row.present);
  const slotRow = (row: CredentialSlotWire) => (
    <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0">
        <div className="text-sm font-medium">{row.label}{rows.some((other) => other.id !== row.id && other.label === row.label) && ` · ${row.id.split('.').pop()}`} <span className={`ml-2 text-xs font-normal ${row.present ? 'text-foreground' : 'text-muted-foreground'}`}>{row.present ? t('Present') : t('Missing')}</span></div>
        <details className="text-xs text-muted-foreground">
          <summary>{t('Details')}</summary>
          {row.healthLabel && <p>{t('Status:')} {row.healthLabel}</p>}
          <p>{t('Last checked:')} {row.lastCheckedAt ? new Date(row.lastCheckedAt).toLocaleString() : t('No check recorded')}</p>
          <p>{t('Name in the program:')} <code className="font-mono">{row.id}</code></p>
        </details>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {row.id === 'cred:openrouter.api_key' && startOpenRouter && <>
          <button type="button" className={BUTTON}
            disabled={oauthState === 'starting'} onClick={() => {
              start(!!completeOpenRouter && new URLSearchParams(window.location.search).get('remote') === '1');
            }}>{t('Connect OpenRouter account')}</button>
          {completeOpenRouter && <button type="button" className={BUTTON}
            disabled={oauthState === 'starting'} onClick={() => start(true)}>{t('Remote connection · paste code')}</button>}
        </>}
        {row.registerable && row.registrationPath && <Link className={BUTTON} href={`${row.registrationPath}?slot=${encodeURIComponent(row.id)}`}>{t('QR · register key')}</Link>}
      </div>
    </li>
  );

  return <main data-testid="credential-vault">
    <PageFrame title={t('Saved keys')} lead={t('Which keys are here. The keys themselves are never shown.')}
      actions={<button type="button" onClick={() => void refresh()} className={BUTTON}>{t('Refresh')}</button>}>
    {view.state === 'loading' && <p role="status" className="text-sm">{t('Checking credential status…')}</p>}
    {view.state === 'error' && <p role="alert" className="text-sm">{t('Could not read credential status. Check the connection and owner permissions.')}</p>}
    {oauthResult === 'connected' && openRouterRow?.present && <p role="status" className="text-sm">{t('OpenRouter connected; the key is present in the Nexus slot.')}</p>}
    {oauthResult === 'connected' && view.state === 'ready' && !openRouterRow?.present && <p role="alert" className="text-sm">{t('OpenRouter replied that it connected, but no key was found in the Nexus slot. Refresh the status and try again.')}</p>}
    {oauthResult === 'connected' && view.state === 'error' && <p role="alert" className="text-sm">{t('OpenRouter replied that it connected, but the Nexus slot status could not be read.')}</p>}
    {oauthResult === 'failed' && <p role="alert" className="text-sm">{t('Could not complete the OpenRouter connection. Try again.')}</p>}
    {importResult === 'saved' && <p role="status" className="text-sm">{t('Nexus verified and saved the detected OpenRouter key.')}</p>}
    {view.state === 'ready' && (present.length > 0
      ? <ul className={ROWS} aria-label={t('Credential slots')}>{present.map(slotRow)}</ul>
      : <p className="text-sm text-muted-foreground">{t('No key is saved yet. Choose one below to connect it.')}</p>)}
    {missing.length > 0 && <details open={present.length === 0} data-credentials-more>
      <summary className="text-sm font-medium">{t('More you can connect ({count})', { count: missing.length })}</summary>
      <ul className={`mt-3 ${ROWS}`} aria-label={t('Credential slots')}>{missing.map(slotRow)}</ul>
    </details>}
    {remoteFlow && completeOpenRouter && <section className="space-y-3 rounded-lg border border-border bg-card p-4">
      <a href={remoteFlow.authorizationUrl} target="_blank" rel="noopener noreferrer" className="text-sm text-link underline underline-offset-4">{t('Open OpenRouter sign-in')}</a>
      <OAuthPasteBack key={remoteFlow.flowId} codeOnly submit={async code => {
        await completeOpenRouter(remoteFlow.flowId, code);
        setRemoteFlow(undefined);
        setOauthResult('connected');
        void refresh();
      }} />
    </section>}
    {candidates.map(candidate => <section key={candidate.id} className="space-y-2 rounded-lg border border-border bg-card p-4 text-sm" aria-label={t('Detected OpenRouter key')}>
      <p>{candidate.name} · {candidate.source}{t(' · Last four')} {candidate.lastFour}</p>
      <p>{t('Would you like to import this key into the Nexus credential vault? The full value is never shown.')}</p>
      <button type="button" className={`${BUTTON} mr-2`} onClick={() => {
        if (!importOpenRouterCandidate) return;
        void importOpenRouterCandidate(candidate.id).then(() => { setCandidates(rows => rows.filter(row => row.id !== candidate.id)); setImportResult('saved'); void refresh(); })
          .catch(() => setCandidateError(true));
      }}>{t('Import')}</button>
      <button type="button" className={BUTTON} onClick={() => setCandidates(rows => rows.filter(row => row.id !== candidate.id))}>{t('No')}</button>
    </section>)}
    {candidateError && <div role="alert" className="space-y-2 text-sm"><p>{t('Could not process the OpenRouter key candidate. Reload the candidates and try again.')}</p>
      {listOpenRouterImports && <button type="button" className={BUTTON} onClick={() => void refreshCandidates()}>{t('Reload candidates')}</button>}
    </div>}
    {oauthState === 'error' && <p role="alert" className="text-sm">{t('Could not start the OpenRouter connection. Try again.')}</p>}
    <details className="text-sm" aria-label={t('TimelyRouter connection guide')}>
      <summary>{t('TimelyRouter connection preview')}</summary>
      <p className="mt-1 text-sm">{t('Put the issued API URL, key, and model ID in the same provider settings to use OpenAI-compatible calls. Check the model list in the /models response from that URL.')}</p>
      <p className="mt-1 text-sm">{t('Register the per-model input and output prices from the provider ledger separately so savings receipts include them. Unverified prices are not shown as amounts.')}</p>
      <p className="mt-2 text-xs text-muted-foreground">{t('Web credential registration stays closed until the Timely provider URL can be verified. The connection is not marked complete.')}</p>
    </details>
    </PageFrame>
  </main>;
}
