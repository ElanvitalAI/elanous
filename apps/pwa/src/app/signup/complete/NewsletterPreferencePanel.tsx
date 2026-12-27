'use client';

import { useCallback, useEffect, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { NEWSLETTER_REVISION, type NewsletterChoice } from '@/lib/member-signup-intent';

const PATH = '/v1/members/newsletter-preference';

function recordedChoice(value: unknown): NewsletterChoice | null {
  if (!value || typeof value !== 'object') return null;
  const preference = 'preference' in value ? value.preference : value;
  if (!preference || typeof preference !== 'object' || !('revision' in preference) || preference.revision !== NEWSLETTER_REVISION) return null;
  if (!('choice' in preference)) return null;
  return preference.choice === 'opted_in' || preference.choice === 'declined' ? preference.choice : null;
}

export function NewsletterPreferencePanel({ baseUrl }: { baseUrl?: string }) {
  const t = useWords();
  const [savedChoice, setSavedChoice] = useState<NewsletterChoice | null>(null);
  const [choice, setChoice] = useState<NewsletterChoice | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'saving' | 'error'>('loading');
  const [error, setError] = useState('');
  const endpoint = baseUrl ? new URL(PATH, baseUrl).toString() : PATH;

  const recheck = useCallback(async () => {
    setStatus('loading'); setError('');
    try {
      const response = await fetch(endpoint, { credentials: 'include', cache: 'no-store' });
      if (!response.ok) throw new Error('Could not check your newsletter preference. Please try again.');
      const current = recordedChoice(await response.json());
      setSavedChoice(current); setChoice(current); setStatus('ready');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not check your newsletter preference.');
      setStatus('error');
    }
  }, [endpoint]);

  useEffect(() => { void recheck(); }, [recheck]);

  async function save() {
    if (status !== 'ready' || !choice || choice === savedChoice) return;
    setStatus('saving'); setError('');
    try {
      const response = await fetch(endpoint, { method: 'PUT', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ choice, revision: NEWSLETTER_REVISION }) });
      if (!response.ok) throw new Error('Could not save your newsletter preference. Please try again.');
      await recheck();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save your newsletter preference.');
      setStatus('ready');
    }
  }

  return <section aria-label={t('Newsletter preference{suffix}', { suffix: '' })} className="space-y-3 rounded-lg border border-border p-4">
    <h2 className="font-semibold">{t("Check newsletter preference")}</h2>
    {status === 'loading' ? <p>{t("Checking preference…")}</p> : <>
      {status !== 'error' && <p className="text-sm" role="status">{savedChoice === 'opted_in' ? t("You are subscribed.")
        : savedChoice === 'declined' ? t("You are not subscribed.") : t("No preference has been recorded.")}</p>}
      <fieldset disabled={status === 'saving' || status === 'error'} className="space-y-2">
        <legend className="text-sm font-medium">{t("Newsletter choice")}</legend>
        <label className="flex items-center gap-2 text-sm"><input type="radio" name="newsletterPreference" value="opted_in"
          checked={choice === 'opted_in'} onChange={() => setChoice('opted_in')} />{t("Subscribe")}</label>
        <label className="flex items-center gap-2 text-sm"><input type="radio" name="newsletterPreference" value="declined"
          checked={choice === 'declined'} onChange={() => setChoice('declined')} />{t("Do not subscribe")}</label>
      </fieldset>
      <div className="flex gap-2">
        <button type="button" disabled={status !== 'ready' || !choice || choice === savedChoice} onClick={() => void save()}
          className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">{status === 'saving' ? t("Saving…") : t("Save choice")}</button>
        <button type="button" disabled={status === 'saving'} onClick={() => void recheck()}
          className="rounded-md border px-3 py-2 text-sm">{t("Check again")}</button>
      </div>
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
  </section>;
}
