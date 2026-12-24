'use client';

import { useEffect, useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';

type Client = Pick<DaemonClient, 'fetchResponse'>;
type System = { id: string; name: string };
type Choice = { defaultSystemId: string | null; /** Only true when the server could look. */ choiceKnown?: boolean; systemMissing?: boolean; canLock: boolean; systems: System[] };

export function SpaceDesignLock({ client, spaceId }: { client: Client; spaceId: string }) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const path = `/v1/design/boards?space=${encodeURIComponent(spaceId)}`;
  useEffect(() => {
    let active = true;
    setChoice(null); setError(null);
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
    setBusy(true); setError(null);
    try {
      const response = await client.fetchResponse(path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(systemId === null ? { action: 'unlock-space-system' } : { action: 'lock-space-system', systemId }) });
      const data = await response.json();
      if (!response.ok || data.ok !== true) throw new Error(typeof data.reason === 'string' ? data.reason : 'Could not change the space design system.');
      setChoice(current => current ? { ...current, defaultSystemId: systemId, choiceKnown: true, systemMissing: false } : current);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not change the space design system.'); }
    finally { setBusy(false); }
  }
  return <section aria-label="Design system of this space" className="rounded-xl border border-border bg-card p-5 shadow-sm">
    <h2 className="text-lg font-semibold">Design system of this space</h2>
    {error && <p role="alert">{error}</p>}
    {!choice && !error && <p role="status">Loading design systems…</p>}
    {choice && <>
      <p>Current choice: {choice.choiceKnown !== true ? 'Not known. Sign in to this space to see it.' : choice.defaultSystemId ? choice.systems.find(system => system.id === choice.defaultSystemId)?.name ?? choice.defaultSystemId : 'Everyone can choose'}</p>
      {choice.systemMissing && <p role="alert">The files of this design system are gone. New boards cannot be made until an administrator chooses another one or lets everyone choose.</p>}
      {choice.systems.length === 0 ? <p>No design systems are available to choose.</p> : <ul>{choice.systems.map(system => <li key={system.id} className="flex items-center gap-3 py-1">
        <span>{system.name}</span>
        {choice.canLock && <button type="button" disabled={busy || system.id === choice.defaultSystemId} onClick={() => void change(system.id)} className="rounded border px-2 py-1">Use for this space</button>}
      </li>)}</ul>}
      {choice.canLock && <button type="button" disabled={busy || choice.defaultSystemId === null} onClick={() => void change(null)} className="mt-2 rounded border px-2 py-1">Let everyone choose</button>}
    </>}
  </section>;
}
