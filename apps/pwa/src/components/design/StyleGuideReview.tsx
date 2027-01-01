'use client';

import { useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import { DESIGN_BOARDS_API } from '@/lib/design/design-boards-client';
import { useWords } from '@/lib/screen-words';
import { PlainError } from '@/components/shell/PlainError';
import { withProject } from '@/lib/design/design-project';

export type StyleGuideRef = { use: string; hash: string };
type Client = Pick<DaemonClient, 'fetchResponse'>;

/** Review the saved bytes before the authenticated member explicitly confirms that version. */
export function StyleGuideReview({ client, onSelect }: { client: Client; onSelect: (ref: StyleGuideRef | null) => void }) {
  const t = useWords();
  const [use, setUse] = useState('');
  const [text, setText] = useState('');
  const [review, setReview] = useState<(StyleGuideRef & { text: string }) | null>(null);
  const [guides, setGuides] = useState<{ hash: string; text: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');

  async function call(body: object): Promise<Record<string, unknown>> {
    const response = await client.fetchResponse(withProject(DESIGN_BOARDS_API), {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json() as Record<string, unknown>;
    if (!response.ok || result.ok !== true) throw new Error(typeof result.reason === 'string' ? result.reason : 'Request failed');
    return result;
  }
  async function findGuides() {
    setBusy(true); setMessage(''); setFailure(''); setGuides(null); setReview(null); onSelect(null);
    try {
      const result = await call({ action: 'list-style-guides', use });
      if (!Array.isArray(result.guides) || !result.guides.every((item: unknown) => item && typeof item === 'object' && typeof (item as { hash?: unknown }).hash === 'string' && typeof (item as { text?: unknown }).text === 'string')) throw new Error('Invalid guide list');
      setGuides(result.guides as { hash: string; text: string }[]);
    } catch (error) { setFailure(error instanceof Error ? error.message : 'Unable to find guides'); }
    finally { setBusy(false); }
  }
  async function prepare() {
    setBusy(true); setMessage(''); setFailure(''); setReview(null); setGuides(null); onSelect(null);
    try {
      const saved = await call({ action: 'save-style-guide', use, text });
      if (typeof saved.hash !== 'string') throw new Error('Guide could not be saved');
      const ref = { use, hash: saved.hash };
      const loaded = await call({ action: 'read-style-guide', ...ref });
      if (typeof loaded.text !== 'string' || loaded.text !== text) throw new Error('Guide changed before review');
      setReview({ ...ref, text: loaded.text });
    } catch (error) { setFailure(error instanceof Error ? error.message : 'Unable to review guide'); }
    finally { setBusy(false); }
  }
  async function confirm() {
    if (!review) return;
    setBusy(true); setMessage(''); setFailure('');
    try {
      await call({ action: 'confirm-style-guide', use: review.use, hash: review.hash });
      onSelect({ use: review.use, hash: review.hash });
      setMessage('Confirmed. This exact guide will be used for the next board.');
    } catch (error) { onSelect(null); setFailure(error instanceof Error ? error.message : 'Unable to confirm guide'); }
    finally { setBusy(false); }
  }
  function changed() { setReview(null); setGuides(null); onSelect(null); setMessage(''); setFailure(''); }
  return <details className="rounded-lg border border-border bg-card p-4 text-sm" data-el="design.style-guide">
    <summary>{t('Review a style guide for this board')}</summary>
    <div className="mt-3 space-y-3">
      <label className="block">{t('What it is for')} <input aria-label={t('Style guide use')} value={use} disabled={busy} onChange={e => { changed(); setUse(e.target.value); }} placeholder={t('newsletter')} className="mt-1 block h-8 w-full rounded-lg border border-input bg-card px-2.5" /></label>
      <button type="button" disabled={busy || !use.trim()} onClick={findGuides} className="h-8 rounded-lg border border-input bg-card px-3 text-[13px] font-medium disabled:opacity-40">{t('Find confirmed guides')}</button>
      {guides && (guides.length ? <ul aria-label={t('Confirmed guides')} className="space-y-2">{guides.map(guide => <li key={guide.hash} className="rounded-lg border border-border p-3">
        <details className="text-xs text-muted-foreground"><summary>{t('Version')}</summary><code className="break-all">{guide.hash}</code></details><pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{guide.text}</pre>
        <button type="button" disabled={busy} onClick={() => { onSelect({ use, hash: guide.hash }); setMessage('Selected. This exact guide will be used for the next board.'); }} className="h-8 rounded-lg border border-input bg-card px-3 text-[13px] font-medium disabled:opacity-40">{t('Use this version')}</button>
      </li>)}</ul> : <p>{t('No confirmed guides for this use.')}</p>)}
      <label className="block">{t('Style guide text')} <textarea aria-label={t('Style guide text')} value={text} disabled={busy} onChange={e => { changed(); setText(e.target.value); }} maxLength={16000} className="mt-1 block w-full rounded-lg border border-input bg-card p-2.5" /></label>
      <button type="button" disabled={busy || !use.trim() || !text.trim()} onClick={prepare} className="h-8 rounded-lg border border-input bg-card px-3 text-[13px] font-medium disabled:opacity-40">{t('Review saved guide')}</button>
      {review && <section aria-label={t('Saved guide to confirm')} className="space-y-2">
        <p>{t('Review this exact saved version before confirming. Sign in as a member to confirm.')}</p>
        <p>{t('What it is for')}: {review.use}</p><details className="text-xs text-muted-foreground"><summary>{t('Version')}</summary><code className="break-all">{review.hash}</code></details>
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border p-3">{review.text}</pre>
        <button type="button" disabled={busy} onClick={confirm} className="h-8 rounded-lg border border-input bg-card px-3 text-[13px] font-medium disabled:opacity-40">{t('Confirm this version')}</button>
      </section>}
      {message && <p role="status">{t(message)}</p>}
      {failure && <PlainError raw={failure}>{failure === 'member-connection-required' ? t('Sign in as a member first, then confirm.') : t('That did not work. Try again in a moment.')}</PlainError>}
    </div>
  </details>;
}
