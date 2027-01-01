'use client';

// INSTANT-APPS — a ```html-app block of an answer: the finished page is kept on this computer as an app (the same page again changes
// nothing) and one press opens it. Keeping it asks nobody: the page is closed, and what it may do more is asked when it first does it.
import { useContext, useEffect, useState } from 'react';
import { DraftInChat } from './ChatChoices';
import { Check } from 'lucide-react';
import { createPortal } from 'react-dom';
import { InstantAppView } from '@/components/apps/InstantAppView';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { INSTANT_APPS, INSTANT_APP_CHANGED, type InstantApp, type InstantAppBlock } from '@/lib/instant-app';
import { askPhone, usePhoneLook } from '@/lib/phone-look';
import { useWords } from '@/lib/screen-words';

export function InstantAppCard({ block, code }: { block: InstantAppBlock; code: React.ReactNode }) {
  const t = useWords();
  const draftInChat = useContext(DraftInChat);
  const { client } = useDaemon();
  const [kept, setKept] = useState<InstantApp | 'failed' | null>(null);
  const phone = usePhoneLook();
  const [version, setVersion] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let off = false;
    client.fetchJson<{ app: InstantApp; added: boolean; version?: number }>(INSTANT_APPS, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(block) }).then(({ app, added, version: mine }) => {
      if (off) return;
      setKept(app);
      setVersion(mine ?? app.current);
      if (added) window.dispatchEvent(new Event(INSTANT_APP_CHANGED));
    }, () => { if (!off) setKept('failed'); });
    return () => { off = true; };
  }, [client, block.slug, block.html]); // eslint-disable-line react-hooks/exhaustive-deps -- the block is these two
  const run = open && typeof document !== 'undefined' && createPortal(<div className="fixed inset-0 z-50 bg-background"><InstantAppView client={client} slug={block.slug} version={version ?? undefined} onClose={() => setOpen(false)} onErrorDraft={draftInChat ? (text) => { setOpen(false); draftInChat(text); } : undefined} /></div>, document.body);
  if (phone) {
    const ready = kept !== null && kept !== 'failed';
    const other = ready ? kept.versions.filter((one) => one.n !== version).at(-1)?.n : undefined;
    // In the phone app the app opens in its own place, beside or over the chat.
    return <article data-elanous-instant-app-card={block.slug} className="not-prose my-3 w-full">
      <button type="button" disabled={!ready} data-elanous-instant-app-open onClick={() => { if (!askPhone({ act: 'open', slug: block.slug })) setOpen(true); }}
        aria-label={`${block.title} · ${t('Open the app')}`} className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-2.5 text-left">
        <Check className={`size-6 shrink-0 ${ready ? 'text-[#1f7a54] dark:text-[#5cc79a]' : 'text-muted-foreground'}`} aria-hidden />
        <span className="min-w-0 flex-1"><strong className="block truncate font-semibold">{version && version > 1 ? t('Version {n}', { n: version }) : block.title}</strong>
          <span role={kept === 'failed' ? 'alert' : 'status'} className="block text-muted-foreground">{kept === null ? t('Putting it in Apps…') : kept === 'failed' ? t('It could not be kept as an app.') : other ? t('Version {n} is still there', { n: other }) : t('Press to open it')}</span></span>
      </button>{run}</article>;
  }
  return (
    <article data-elanous-instant-app-card={block.slug} className="not-prose my-2 w-full rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <strong className="block truncate">{block.title}</strong>
          <span role={kept === 'failed' ? 'alert' : 'status'} className="text-xs text-muted-foreground">{t(kept === null ? 'Putting it in Apps…' : kept === 'failed' ? 'It could not be kept as an app.' : 'It is in Apps, on every device of yours.')}</span>
        </div>
        <button type="button" disabled={!kept || kept === 'failed'} data-elanous-instant-app-open onClick={() => setOpen(true)} className="shrink-0 rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50">{t('Open the app')}</button>
      </div>
      <details className="mt-2 text-xs"><summary className="cursor-pointer text-muted-foreground">{t('See the code')}</summary>{code}</details>
      {run}
    </article>
  );
}
