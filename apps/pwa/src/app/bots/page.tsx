'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import type { PersonaWireEntry } from '@/nexus/client';
import { useWords } from '@/lib/screen-words';
import { PersonaEditor } from '@/components/settings/PersonaCard';

type Load = { status: 'loading' } | { status: 'error' } | { status: 'ready'; bots: PersonaWireEntry[] };
type Starter = { preset: string; name: string; description: string };
const starters: Starter[] = [
  { preset: 'secretary', name: 'Secretary', description: 'Organizes schedules and mail.' },
  { preset: 'writer', name: 'Writer', description: 'Turns notes into writing.' },
  { preset: 'empty', name: 'Empty bot', description: 'Start from scratch.' },
];

export default function BotsPage() {
  const client = useOptionalNexusClient();
  const t = useWords();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [starter, setStarter] = useState<Starter | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [stopped, setStopped] = useState<boolean | null>(null);
  const [controlBusy, setControlBusy] = useState(false);
  const [controlError, setControlError] = useState(false);
  const [secretaryCreatedId, setSecretaryCreatedId] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    if (!client) { setLoad({ status: 'error' }); return; }
    setLoad({ status: 'loading' });
    try {
      const result = await client.getPersonas();
      setLoad({ status: 'ready', bots: result.personas.filter(p => p.bot) });
    } catch { setLoad({ status: 'error' }); }
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);
  const refreshControl = useCallback(async () => {
    if (!client) { setControlError(true); return; }
    try { const result = await client.getBotControl(); setStopped(result.stopped); setControlError(false); }
    catch { setStopped(null); setControlError(true); }
  }, [client]);
  useEffect(() => { void refreshControl(); }, [refreshControl]);
  async function changeControl(action: 'stop' | 'start') {
    if (!client || controlBusy) return;
    setControlBusy(true); setControlError(false);
    try { const result = await client.setBotControl(action); setStopped(result.stopped); }
    catch { setControlError(true); await refreshControl(); setControlError(true); }
    finally { setControlBusy(false); }
  }
  const choose = (s: Starter) => { setStarter(s); setName(t(s.name)); setError(false); };
  async function create() {
    if (!client || !starter || !name.trim() || saving) return;
    setSaving(true); setError(false);
    try {
      const result = await client.createPersona({ preset: starter.preset, name: name.trim() });
      // Keep the successful write visible even if a subsequent refresh fails.
      setLoad(current => current.status === 'ready' ? { status: 'ready', bots: [...current.bots, result.persona] } : { status: 'ready', bots: [result.persona] });
      setStarter(null);
      if (starter.preset === 'secretary') {
        setSecretaryCreatedId(result.persona.personaId);
        if (typeof window !== 'undefined' && typeof window.location?.assign === 'function') {
          try { window.location.assign(`/bots/detail?id=${encodeURIComponent(result.persona.personaId)}&secretary=1`); } catch { /* test renderers do not implement navigation */ }
        }
      }
    } catch { setError(true); }
    finally { setSaving(false); }
  }
  return <main className="mx-auto max-w-3xl space-y-6 p-6">
    <header className="flex items-center justify-between gap-3"><h1 className="text-2xl font-semibold">{t('Bots')}</h1>
      {stopped === false && <button type="button" disabled={controlBusy} onClick={() => void changeControl('stop')}>{t('Stop all bots')}</button>}
    </header>
    {stopped === true && <div role="status">{t('All bots are stopped.')} <button type="button" disabled={controlBusy} onClick={() => void changeControl('start')}>{t('Start again')}</button></div>}
    {controlError && <p role="alert">{t('Could not update or read bot stop state.')} <button type="button" onClick={() => void refreshControl()}>{t('Try again')}</button></p>}
    <section aria-label={t('My bots')}>
      <h2 className="text-lg font-semibold">{t('My bots')}</h2>
      {load.status === 'loading' && <div role="status" aria-label={t('Loading bots…')} className="grid grid-cols-3 gap-2">{[0, 1, 2].map(i => <div key={i} className="h-24 animate-pulse rounded bg-muted" />)}</div>}
      {load.status === 'error' && <div role="alert">{t('Could not read your bots.')} <button type="button" onClick={() => void refresh()}>{t('Try again')}</button></div>}
      {load.status === 'ready' && (load.bots.length === 0
        ? <p>{t('Make your first bot. It takes 30 seconds.')}</p>
        : <ul>{load.bots.map(bot => <li key={bot.personaId} className="rounded border p-3"><Link href={`/bots/detail?id=${encodeURIComponent(bot.personaId)}`}><strong>{bot.displayName}</strong></Link><p>{bot.description}</p></li>)}</ul>)}
    </section>
    <section><h2 className="text-lg font-semibold">{t('New bot')}</h2><div className="grid gap-3 sm:grid-cols-3">{starters.map(s => <button type="button" key={s.preset} onClick={() => choose(s)} className="rounded border p-4 text-left"><strong>{t(s.name)}</strong><p>{t(s.description)}</p></button>)}</div></section>
    {starter && <div role="dialog" aria-modal="true" aria-label={t('Make a bot')} className="rounded border p-4 space-y-3">
      <h2>{t('Make a bot')}</h2><p>{t(starter.description)}</p>
      <label>{t('Name')} <input className="border" value={name} onChange={e => setName(e.target.value)} /></label>
      {error && <p role="alert">{t('Could not create the bot. Try again.')}</p>}
      <div><button type="button" disabled={!name.trim() || saving} onClick={() => void create()}>{t(saving ? 'Creating…' : 'Create')}</button>{' '}<button type="button" disabled={saving} onClick={() => setStarter(null)}>{t('Cancel')}</button></div>
    </div>}
    {!editorOpen && <button type="button" onClick={() => setEditorOpen(true)}>Manage all personas</button>}
    {editorOpen && <PersonaEditor />}
    {secretaryCreatedId && <Link href={`/bots/detail?id=${encodeURIComponent(secretaryCreatedId)}&secretary=1`}>{t('Open secretary setup')}</Link>}
    <Link href="/chat">{t('Chat')}</Link>
  </main>;
}
