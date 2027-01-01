'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';
import { WRITING_STYLE_PATH } from '../../../../../src/nexus/api/rest-route-paths';

type WritingStyleScope = 'work' | 'private';

interface WritingStyleProfileWire {
  readonly scope: WritingStyleScope;
  readonly enabled: boolean;
  readonly updatedAt: string;
  readonly body: string;
}

interface ProfilesResponse {
  readonly work: WritingStyleProfileWire | null;
  readonly private: WritingStyleProfileWire | null;
}

export function WritingStyleCard() {
  const t = useWords();
  const client = useOptionalDaemon()?.client ?? null;
  const [scope, setScope] = useState<WritingStyleScope>('work');
  const [profiles, setProfiles] = useState<ProfilesResponse>({ work: null, private: null });
  const [addedText, setAddedText] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!client) return;
    try {
      const res = await client.fetchJson<ProfilesResponse>(WRITING_STYLE_PATH);
      setProfiles(res);
      setDraftBody(res[scope]?.body ?? '');
    } catch {
      setStatus('Could not read writing style profiles.');
    }
  }, [client, scope]);

  useEffect(() => { void load(); }, [load]);

  const active = profiles[scope];
  useEffect(() => { setDraftBody(active?.body ?? ''); }, [active?.body, scope]);

  if (!client) return null;

  const learn = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const res = await client.fetchJson<{ ok: boolean; profile?: WritingStyleProfileWire; message?: string }>(`${WRITING_STYLE_PATH}/learn`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope, addedText }),
      });
      if (!res.ok) {
        setStatus(res.message ?? '아직 부족해요');
      } else if (res.profile) {
        setProfiles((prev) => ({ ...prev, [scope]: res.profile! }));
        setDraftBody(res.profile.body);
        setStatus('Updated writing style profile.');
      }
    } catch {
      setStatus('Could not learn writing style.');
    }
    setBusy(false);
  };

  const toggle = async (enabled: boolean) => {
    setBusy(true);
    setStatus(null);
    try {
      const res = await client.fetchJson<{ profile: WritingStyleProfileWire }>(`${WRITING_STYLE_PATH}/${scope}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      setProfiles((prev) => ({ ...prev, [scope]: res.profile }));
    } catch {
      setStatus('Could not update writing style.');
    }
    setBusy(false);
  };

  const saveEdit = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const res = await client.fetchJson<{ profile: WritingStyleProfileWire }>(`${WRITING_STYLE_PATH}/${scope}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: draftBody }),
      });
      setProfiles((prev) => ({ ...prev, [scope]: res.profile }));
      setStatus('Saved changes.');
    } catch {
      setStatus('Could not save writing style.');
    }
    setBusy(false);
  };

  const remove = async () => {
    setBusy(true);
    setStatus(null);
    try {
      await client.fetchJson(`${WRITING_STYLE_PATH}/${scope}`, { method: 'DELETE' });
      setProfiles((prev) => ({ ...prev, [scope]: null }));
      setDraftBody('');
      setStatus('Deleted writing style profile.');
    } catch {
      setStatus('Could not delete writing style.');
    }
    setBusy(false);
  };

  return (
    <SettingsCard
      title={t('My writing style')}
      lead={t('Learns from your local chats only when you press the button, and never sends source text to our server.')}
      data-el="settings.writing-style"
      actions={active ? (
        <input
          type="checkbox"
          role="switch"
          className="size-5"
          checked={active.enabled}
          disabled={busy}
          aria-label={t('Use writing style for drafts')}
          onChange={() => void toggle(!active.enabled)}
        />
      ) : null}
    >
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('Writing style profile scope')}>
        {(['work', 'private'] as const).map((item) => (
          <Button
            key={item}
            type="button"
            variant={scope === item ? 'default' : 'outline'}
            aria-pressed={scope === item}
            onClick={() => setScope(item)}
          >
            {item === 'work' ? t('Work') : t('Private')}
          </Button>
        ))}
      </div>
      <textarea
        className="w-full rounded-md border border-border bg-surface p-2 text-sm"
        rows={3}
        placeholder={t('Optional sample sentences you wrote')}
        value={addedText}
        onChange={(e) => setAddedText(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy} onClick={() => void learn()}>내 글투 배우기</Button>
      </div>
      {active && (
        <div className="space-y-2">
          <textarea
            className="w-full rounded-md border border-border bg-surface p-2 text-sm font-mono"
            rows={8}
            aria-label={t('Writing style page')}
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => void saveEdit()}>{t('Save')}</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void remove()}>{t('Delete')}</Button>
          </div>
        </div>
      )}
      {status && <p role="status" className="text-xs text-muted-foreground">{status}</p>}
    </SettingsCard>
  );
}
