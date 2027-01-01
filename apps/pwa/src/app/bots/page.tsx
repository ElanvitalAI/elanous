'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import type { PersonaWireEntry } from '@/nexus/client';
import { botAbout, botCallName } from '@/lib/bot-called';
import { useKorean, useWords } from '@/lib/screen-words';
import { buttonVariants } from '@/components/ui/button';
import { PageFrame, PageSection } from '@/components/shell/PageFrame';
import { PersonaEditor } from '@/components/settings/PersonaCard';
import { openAppPage } from '@/lib/app-page';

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
  const korean = useKorean();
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
          try { openAppPage(`/bots/detail?id=${encodeURIComponent(result.persona.personaId)}&secretary=1`); } catch { /* test renderers do not implement navigation */ }
        }
      }
    } catch { setError(true); }
    finally { setSaving(false); }
  }
  return <PageFrame title={t('Bots')} actions={stopped === false && <button type="button" disabled={controlBusy} onClick={() => void changeControl('stop')}>{t('Stop all bots')}</button>}>
    {stopped === true && <div role="status" className="flex items-center justify-between gap-4 rounded-lg bg-muted px-4 py-2 text-sm">{t('All bots are stopped.')} <button type="button" disabled={controlBusy} onClick={() => void changeControl('start')}>{t('Start again')}</button></div>}
    {controlError && <p role="alert" className="text-sm text-destructive">{t('Could not update or read bot stop state.')} <button type="button" onClick={() => void refreshControl()}>{t('Try again')}</button></p>}
    <PageSection title={t('My bots')}>
      {load.status === 'loading' && <div role="status" aria-label={t('Loading bots…')} className="grid gap-3 sm:grid-cols-3">{[0, 1, 2].map(i => <div key={i} className="h-20 animate-pulse rounded-lg bg-muted" />)}</div>}
      {load.status === 'error' && <div role="alert" className="text-sm text-destructive">{t('Could not read your bots.')} <button type="button" onClick={() => void refresh()}>{t('Try again')}</button></div>}
      {load.status === 'ready' && (load.bots.length === 0
        ? <p className="text-sm text-muted-foreground">{t('Make your first bot. It takes 30 seconds.')}</p>
        : <ul className="grid gap-3 sm:grid-cols-2">{load.bots.map(bot => <li key={bot.personaId}><Link href={`/bots/detail?id=${encodeURIComponent(bot.personaId)}`} className="block h-full rounded-lg border border-border bg-card p-4 hover:bg-muted"><strong className="text-sm font-semibold">{botCallName(bot.displayName)}</strong><p className="text-xs text-muted-foreground">{botAbout(bot.description, korean, t)}</p></Link></li>)}</ul>)}
    </PageSection>
    <PageSection title={t('New bot')}>
      <div className="grid gap-3 sm:grid-cols-3">{starters.map(s => <button type="button" key={s.preset} aria-pressed={starter?.preset === s.preset} onClick={() => choose(s)} className="rounded-lg border border-border bg-card p-4 text-left hover:bg-muted aria-pressed:border-primary"><strong className="text-sm font-semibold">{t(s.name)}</strong><p className="text-xs text-muted-foreground">{t(s.description)}</p></button>)}</div>
      {starter && <div role="dialog" aria-modal="true" aria-label={t('Make a bot')} className="space-y-3 rounded-lg border border-border bg-card p-4">
        <div><h3 className="text-sm font-semibold">{t('Make a bot')}</h3><p className="text-xs text-muted-foreground">{t(starter.description)}</p></div>
        <label className="flex max-w-sm flex-col gap-1 text-xs font-medium">{t('Name')}<input value={name} onChange={e => setName(e.target.value)} /></label>
        {error && <p role="alert" className="text-xs text-destructive">{t('Could not create the bot. Try again.')}</p>}
        <div className="flex gap-2"><button type="button" className={buttonVariants()} disabled={!name.trim() || saving} onClick={() => void create()}>{t(saving ? 'Creating…' : 'Create')}</button><button type="button" disabled={saving} onClick={() => setStarter(null)}>{t('Cancel')}</button></div>
      </div>}
      {secretaryCreatedId && <Link href={`/bots/detail?id=${encodeURIComponent(secretaryCreatedId)}&secretary=1`} className="text-sm text-link hover:underline">{t('Open secretary setup')}</Link>}
    </PageSection>
    <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
      {editorOpen ? <span /> : <button type="button" onClick={() => setEditorOpen(true)}>{t('Manage all personas')}</button>}
      <Link href="/chat" className="text-sm text-link hover:underline">{t('Go to the chat')}</Link>
    </div>
    {editorOpen && <PersonaEditor />}
  </PageFrame>;
}
