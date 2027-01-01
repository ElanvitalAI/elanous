'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { botAbout, botCallName } from '@/lib/bot-called';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import type { BotMemoryNote, PersonaWireEntry } from '@/nexus/client';
import { useKorean, useWords } from '@/lib/screen-words';
import { buttonVariants } from '@/components/ui/button';
import { PageFrame, PageSection } from '@/components/shell/PageFrame';
import { ProblemLine } from '@/components/shell/ProblemLine';
import { momentText } from '../../../../../../src/domains/schedule-words';
import { BotAutomations } from './BotAutomations';
import { BotChat } from './BotChat';
import { SecretaryFirstRunSheet } from '@/components/bots/SecretaryFirstRunSheet';
import type { SecretaryCard, SecretaryFirstRunStep1, SecretaryFirstRunStep2 } from '../../../../../../src/secretary/first-run-types';

type Memory = { status: 'loading' } | { status: 'error' } | { status: 'ready'; notes: BotMemoryNote[] };
export function BotDetail({ id, autoSetup = false, opensOn = 'Memory' }: { id: string; autoSetup?: boolean; opensOn?: 'Chat' | 'Memory' }) {
  const client = useOptionalNexusClient();
  const t = useWords();
  const korean = useKorean();
  const [bot, setBot] = useState<PersonaWireEntry | null>(null);
  const [tab, setTab] = useState<string>(opensOn);
  const [draft, setDraft] = useState({ displayName: '', description: '', systemPrompt: '' });
  const [settingsState, setSettingsState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [memory, setMemory] = useState<Memory>({ status: 'loading' });
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [secretarySheet, setSecretarySheet] = useState<SecretaryFirstRunStep1 | SecretaryFirstRunStep2 | null>(null);
  const [secretaryCard, setSecretaryCard] = useState<SecretaryCard | null>(null);
  const [secretaryError, setSecretaryError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!client || !id) { setMemory({ status: 'error' }); return; }
    setMemory({ status: 'loading' });
    try { const result = await client.getBotMemory(id); setMemory({ status: 'ready', notes: result.notes }); }
    catch { setMemory({ status: 'error' }); }
  }, [client, id]);
  const loadSettings = useCallback(async () => {
    if (!client || !id) { setSettingsState('error'); return; }
    setSettingsState('loading');
    try {
      const r = await client.getPersonas();
      const found = r.personas.find(p => p.personaId === id && p.bot);
      if (!found) throw new Error('bot not found');
      setBot(found);
      setDraft({ displayName: botCallName(found.displayName), description: found.description ?? '', systemPrompt: found.systemPrompt ?? '' });
      setSettingsState('ready');
    } catch { setSettingsState('error'); }
  }, [client, id]);
  useEffect(() => { void loadSettings(); void load(); }, [loadSettings, load]);
  useEffect(() => {
    if (!client?.getSecretaryCard || !id) return;
    void client.getSecretaryCard(id).then((result) => { if (result.card) setSecretaryCard(result.card); }).catch(() => undefined);
  }, [client, id]);
  const openSecretarySetup = useCallback(async () => {
    if (!client?.startSecretaryFirstRun) return;
    setSecretaryError(null);
    try {
      const result = await client.startSecretaryFirstRun(id);
      setSecretarySheet(result.sheet);
    } catch (cause) { setSecretaryError(cause instanceof Error ? cause.message : String(cause)); }
  }, [client, id]);
  useEffect(() => { if (autoSetup) void openSecretarySetup(); }, [autoSetup, openSecretarySetup]);
  const connectSecretaryCalendar = useCallback(async (input: { choice: 'address' | 'file' | 'later'; address?: string; fileContent?: string }) => {
    if (!client?.submitSecretaryCalendar || !secretarySheet || secretarySheet.step !== 1) return;
    setSecretaryError(null);
    const result = await client.submitSecretaryCalendar(id, { sheet: secretarySheet, ...input });
    setSecretarySheet(result.sheet);
  }, [client, id, secretarySheet]);
  const finishSecretaryMorning = useCallback(async (input: { time: string | null; weekends: boolean }) => {
    if (!client?.submitSecretaryMorning || !secretarySheet || secretarySheet.step !== 2) throw new Error('Secretary setup is not ready');
    setSecretaryError(null);
    const result = await client.submitSecretaryMorning(id, { sheet: secretarySheet, ...input, hasAiConnection: false });
    setSecretaryCard(result.card);
    setSecretarySheet(null);
    setTab('Chat');
    return result.card;
  }, [client, id, secretarySheet]);
  async function saveSettings() {
    if (!client || !bot || !draft.displayName.trim() || savingSettings) return;
    const changes: { displayName?: string; description?: string; systemPrompt?: string } = {};
    if (draft.displayName !== botCallName(bot.displayName)) changes.displayName = draft.displayName;
    if (draft.description !== (bot.description ?? '')) changes.description = draft.description;
    if (draft.systemPrompt !== (bot.systemPrompt ?? '')) changes.systemPrompt = draft.systemPrompt;
    if (!Object.keys(changes).length) return;
    setSavingSettings(true); setSettingsError(false);
    try {
      const { persona } = await client.patchPersona(id, changes);
      setBot(persona);
      setDraft({ displayName: botCallName(persona.displayName), description: persona.description ?? '', systemPrompt: persona.systemPrompt ?? '' });
    } catch { setSettingsError(true); }
    finally { setSavingSettings(false); }
  }
  async function deleteBot() {
    if (!client || busy || !window.confirm(t('This bot and its memory, connections and automations will be removed. Conversations will stay.'))) return;
    setBusy(true); setDeleteError(false);
    try { await client.deleteBot(id); setDeleted(true); }
    catch { setDeleteError(true); }
    finally { setBusy(false); }
  }
  async function remove(note?: string) {
    if (!client || busy || !window.confirm(t(note ? 'Remove this memory?' : 'Remove everything this bot knows?'))) return;
    setBusy(true); setError(false);
    try { await client.removeBotMemory(id, note); await load(); } catch { setError(true); } finally { setBusy(false); }
  }
  async function edit(note: BotMemoryNote, change: { text?: string; roomOk?: boolean }) {
    if (!client || busy) return;
    setBusy(true); setError(false);
    try { await client.editBotMemory(id, note.id, change); await load(); } catch { setError(true); } finally { setBusy(false); }
  }
  const back = <Link href="/bots" className="text-sm text-link hover:underline">{`← ${t('Bots')}`}</Link>;
  if (deleted) return <PageFrame title={t('Bot')}><p className="text-sm">{t('Bot removed. Conversations remain.')}</p>{back}</PageFrame>;
  return <PageFrame title={bot ? botCallName(bot.displayName) : t('Bot')} lead={bot && botAbout(bot.description, korean, t)} actions={back}>
    {secretarySheet && <SecretaryFirstRunSheet botId={id} initialStep={secretarySheet.step} defaultTime={secretarySheet.step === 2 ? secretarySheet.defaultTime : undefined} onConnectCalendar={connectSecretaryCalendar} onFinishMorning={finishSecretaryMorning} onCloseHalfway={() => setSecretarySheet(null)} />}
    {secretaryError && <ProblemLine said="The secretary setup did not open. Try again." raw={secretaryError} />}
    <nav aria-label={t('Bot tabs')} className="flex gap-4 border-b border-border">{['Chat', 'Memory', 'Connections', 'Automations', 'Settings'].map(item => <button type="button" key={item} aria-current={tab === item ? 'page' : undefined} onClick={() => setTab(item)} className="-mb-px h-8 border-b-2 border-transparent text-[13px] font-medium text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground">{t(item)}</button>)}</nav>
    {tab === 'Memory' && <PageSection title={t('Memory')} actions={memory.status === 'ready' && memory.notes.length > 0 && <button type="button" disabled={busy} onClick={() => void remove()}>{t('Remove everything this bot knows')}</button>}>
      {memory.status === 'loading' && <div role="status" aria-label={t('Loading memory…')} className="h-16 animate-pulse rounded-lg bg-muted" />}
      {memory.status === 'error' && <p role="alert" className="text-sm text-destructive">{t('Could not read memory.')} <button type="button" onClick={() => void load()}>{t('Try again')}</button></p>}
      {memory.status === 'ready' && (memory.notes.length === 0 ? <p className="text-sm text-muted-foreground">{t('Nothing remembered yet. Say “remember” in a chat to keep it here.')}</p> : <ul className="divide-y divide-border rounded-lg border border-border bg-card">{memory.notes.map(note => <li key={note.id} className="space-y-2 px-4 py-3">
        <p className="text-sm">{note.text}</p>
        <p className="text-xs text-muted-foreground">{t('Source')}: {note.source}{note.endsAt && <> · {t('Ends')}: <time dateTime={note.endsAt}>{momentText(note.endsAt, korean) || note.endsAt}</time></>}</p>
        <div className="flex flex-wrap items-center gap-2"><label className="mr-auto flex items-center gap-2 text-xs"><input type="checkbox" checked={note.roomOk} disabled={busy} onChange={e => void edit(note, { roomOk: e.target.checked })} />{t('May be used in rooms')}</label><button type="button" disabled={busy} onClick={() => { const text = window.prompt(t('Edit memory'), note.text); if (text !== null && text.trim()) void edit(note, { text }); }}>{t('Edit')}</button><button type="button" disabled={busy} onClick={() => void remove(note.id)}>{t('Remove')}</button></div>
      </li>)}</ul>)}
      {error && <p role="alert" className="text-sm text-destructive">{t('Could not change memory. It remains as it was.')}</p>}
    </PageSection>}
    {tab === 'Chat' && <BotChat id={id} initialCard={secretaryCard} />}
    {tab === 'Connections' && <PageSection title={t('Connections')}><p className="text-sm text-muted-foreground">{t('Connections could not be read.')}</p><button type="button" onClick={() => void openSecretarySetup()}>{t('Set up secretary')}</button></PageSection>}
    {tab === 'Automations' && (settingsState === 'ready' && bot?.bot ? <BotAutomations ids={bot.bot.automations} /> : <p className="text-sm text-muted-foreground">{t('Automations could not be read.')}</p>)}
    {tab === 'Settings' && <PageSection title={t('Settings')}>
      {settingsState === 'loading' && <p role="status" className="text-sm text-muted-foreground">{t('Loading bot settings…')}</p>}
      {settingsState === 'error' && <p role="alert" className="text-sm text-destructive">{t('Settings could not be read.')} <button type="button" onClick={() => void loadSettings()}>{t('Try again')}</button></p>}
      {settingsState === 'ready' && <form className="space-y-4" onSubmit={e => { e.preventDefault(); void saveSettings(); }}>
        <label className={FIELD}>{t('Name')}<input value={draft.displayName} onChange={e => setDraft(d => ({ ...d, displayName: e.target.value }))} /></label>
        <label className={FIELD}>{t('Description')}<textarea rows={2} value={draft.description} onChange={e => setDraft(d => ({ ...d, description: e.target.value }))} /></label>
        <label className={FIELD}>{t('Instructions')}<textarea rows={6} value={draft.systemPrompt} onChange={e => setDraft(d => ({ ...d, systemPrompt: e.target.value }))} /></label>
        {settingsError && <p role="alert" className="text-sm text-destructive">{t('Could not save bot settings. Your changes are still here.')}</p>}
        <button type="submit" className={buttonVariants()} disabled={savingSettings || !draft.displayName.trim()}>{t(savingSettings ? 'Saving…' : 'Save')}</button>
      </form>}
      {settingsState === 'ready' && <div className="mt-6 border-t border-border pt-4"><button type="button" disabled={busy} onClick={() => void deleteBot()}>{t('Remove bot')}</button></div>}
      {deleteError && <p role="alert" className="text-sm text-destructive">{t('Could not remove the bot. Its memory may have changed; try again.')}</p>}
    </PageSection>}
  </PageFrame>;
}
const FIELD = 'flex flex-col gap-1 text-xs font-medium';
