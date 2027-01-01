'use client';

// PWA `/settings#personas` — create from presets and edit persona profiles.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useWords } from '@/lib/screen-words';
import { SELECT_CLASS, SettingsCard } from './SettingsCard';
import { PlainError } from '@/components/shell/PlainError';
import { Input } from '@/components/ui/input';
import { useUnsavedEdit } from '@/lib/unsaved-edit';

import { Button } from '@/components/ui/button';
import type { PersonaEdits, PersonaPresetEntry, PersonaWireEntry } from '@/nexus/client';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { cn } from '@/lib/utils';
import { changedPersonaEdits, personaDraft } from './persona-card-edits';

const MAX_DESCRIPTION_LENGTH = 280; // mirror of src/persona/write-description.ts

type LoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; personas: PersonaWireEntry[] }
  | { status: 'error'; message: string };

interface EditState {
  draft: PersonaEdits;
  saving: boolean;
  error?: string;
}

export function PersonaEditor() {
  const t = useWords();
  const client = useOptionalNexusClient();
  const [mounted, setMounted] = useState(false);
  const [load, setLoad] = useState<LoadState>({ status: 'idle' });
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, EditState>>({});
  const [presets, setPresets] = useState<PersonaPresetEntry[]>([]);
  const [presetError, setPresetError] = useState<string | null>(null);
  const [preset, setPreset] = useState('');
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  useEffect(() => { setMounted(true); }, []);

  const refresh = useCallback(async (preserveEdits = false) => {
    if (!client) return;
    setReloadError(null);
    if (!preserveEdits) setLoad({ status: 'loading' });
    try {
      const res = await client.getPersonas();
      setLoad({ status: 'ok', personas: res.personas });
      if (!preserveEdits) setEdits({});
    } catch (err) {
      if (preserveEdits) setReloadError((err as Error).message);
      else setLoad({ status: 'error', message: (err as Error).message });
    }
  }, [client]);

  useEffect(() => {
    if (!mounted || !client) return;
    void refresh();
    void client.getPersonaPresets()
      .then((res) => setPresets(res.presets))
      .catch((err: Error) => setPresetError(err.message));
  }, [mounted, client, refresh]);

  const handleCreate = useCallback(async () => {
    if (!client || !preset || !name.trim() || creating) return;
    setCreating(true);
    setCreateError(null);
    setCreated(null);
    try {
      const res = await client.createPersona({ preset, name: name.trim() });
      setCreated(res.persona.displayName);
      setName('');
      await refresh(true);
    } catch (err) {
      setCreateError((err as Error).message);
    } finally {
      setCreating(false);
    }
  }, [client, preset, name, creating, refresh]);

  const handleDraftChange = useCallback(
    (persona: PersonaWireEntry, field: keyof PersonaEdits, value: string) => {
      setEdits((prev) => {
        const draft: PersonaEdits = { ...prev[persona.personaId]?.draft };
        if (value === personaDraft(persona)[field]) delete draft[field];
        else draft[field] = value;
        return {
          ...prev,
          [persona.personaId]: { draft, saving: false, error: undefined },
        };
      });
    },
    [],
  );

  const handleSave = useCallback(
    async (persona: PersonaWireEntry) => {
      if (!client) return;
      const personaId = persona.personaId;
      const edit = edits[personaId];
      if (!edit || edit.saving) return;
      const changes = changedPersonaEdits(persona, { ...personaDraft(persona), ...edit.draft });
      if (Object.keys(changes).length === 0) return;
      setEdits((prev) => ({
        ...prev,
        [personaId]: { ...edit, saving: true, error: undefined },
      }));
      try {
        const res = await client.patchPersona(personaId, changes);
        // Patch local state with server response so UI doesn't lag behind.
        setLoad((prev) => {
          if (prev.status !== 'ok') return prev;
          return {
            status: 'ok',
            personas: prev.personas.map((p) =>
              p.personaId === personaId ? res.persona : p,
            ),
          };
        });
        setEdits((prev) => {
          const { [personaId]: _, ...rest } = prev;
          return rest;
        });
      } catch (err) {
        setEdits((prev) => ({
          ...prev,
          [personaId]: {
            ...edit,
            saving: false,
            error: (err as Error).message,
          },
        }));
      }
    },
    [client, edits],
  );

  if (!mounted || !client) return null;

  return (
    <section
      id="personas"
      data-testid="persona-card"
      className="space-y-4 border-t border-border pt-4"
    >
      <header className="flex items-center justify-between gap-4">
        <h2 className="text-sm font-semibold">{t('All bots in detail')}</h2>
        <Button variant="outline" onClick={() => { void refresh(); }} disabled={load.status === 'loading'}>{t('Refresh')}</Button>
      </header>

      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => { e.preventDefault(); void handleCreate(); }}
      >
        <label className="flex min-w-36 flex-1 flex-col gap-1 text-xs font-medium" htmlFor="persona-preset">
          {t('Character to start from')}
          <select
            id="persona-preset"
            value={preset}
            onChange={(e) => { setPreset(e.target.value); setCreateError(null); setCreated(null); }}
            disabled={creating}
            className={SELECT_CLASS}
          >
            <option value="">{t('Choose a character')}</option>
            {presets.map((entry) => (
              <option key={entry.personaId} value={entry.personaId}>{entry.displayName}</option>
            ))}
          </select>
        </label>
        <label className="flex min-w-36 flex-1 flex-col gap-1 text-xs font-medium" htmlFor="persona-new-name">
          {t('Name of the new bot')}
          <Input
            id="persona-new-name"
            value={name}
            onChange={(e) => { setName(e.target.value); setCreateError(null); setCreated(null); }}
            disabled={creating}
          />
        </label>
        <Button type="submit" variant="outline" disabled={!preset || !name.trim() || creating}>
          {creating ? t('Making…') : t('Make this bot')}
        </Button>
      </form>
      {presetError ? <PlainError raw={presetError}>{t('The characters to start from could not be read. Press Refresh.')}</PlainError> : null}
      {createError ? <PlainError raw={createError}>{t('The bot could not be made. Try again in a moment.')}</PlainError> : null}
      {created ? <p role="status" className="text-sm text-muted-foreground">{t('{name} is ready.', { name: created })}</p> : null}
      {reloadError ? <PlainError raw={reloadError}>{t('The list could not be read again. Press Refresh.')}</PlainError> : null}

      {load.status === 'idle' || load.status === 'loading' ? (
        <p className="text-sm text-muted-foreground">{t('Loading…')}</p>
      ) : null}

      {load.status === 'error' ? <PlainError raw={load.message}>{t('The bots could not be read. Press Refresh.')}</PlainError> : null}

      {load.status === 'ok' && load.personas.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('No bots yet. Choose a character above and give it a name.')}</p>
      ) : null}

      {load.status === 'ok' && load.personas.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {load.personas.map((persona) => (
            <PersonaRow
              key={persona.personaId}
              persona={persona}
              edit={edits[persona.personaId]}
              onDraftChange={handleDraftChange}
              onSave={handleSave}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

interface PersonaRowProps {
  persona: PersonaWireEntry;
  edit?: EditState;
  onDraftChange: (persona: PersonaWireEntry, field: keyof PersonaEdits, value: string) => void;
  onSave: (persona: PersonaWireEntry) => void;
}

function PersonaRow({ persona, edit, onDraftChange, onSave }: PersonaRowProps) {
  const t = useWords();
  const draft = { ...personaDraft(persona), ...edit?.draft };
  const dirty = Object.keys(changedPersonaEdits(persona, draft)).length > 0;
  useUnsavedEdit(dirty);
  const saving = edit?.saving ?? false;
  const remaining = MAX_DESCRIPTION_LENGTH - draft.description.length;
  const overLimit = remaining < 0;

  return (
    <li
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
      data-testid={`persona-row-${persona.personaId}`}
    >
      <header className="flex items-center gap-2">
        {persona.brandColor ? (
          <span className="inline-block h-3 w-3 rounded-full" style={{ backgroundColor: persona.brandColor }} aria-hidden />
        ) : null}
        <h3 className="text-sm font-semibold">{persona.displayName}</h3>
      </header>

      {persona.botPreparation?.fields.map((field) => (
        <p key={field} className="text-xs text-muted-foreground">{t('In preparation')}: {t(field)}</p>
      ))}
      <label className="flex flex-col gap-1 text-xs font-medium">
        {t('Shown name')}
        <Input
          value={draft.displayName}
          onChange={(e) => onDraftChange(persona, 'displayName', e.target.value)}
          disabled={saving}
          data-testid={`persona-display-name-${persona.personaId}`}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        {t('What it is good at')}
        <textarea
          value={draft.description}
          onChange={(e) => onDraftChange(persona, 'description', e.target.value)}
          rows={2}
          maxLength={MAX_DESCRIPTION_LENGTH * 2}
          placeholder={t('One or two sentences, for example: checks invoices every morning')}
          disabled={saving}
          data-testid={`persona-description-${persona.personaId}`}
          className={cn(
            'w-full rounded-lg border border-input bg-card px-2.5 py-1.5 text-sm font-normal',
            'focus-visible:border-ring focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
            overLimit && 'border-destructive',
          )}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        {t('Instructions')}
        <textarea
          value={draft.systemPrompt}
          onChange={(e) => onDraftChange(persona, 'systemPrompt', e.target.value)}
          rows={5}
          disabled={saving}
          data-testid={`persona-system-prompt-${persona.personaId}`}
          className="w-full rounded-lg border border-input bg-card px-2.5 py-1.5 text-sm font-normal"
        />
      </label>

      <div className="flex items-center justify-between gap-2">
        <span
          className={cn(
            'text-[11px]',
            overLimit ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {draft.description.length} / {MAX_DESCRIPTION_LENGTH}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={() => onSave(persona)}
            disabled={!dirty || saving || overLimit || !draft.displayName.trim()}
            data-testid={`persona-save-${persona.personaId}`}
          >
            {saving ? t('Saving…') : t('Save')}
          </Button>
        </div>
      </div>
      {edit?.error ? <PlainError raw={edit.error}>{t('This could not be saved. Try again in a moment.')}</PlainError> : null}
      <details className="text-xs text-muted-foreground">
        <summary>{t('Technical details')}</summary>
        <code className="font-mono">{persona.personaId}{persona.primaryModel ? ` · ${persona.primaryModel}` : ''}</code>
      </details>
    </li>
  );
}

export function PersonaCard() {
  const t = useWords();
  return <SettingsCard id="personas" className="scroll-mt-8" title={t('Bots')} lead={t('A bot has its own name, character and memory.')}>
    <Link href="/bots" className="text-sm text-link underline underline-offset-4">{t('Make and look after bots')}</Link>
  </SettingsCard>;
}
