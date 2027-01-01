'use client';

import { useCallback, useEffect, useState } from 'react';
import { ENGLISH_DESCRIPTIONS } from '@/lib/answer-depth-descriptions';
import { useKorean, useWords } from '@/lib/screen-words';
import { Button } from '@/components/ui/button';
import { PlainError } from '@/components/shell/PlainError';
import { SettingsCard } from './SettingsCard';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { NexusApiError, type AnswerPriorityResponse, type AnswerPriorityValue } from '@/nexus/client';

/** What each saved value is called on the screen; a value this list does not know keeps the server's own label. */
const DEPTH_NAMES: Partial<Record<AnswerPriorityValue, string>> = { cost: 'Quick answers', balanced: 'Normal answers', quality: 'Careful answers', exhaustive: 'All the way' };

export interface AnswerDepthClient {
  getAnswerPriority(): Promise<AnswerPriorityResponse>;
  setAnswerPriority(value: AnswerPriorityValue): Promise<{ value: AnswerPriorityValue }>;
}

function errorMessage(error: unknown): string {
  if (error instanceof NexusApiError && error.body && typeof error.body === 'object') {
    const body = error.body as { reason?: string; error?: string };
    return body.reason ?? body.error ?? error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

export function AnswerDepthCard({ client: providedClient, namesOnly = false }: { client?: AnswerDepthClient; /** First setup: the four names, without the turn counts. */ namesOnly?: boolean } = {}) {
  const t = useWords();
  const korean = useKorean();
  const contextClient = useOptionalNexusClient();
  const client = providedClient ?? contextClient;
  const [snapshot, setSnapshot] = useState<AnswerPriorityResponse | null>(null);
  const [selected, setSelected] = useState<AnswerPriorityValue | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const refresh = useCallback(async () => {
    if (!client) return;
    try {
      const response = await client.getAnswerPriority();
      setSnapshot(response);
      setSelected(response.effective);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [client]);

  useEffect(() => { void refresh(); }, [refresh]);

  const name = (choice: AnswerPriorityResponse['choices'][number]) => { const known = DEPTH_NAMES[choice.value]; return known ? t(known) : choice.label; };
  const current = snapshot?.choices.find((choice) => choice.value === snapshot.effective);

  const save = async () => {
    if (!client || !selected) return;
    setSaving(true);
    setSaved(false);
    setError('');
    try {
      const response = await client.setAnswerPriority(selected);
      setSnapshot((current) => current && { ...current, value: response.value, effective: response.value });
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard title={t('Answer depth')} lead={t('Choose how deeply tools are used in each answer.')} data-testid="answer-depth-card">
      {snapshot && (
        <>
          <fieldset className="space-y-2">
            <legend className="text-xs text-muted-foreground">{t('Current value: {value}', { value: current ? name(current) : snapshot.effective })}</legend>
            {snapshot.choices.map((choice) => (
              <label key={choice.value} className="flex cursor-pointer items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="answer-depth"
                  value={choice.value}
                  checked={selected === choice.value}
                  onChange={() => { setSelected(choice.value); setSaved(false); }}
                />
                <span><span className="font-medium">{name(choice)}</span>{!namesOnly && <span className="block text-xs text-muted-foreground">{korean ? choice.description : (ENGLISH_DESCRIPTIONS[choice.description] ?? choice.description)}</span>}</span>
              </label>
            ))}
          </fieldset>
          <Button type="button" variant="outline" onClick={() => void save()} disabled={saving || !selected}>{t('Save')}</Button>
          {saved && <p role="status" className="text-xs">{t('Saved.')}</p>}
        </>
      )}
      {error && <PlainError raw={error}>{t('Could not read or save the answer depth. Try again in a moment.')}</PlainError>}
    </SettingsCard>
  );
}
