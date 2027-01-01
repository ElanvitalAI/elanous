'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';
import { PageSection } from '@/components/shell/PageFrame';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { generateSessionId } from '@/lib/daemon-session';
import { selectChatPersona } from '@/lib/chat-persona';
import { useRouter } from 'next/navigation';
import type { SessionStoreCard } from '@/lib/sessions-store-api';
import type { SecretaryCard as SecretaryCardData } from '../../../../../../src/secretary/first-run-types';
import { SecretaryCard } from '@/components/chat/blocks/SecretaryCard';

export function BotChat({ id, initialCard }: { id: string; initialCard?: SecretaryCardData | null }) {
  const { client, setSessionId } = useDaemon();
  const t = useWords();
  const router = useRouter();
  const [startError, setStartError] = useState(false);
  const [rows, setRows] = useState<SessionStoreCard[] | null>(null);
  const [error, setError] = useState(false);
  const [secretaryCard, setSecretaryCard] = useState<SecretaryCardData | null>(initialCard ?? null);
  const load = useCallback(async () => {
    setRows(null); setError(false);
    try {
      const result = await client.fetchJson<{ sessions?: SessionStoreCard[] }>('/v1/sessions/store?includeEmpty=1');
      if (!Array.isArray(result.sessions)) throw new Error('invalid session list');
      setRows(result.sessions.filter(row => row.chatPersonaId === id));
    } catch { setError(true); }
  }, [client, id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (initialCard || typeof client.fetchJson !== 'function') return;
    void client.fetchJson<{ card?: SecretaryCardData | null }>(`/v1/secretary/${encodeURIComponent(id)}/card`)
      .then((result) => { if (result.card) setSecretaryCard(result.card); })
      .catch(() => undefined);
  }, [client, id, initialCard]);
  const start = () => {
    try {
      const session = generateSessionId();
      selectChatPersona(session, id, localStorage);
      setSessionId(session);
      router.push(`/chat?session=${encodeURIComponent(session)}`);
    } catch { setStartError(true); }
  };
  return <PageSection title={t('Chat')} actions={<button type="button" className={buttonVariants()} onClick={start}>{t('Start a conversation')}</button>}>
    {startError && <p role="alert" className="text-sm text-destructive">{t('Could not start a conversation. Try again.')}</p>}
    {secretaryCard && <SecretaryCard initial={secretaryCard} />}
    {error && <p role="alert" className="text-sm text-destructive">{t('Conversations could not be read.')} <button type="button" onClick={() => void load()}>{t('Try again')}</button></p>}
    {!rows && !error && <p role="status" className="text-sm text-muted-foreground">{t('Loading…')}</p>}
    {rows && rows.length === 0 && <p className="text-sm text-muted-foreground">{t('No conversations yet.')}</p>}
    {rows && rows.length > 0 && <ul className="divide-y divide-border rounded-lg border border-border bg-card">{rows.map(row => <li key={row.id}><Link href={`/chat?session=${encodeURIComponent(row.id)}`} className="block px-4 py-2 hover:bg-muted"><span className="block truncate text-sm font-medium">{row.title}</span><p className="truncate text-xs text-muted-foreground">{row.preview}</p></Link></li>)}</ul>}
  </PageSection>;
}
