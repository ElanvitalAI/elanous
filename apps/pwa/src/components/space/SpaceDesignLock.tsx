'use client';

import { useEffect, useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import { PlainError } from '@/components/shell/PlainError';
import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';

type Client = Pick<DaemonClient, 'fetchResponse'>;
type System = { id: string; name: string };
type Choice = { defaultSystemId: string | null; /** Only true when the server could look. */ choiceKnown?: boolean; systemMissing?: boolean; canLock: boolean; systems: System[] };

export function SpaceDesignLock({ client, spaceId }: { client: Client; spaceId: string }) {
  const t = useWords();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const path = `/v1/design/boards?space=${encodeURIComponent(spaceId)}`;
  useEffect(() => {
    let active = true;
    setChoice(null); setError(null); setChanging(false);
    void (async () => {
      try {
        const response = await client.fetchResponse(path, { credentials: 'include' });
        const data = await response.json();
        if (!response.ok || data.ok !== true || !Array.isArray(data.systems) || typeof data.canLock !== 'boolean') throw new Error('Could not load the space design systems.');
        if (active) setChoice(data as Choice);
      } catch (e) { if (active) setError(e instanceof Error ? e.message : 'Could not load the space design systems.'); }
    })();
    return () => { active = false; };
  }, [client, path]);
  async function change(systemId: string | null) {
    setBusy(true); setError(null); setChanging(true);
    try {
      const response = await client.fetchResponse(path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(systemId === null ? { action: 'unlock-space-system' } : { action: 'lock-space-system', systemId }) });
      const data = await response.json();
      if (!response.ok || data.ok !== true) throw new Error(typeof data.reason === 'string' ? data.reason : 'Could not change the space design system.');
      setChoice(current => current ? { ...current, defaultSystemId: systemId, choiceKnown: true, systemMissing: false } : current);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not change the space design system.'); }
    finally { setBusy(false); }
  }
  return <section aria-label={t('Design system of this space')} className="space-y-2 rounded-lg border border-border bg-card p-4 text-sm">
    <h2 className="font-semibold">{t('Design system of this space')}</h2>
    {error && <PlainError raw={error}>{t(changing ? 'The design system was not changed. Try again in a moment.' : 'The design systems of this space could not be loaded. Open this page again.')}</PlainError>}
    {!choice && !error && <p role="status" className="text-muted-foreground">{t('Loading design systems…')}</p>}
    {choice && <>
      <p>{t('Current choice:')} {choice.choiceKnown !== true ? t('Not known. Sign in to this space to see it.') : choice.defaultSystemId ? choice.systems.find(system => system.id === choice.defaultSystemId)?.name ?? choice.defaultSystemId : t('Everyone can choose')}</p>
      {choice.systemMissing && <p role="alert" className="text-destructive">{t('The files of this design system are gone. New boards cannot be made until an administrator chooses another one or lets everyone choose.')}</p>}
      {choice.systems.length === 0 ? <p className="text-muted-foreground">{t('No design systems are available to choose.')}</p> : <ul className="divide-y divide-border">{choice.systems.map(system => <li key={system.id} className="flex items-center justify-between gap-3 py-2">
        <span>{system.name}</span>
        {choice.canLock && <Button type="button" variant="outline" disabled={busy || system.id === choice.defaultSystemId} onClick={() => void change(system.id)}>{t('Use for this space')}</Button>}
      </li>)}</ul>}
      {choice.canLock && <Button type="button" variant="outline" disabled={busy || choice.defaultSystemId === null} onClick={() => void change(null)}>{t('Let everyone choose')}</Button>}
    </>}
  </section>;
}
