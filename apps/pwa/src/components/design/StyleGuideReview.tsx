'use client';

import { useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import { DESIGN_BOARDS_API } from '@/lib/design/design-boards-client';
import { withProject } from '@/lib/design/design-project';

export type StyleGuideRef = { use: string; hash: string };
type Client = Pick<DaemonClient, 'fetchResponse'>;

/** Review the saved bytes before the authenticated member explicitly confirms that version. */
export function StyleGuideReview({ client, onSelect }: { client: Client; onSelect: (ref: StyleGuideRef | null) => void }) {
  const [use, setUse] = useState('');
  const [text, setText] = useState('');
  const [review, setReview] = useState<(StyleGuideRef & { text: string }) | null>(null);
  const [guides, setGuides] = useState<{ hash: string; text: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function call(body: object): Promise<Record<string, unknown>> {
    const response = await client.fetchResponse(withProject(DESIGN_BOARDS_API), {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json() as Record<string, unknown>;
    if (!response.ok || result.ok !== true) throw new Error(typeof result.reason === 'string' ? result.reason : 'Request failed');
    return result;
  }
  async function findGuides() {
    setBusy(true); setMessage(''); setGuides(null); setReview(null); onSelect(null);
    try {
      const result = await call({ action: 'list-style-guides', use });
      if (!Array.isArray(result.guides) || !result.guides.every((item: unknown) => item && typeof item === 'object' && typeof (item as { hash?: unknown }).hash === 'string' && typeof (item as { text?: unknown }).text === 'string')) throw new Error('Invalid guide list');
      setGuides(result.guides as { hash: string; text: string }[]);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to find guides'); }
    finally { setBusy(false); }
  }
  async function prepare() {
    setBusy(true); setMessage(''); setReview(null); setGuides(null); onSelect(null);
    try {
      const saved = await call({ action: 'save-style-guide', use, text });
      if (typeof saved.hash !== 'string') throw new Error('Guide could not be saved');
      const ref = { use, hash: saved.hash };
      const loaded = await call({ action: 'read-style-guide', ...ref });
      if (typeof loaded.text !== 'string' || loaded.text !== text) throw new Error('Guide changed before review');
      setReview({ ...ref, text: loaded.text });
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to review guide'); }
    finally { setBusy(false); }
  }
  async function confirm() {
    if (!review) return;
    setBusy(true); setMessage('');
    try {
      await call({ action: 'confirm-style-guide', use: review.use, hash: review.hash });
      onSelect({ use: review.use, hash: review.hash });
      setMessage('Confirmed. This exact guide will be used for the next board.');
    } catch (error) { onSelect(null); setMessage(error instanceof Error ? error.message : 'Unable to confirm guide'); }
    finally { setBusy(false); }
  }
  function changed() { setReview(null); setGuides(null); onSelect(null); setMessage(''); }
  return <details className="rounded-xl border border-border p-4" data-el="design.style-guide">
    <summary>Review a style guide for this board</summary>
    <div className="mt-3 space-y-3">
      <label className="block">Use <input aria-label="Style guide use" value={use} disabled={busy} onChange={e => { changed(); setUse(e.target.value); }} placeholder="newsletter" className="block w-full rounded border bg-transparent p-2" /></label>
      <button type="button" disabled={busy || !use.trim()} onClick={findGuides} className="rounded border px-3 py-2 disabled:opacity-40">Find confirmed guides</button>
      {guides && (guides.length ? <ul aria-label="Confirmed guides" className="space-y-2">{guides.map(guide => <li key={guide.hash} className="rounded border p-2">
        <p className="break-all">Version: {guide.hash}</p><pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{guide.text}</pre>
        <button type="button" disabled={busy} onClick={() => { onSelect({ use, hash: guide.hash }); setMessage('Selected. This exact guide will be used for the next board.'); }} className="rounded border px-3 py-2">Use this version</button>
      </li>)}</ul> : <p>No confirmed guides for this use.</p>)}
      <label className="block">Guide <textarea aria-label="Style guide text" value={text} disabled={busy} onChange={e => { changed(); setText(e.target.value); }} maxLength={16000} className="block w-full rounded border bg-transparent p-2" /></label>
      <button type="button" disabled={busy || !use.trim() || !text.trim()} onClick={prepare} className="rounded border px-3 py-2 disabled:opacity-40">Review saved guide</button>
      {review && <section aria-label="Saved guide to confirm" className="space-y-2">
        <p>Review this exact saved version before confirming. Sign in as a member to confirm.</p>
        <p>Use: {review.use}</p><p className="break-all">Version: {review.hash}</p>
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded border p-3">{review.text}</pre>
        <button type="button" disabled={busy} onClick={confirm} className="rounded border px-3 py-2 disabled:opacity-40">Confirm this version</button>
      </section>}
      {message && <p role="status">{message}</p>}
    </div>
  </details>;
}
