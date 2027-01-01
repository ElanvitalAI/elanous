'use client';

// Round 3 PR1 (β-3 · 2026-05-08) — Pushcut Settings card.
//
// Surfaces the audit-derived "last delivery" snapshot for the
// configured Pushcut notification + a "Test notification" button
// that calls POST /v1/hitl/test-pushcut. Reads through the existing
// nexus client baseUrl so SSG + auth + same-origin guards inherit
// from NexusClientProvider.

import { useCallback, useEffect, useState } from 'react';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { Button } from '@/components/ui/button';
import { PlainError } from '@/components/shell/PlainError';
import { useWords, type Words } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

interface AuditEntry {
  ts: number;
  requestId: string;
  prompt: string;
  channel: string;
  answer: boolean;
  elapsedMs: number;
}

interface AuditState {
  status: 'idle' | 'loading' | 'ok' | 'error';
  count?: number;
  lastEntry?: AuditEntry;
  error?: string;
  fetchedAt?: number;
}

interface TestState {
  status: 'idle' | 'sending' | 'ok' | 'error';
  banner?: string;
}

const AUDIT_TAIL = 1;     // we only need the most recent pushcut entry

export function PushcutSettingsCard() {
  const t = useWords();
  const client = useOptionalNexusClient();
  const [audit, setAudit] = useState<AuditState>({ status: 'idle' });
  const [test, setTest] = useState<TestState>({ status: 'idle' });
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const refresh = useCallback(async () => {
    if (!client) return;
    setAudit({ status: 'loading' });
    try {
      const res = await fetch(
        `${client.baseUrl}/v1/hitl/audit/recent?channel=pushcut&limit=${AUDIT_TAIL}`,
        { credentials: 'include' },
      );
      const body = await res.json() as { ok: boolean; count?: number; entries?: AuditEntry[]; error?: string };
      if (!res.ok || !body.ok) {
        setAudit({ status: 'error', error: body.error ?? `HTTP ${res.status}`, fetchedAt: Date.now() });
        return;
      }
      const lastEntry = body.entries?.[body.entries.length - 1];
      setAudit({
        status: 'ok',
        count: body.count ?? 0,
        lastEntry,
        fetchedAt: Date.now(),
      });
    } catch (err) {
      setAudit({
        status: 'error',
        error: (err as Error).message,
        fetchedAt: Date.now(),
      });
    }
  }, [client]);

  const fireTest = useCallback(async () => {
    if (!client) return;
    setTest({ status: 'sending' });
    try {
      const res = await fetch(`${client.baseUrl}/v1/hitl/test-pushcut`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      const body = await res.json() as {
        ok: boolean;
        notificationName?: string;
        sentAt?: number;
        reason?: string;
        hint?: string;
      };
      if (res.ok && body.ok) {
        setTest({
          status: 'ok',
          banner: t('Sent to {name}', { name: body.notificationName ?? 'Pushcut' }),
        });
        // Refresh the audit panel so the new entry shows up.
        void refresh();
      } else {
        setTest({
          status: 'error',
          banner: `${body.reason ?? `HTTP ${res.status}`}${body.hint ? ` · ${body.hint}` : ''}`,
        });
      }
    } catch (err) {
      setTest({
        status: 'error',
        banner: (err as Error).message,
      });
    }
  }, [client, refresh, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!mounted || !client) return null;

  const last = audit.lastEntry;
  const lastDeliveryAgo = last
    ? formatAgo(Date.now() - last.ts, t)
    : t('Nothing sent yet');

  return (
    <SettingsCard
      data-testid="pushcut-settings-card"
      title={t('Questions on your iPhone (Pushcut)')}
      lead={t('Elanous can ask you through the Pushcut app when you are away.')}
      actions={(
        <Button data-testid="pushcut-settings-refresh" variant="ghost" onClick={() => void refresh()}>
          {t('Refresh')}
        </Button>
      )}
    >
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">{t('Last sent')}</dt>
        <dd data-testid="pushcut-last-delivery">
          {audit.status === 'loading' ? '…' : lastDeliveryAgo}
        </dd>
        {last ? (
          <>
            <dt className="text-muted-foreground">{t('Last answer')}</dt>
            <dd>{last.answer ? t('Yes') : t('No')} · {last.elapsedMs}ms</dd>
            <dt className="text-muted-foreground">{t('Number of the question')}</dt>
            <dd className="break-all font-mono">{last.requestId}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">{t('Sent in all')}</dt>
        <dd>
          {audit.status === 'ok' ? audit.count ?? 0 : '—'}
        </dd>
      </dl>

      {audit.status === 'error' ? (
        <PlainError raw={audit.error}>{t('Could not read what was sent. Press Refresh to try again.')}</PlainError>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          data-testid="pushcut-test-button"
          variant="outline"
          disabled={test.status === 'sending'}
          onClick={() => void fireTest()}
        >
          {test.status === 'sending' ? '…' : t('Send a test')}
        </Button>
        {test.banner ? (test.status === 'ok'
          ? <span data-testid="pushcut-test-banner" role="status" className="text-xs text-emerald-700 dark:text-emerald-400">{test.banner}</span>
          : <PlainError data-testid="pushcut-test-banner" raw={test.banner}>{t('The test was not sent. Check the Pushcut key.')}</PlainError>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">
        {t('Everything sent is written down in')} <code className="rounded bg-muted px-1">$ELANOUS_DIR/hitl-log.jsonl</code>
      </p>
    </SettingsCard>
  );
}

function formatAgo(deltaMs: number, t: Words): string {
  if (deltaMs < 60_000) return t('just now');
  if (deltaMs < 3_600_000) return t('{n} min ago', { n: Math.floor(deltaMs / 60_000) });
  if (deltaMs < 86_400_000) return t('{n} h ago', { n: Math.floor(deltaMs / 3_600_000) });
  return t('{n} days ago', { n: Math.floor(deltaMs / 86_400_000) });
}
