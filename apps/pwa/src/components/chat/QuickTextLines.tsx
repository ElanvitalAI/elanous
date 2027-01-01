// QUICK-TEXTS-ONE-STORE — two small lines over the chat box: what a text still has to ask, and a text that stands only in this browser.
// The page asks itself: the desktop app has no window of the browser for a question.
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { DaemonClient } from '@/lib/daemon-client';
import { useWords } from '@/lib/screen-words';
import { noteOffered, snippetKey, type SharedText } from './ChatSnippets';

/** One field for each name of `{{ask:…}}`. */
export function QuickTextAsk({ names, onDone, onLeave }: { names: readonly string[]; onDone(values: Record<string, string>): void; onLeave(): void }) {
  const t = useWords(), [values, setValues] = useState<Record<string, string>>({});
  const done = (event: FormEvent) => { event.preventDefault(); onDone(Object.fromEntries(names.map(name => [name, values[name] ?? '']))); };
  return <form data-el="quick-text.ask" className="mb-2 flex flex-col gap-2 rounded-md border border-border bg-card p-3" onSubmit={done} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onLeave(); } }}>
    {names.map((name, n) => <label key={name} className="flex flex-col gap-1 text-xs text-muted-foreground">{name}
      <Input autoFocus={n === 0} className="max-sm:h-11" value={values[name] ?? ''} onChange={event => { const { value } = event.target; setValues(now => ({ ...now, [name]: value })); }} /></label>)}
    <span className="flex gap-2"><Button type="submit" size="sm" className="max-sm:h-11">{t('Put it in')}</Button><Button type="button" variant="ghost" size="sm" className="max-sm:h-11" onClick={onLeave}>{t('Cancel')}</Button></span>
  </form>;
}

/** Offered once for each text. Nothing moves without the press. */
export function QuickTextMove({ text, client, onMoved, onLeave }: { text: SharedText; client: DaemonClient; onMoved(): void; onLeave(): void }) {
  const t = useWords(), [state, setState] = useState<'' | 'going' | 'secret' | 'failed'>('');
  const move = async () => {
    setState('going');
    try {
      const response = await client.fetchResponse('/v1/quick/texts', { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ word: text.word, name: text.word, text: text.text }) }); // wait-reason: a computer that does not answer must not keep the line waiting
      if (!response.ok) { setState((await response.json() as { error?: string }).error === 'secret' ? 'secret' : 'failed'); return; }
      window.localStorage.removeItem(snippetKey(text.word));
      onMoved();
    } catch { setState('failed'); }
  };
  return <div role="status" data-el="quick-text.move" className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm">
    <span className="min-w-0 flex-1">{state === 'secret' ? <>{t('Keep secret values in the vault. This text stays only here.')} <Link className="underline underline-offset-4" href="/credentials">{t('Open the key list')}</Link></>
      : state === 'failed' ? t('It could not be moved. It still works here.') : t('«{word}» is only in this browser. Move it, and your phone has it too.', { word: text.word })}</span>
    {state !== 'secret' && <Button type="button" variant="outline" size="sm" className="max-sm:h-11" disabled={state === 'going'} onClick={() => void move()}>{t('Move to this computer')}</Button>}
    <Button type="button" variant="ghost" size="sm" className="max-sm:h-11" onClick={() => { try { noteOffered(text.word, window.localStorage); } catch { /* it is offered again */ } onLeave(); }}>{t(state === 'secret' ? 'Close' : 'Not now')}</Button>
  </div>;
}
