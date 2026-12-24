'use client';

// CHAT-DRAWS-TABLES-AND-PAGES — a whole HTML page an AI wrote in its answer (a ```html block) is drawn under the words, in the same
// closed frame as a goal's page (lib/made-page.ts): nothing is saved to this computer, so nobody has to allow a file first.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MadeFileFrame, MadeFileView, type OwnFiles } from '@/components/goal/MadeFileView';
import { useWords } from '@/lib/screen-words';

/** A whole page in the answer, once all of it has arrived. `html-page` = a page to look at (drawn); `html` = code somebody asked for
 *  (stays code, one press from being drawn). A piece of HTML, and a page still being written, is null. */
export function wholePage(language: string | null, text: string): string | null {
  return /^(?:html?|html-page)$/i.test(language ?? '') && /^\uFEFF?\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype html|<html[\s>])/i.test(text) && /<\/html\s*>\s*$/i.test(text) ? text : null;
}

/** Its title, as a file name Windows takes too. */
export function pageName(html: string): string {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `${title || 'page'}.html`;
}

export function ChatPageCard({ name, load, own, children }: { name: string; load: () => Promise<Response>; own?: { page: string; read: OwnFiles }; children?: React.ReactNode }) {
  const t = useWords();
  const [where, setWhere] = useState<'card' | 'side' | 'full'>('card');
  useEffect(() => {
    if (where !== 'side' || typeof window === 'undefined') return;
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') setWhere('card'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [where]);
  const save = async (): Promise<void> => {
    const url = URL.createObjectURL(await (await load()).blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const button = 'shrink-0 rounded border border-border px-2 py-0.5 font-medium hover:bg-muted';
  return (
    <article data-elanous-chat-page={where} className="not-prose my-2 w-full overflow-hidden rounded-lg border border-border bg-card text-xs">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <strong className="min-w-24 flex-1 truncate text-[13px]">{name}</strong>
        <button type="button" data-elanous-chat-page-side onClick={() => setWhere(where === 'side' ? 'card' : 'side')} className={button}>{t('Open beside')}</button>
        <button type="button" data-elanous-chat-page-full onClick={() => setWhere('full')} className={button}>{t('See it large')}</button>
        <button type="button" data-elanous-chat-page-save onClick={() => void save()} className={button}>{t('Save as a file')}</button>
      </header>
      {where === 'side'
        ? <p className="px-3 py-2 text-muted-foreground">{t('It is open beside the chat.')}</p>
        : <div className="h-96"><MadeFileFrame name={name} load={load} own={own} /></div>}
      {children}
      {where === 'side' && typeof document !== 'undefined' && document.body && createPortal(
        <aside data-elanous-chat-page-panel aria-label={name} className="fixed inset-y-0 right-0 z-40 flex w-[min(48rem,50vw)] min-w-[20rem] flex-col border-l border-border bg-background shadow-lg">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs">
            <strong className="min-w-0 flex-1 truncate text-sm">{name}</strong>
            <button type="button" data-elanous-chat-page-side-close onClick={() => setWhere('card')} className={button}>{t('Close')}</button>
          </div>
          <div className="min-h-0 flex-1"><MadeFileFrame name={name} load={load} own={own} /></div>
        </aside>, document.body)}
      {where === 'full' && <MadeFileView name={name} load={load} own={own} onClose={() => setWhere('card')} />}
    </article>
  );
}

/** A page of the answer itself: drawn, or its code — the other one is one press away. */
export function AnswerPage({ html, code, drawn: first }: { html: string; code: React.ReactNode; drawn: boolean }) {
  const t = useWords();
  const [drawn, setDrawn] = useState(first);
  if (!drawn) return <div>{code}<button type="button" data-elanous-chat-page-draw onClick={() => setDrawn(true)}
    className="not-prose rounded border border-border px-2 py-0.5 text-xs font-medium hover:bg-muted">{t('See it as a page')}</button></div>;
  return (
    <ChatPageCard name={pageName(html)} load={async () => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })}>
      <details data-elanous-chat-page-code className="border-t border-border px-3 py-1.5"><summary className="cursor-pointer text-muted-foreground">{t('See the code')}</summary>{code}</details>
    </ChatPageCard>
  );
}
