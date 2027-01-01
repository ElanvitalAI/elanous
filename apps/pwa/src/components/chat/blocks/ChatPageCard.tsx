'use client';

// CHAT-DRAWS-TABLES-AND-PAGES — a whole HTML page an AI wrote in its answer (a ```html block) is drawn under the words, in the same
// closed frame as a goal's page (lib/made-page.ts): nothing is saved to this computer, so nobody has to allow a file first.
import { useContext, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { MadeFileFrame, MadeFileView, type OwnFiles } from '@/components/goal/MadeFileView';
import { useKorean, useWords } from '@/lib/screen-words';
import { useMadePageTab } from '@/lib/made-page-tab';
import { withPageFont } from '@/lib/page-font';
import { finishPage, pageLookChoices } from '../../../../../../src/design/page-kit/finish';
import { NO_PICTURE, withPagePictures } from '../../../../../../src/acp/page-pictures';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { chatPicture } from '@/lib/chat-file';
import { AnswerElapsed } from './ChatDiagram';

/** A whole page in the answer, once all of it has arrived. `html-page` = a page to look at (drawn); `html` = code somebody asked for
 *  (stays code, one press from being drawn). A piece of HTML, and a page still being written, is null. */
export function wholePage(language: string | null, text: string): string | null {
  return /^(?:html?|html-page)$/i.test(language ?? '') && /^\uFEFF?\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype html|<html[\s>])/i.test(text) && /<\/html\s*>\s*$/i.test(text) ? text : null;
}

const PAGE_OPEN = /^\uFEFF?\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype html|<html[\s>])/i;
// Ignore comments and raw-text elements as well as quoted `>` characters in tags.
const PAGE_TOKEN = /<!--[\s\S]*?(?:-->|$)|<(script|style)\b(?:"[^"]*"|'[^']*'|[^'">])*?>[\s\S]*?(?:<\/\1\s*>|$)|<\/?section\b(?:"[^"]*"|'[^']*'|[^'">])*>/giu;

/** A page still being written, closed after the last finished section so the card can draw that much. null: no section has closed yet. */
export function pageSoFar(text: string): string | null {
  if (!PAGE_OPEN.test(text) || /<\/html\s*>\s*$/i.test(text)) return null;
  let depth = 0, end = 0;
  for (const token of text.matchAll(PAGE_TOKEN)) {
    if (/^<section\b/i.test(token[0])) depth += 1;
    else if (/^<\/section\b/i.test(token[0]) && depth > 0 && --depth === 0) end = token.index! + token[0].length;
  }
  if (!end) return null;
  const head = text.slice(0, end);
  const open = (head.match(/<(head|body)\b/gi) ?? []).map((tag) => tag.slice(1).toLowerCase());
  const close = open.filter((tag, i) => open.indexOf(tag) === i && !new RegExp(`</${tag}\\s*>`, 'i').test(head)).reverse().map((tag) => `</${tag}>`).join('');
  return `${head}${close}</html>`;
}

/** Its title, as a file name Windows takes too. */
export function pageName(html: string): string {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `${title || 'page'}.html`;
}

/** `version`: the same page drawn differently (another theme) is loaded again. Nothing lies over the page: it scrolls in the card.
 *  Beside the chat and over the window the same `data-elanous-chat-page-id` says which card the page belongs to. */
export function ChatPageCard({ name, load, own, version = '', children }: { name: string; version?: string; load: () => Promise<Response>; own?: { page: string; read: OwnFiles }; children?: React.ReactNode }) {
  const t = useWords();
  const id = useId();
  const tab = useMadePageTab(load, own);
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
    <article data-elanous-chat-page={where} data-elanous-chat-page-id={id} className="not-prose my-2 w-full overflow-hidden rounded-lg border border-border bg-card text-xs">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <strong className="min-w-24 flex-1 truncate text-[13px]">{name}</strong>
        {tab && <button type="button" data-elanous-chat-page-browser onClick={() => void tab.open()} className={button}>{t('Open in the browser')}</button>}
        <button type="button" data-elanous-chat-page-side onClick={() => setWhere(where === 'side' ? 'card' : 'side')} className={button}>{t('Open beside')}</button>
        <button type="button" data-elanous-chat-page-full onClick={() => setWhere('full')} className={button}>{t('See it large')}</button>
        <button type="button" data-elanous-chat-page-save onClick={() => void save()} className={button}>{t('Save as a file')}</button>
      </header>
      {where === 'side'
        ? <p className="px-3 py-2 text-muted-foreground">{t('It is open beside the chat.')}</p>
        : <div className="relative h-96"><MadeFileFrame key={version} name={name} load={load} own={own} waiting={t('Waking up…')} /></div>}
      {tab?.failed && <p role="status" className="border-t border-border px-3 py-1.5 text-destructive">{t('It could not be opened in the browser. «Save as a file» works.')}</p>}
      {children}
      {where === 'side' && typeof document !== 'undefined' && document.body && createPortal(
        <aside data-elanous-chat-page-panel data-elanous-chat-page-id={id} aria-label={name} className="fixed inset-y-0 right-0 z-40 flex w-[min(48rem,50vw)] min-w-[20rem] flex-col border-l border-border bg-background shadow-lg">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs">
            <strong className="min-w-0 flex-1 truncate text-sm">{name}</strong>
            <button type="button" data-elanous-chat-page-side-close onClick={() => setWhere('card')} className={button}>{t('Close')}</button>
          </div>
          <div className="min-h-0 flex-1"><MadeFileFrame key={version} name={name} load={load} own={own} waiting={t('Waking up…')} /></div>
        </aside>, document.body)}
      {where === 'full' && <MadeFileView name={name} pageId={id} load={load} own={own} waiting={t('Waking up…')} onClose={() => setWhere('card')} />}
    </article>
  );
}

/** The themes of a page made with the page kit: one press redraws all of it, its pictures too. */
function PageThemes({ html, look, onLook }: { html: string; look: string | null; onLook: (id: string) => void }) {
  const t = useWords();
  const korean = useKorean();
  const choices = pageLookChoices(html);
  if (!choices.length) return null;
  return (
    <div data-elanous-chat-page-themes role="group" aria-label={t('Theme')} className="flex flex-wrap items-center gap-1.5 border-t border-border px-3 py-2">
      <span className="mr-1 font-medium">{t('Theme')}</span>
      {choices.map((choice, i) => (
        <button key={choice.id} type="button" data-elanous-chat-page-theme={choice.id} aria-pressed={look === null ? i === 0 : look === choice.id} onClick={() => onLook(choice.id)}
          className="flex items-center gap-1.5 rounded-full border border-border py-0.5 pl-1 pr-2 hover:bg-muted aria-pressed:border-foreground aria-pressed:font-semibold">
          <span aria-hidden className="h-4 w-4 rounded-full border border-border" style={{ background: `linear-gradient(135deg, ${choice.bg} 0 34%, ${choice.accent} 34% 67%, ${choice.second} 67%)` }} />
          {korean ? choice.ko : choice.name}
        </button>
      ))}
    </div>
  );
}

/** What the card says while the page is still being written, from the last section that has already closed. */
function pageMaking(html: string): string {
  const closed = html.match(/<section\b/gi)?.length ?? 0;
  if (closed <= 1) return 'Writing the top of the page.';
  if (/<footer\b/i.test(html)) return 'Writing the last part of the page.';
  return 'Writing the next part of the page.';
}

/** A page of the answer itself: drawn, or its code — the other one is one press away. `growing`: sections that have closed, while the rest is still being written. `stopped`: the person stopped it there. */
const PAGE_WAITING = ['Reading the next words.', 'Still on this one.', 'The next part is on its way.', 'Putting the words in place.'] as const;

export function AnswerPage({ html, code, drawn: first, growing = false, stopped = false }: { html: string; code: React.ReactNode; drawn: boolean; growing?: boolean; stopped?: boolean }) {
  const t = useWords();
  const elapsed = useContext(AnswerElapsed);
  const [drawn, setDrawn] = useState(first);
  const [look, setLook] = useState<string | null>(null);
  const [missing, setMissing] = useState(0);
  const daemon = useOptionalDaemon();
  if (!drawn) return <div>{code}<button type="button" data-elanous-chat-page-draw onClick={() => setDrawn(true)}
    className="not-prose rounded border border-border px-2 py-0.5 text-xs font-medium hover:bg-muted">{t('See it as a page')}</button></div>;
  // What is shown is what is saved: the sheet, the pictures and the font are inside the file.
  const load = async (): Promise<Response> => {
    const whole = await withPagePictures(html, async (address) => (growing && !stopped ? NO_PICTURE : daemon ? await chatPicture(daemon.client, daemon.sessionId, address) : null));
    setMissing(whole.missing);
    return new Response(await withPageFont(finishPage(whole.html, look ?? undefined)), { headers: { 'content-type': 'text/html; charset=utf-8' } });
  };
  return (
    <ChatPageCard name={pageName(html)} version={`${look ?? ''}:${growing ? html.length : 'whole'}:${daemon?.sessionId ?? ''}`} load={load}>
      {stopped && <p role="status" data-elanous-chat-page-stopped className="border-b border-border px-3 py-1.5 text-muted-foreground">{t('Stopped here. What was written stays.')}</p>}
      {growing && !stopped && <p role="status" data-elanous-chat-page-making className="border-b border-border px-3 py-1.5 text-muted-foreground">{t(pageMaking(html))} <span data-elanous-chat-page-waiting>{t(PAGE_WAITING[Math.floor(elapsed / 1000) % PAGE_WAITING.length]!)}</span></p>}
      {missing > 0 && !growing && <p role="alert" data-elanous-chat-page-missing={missing} className="border-b border-border px-3 py-1.5 text-destructive">{t('A picture could not be put into this page. Ask for it again, or attach it.')}</p>}
      <PageThemes html={html} look={look} onLook={setLook} />
      <details data-elanous-chat-page-code className="border-t border-border px-3 py-1.5"><summary className="cursor-pointer text-muted-foreground">{t('See the code')}</summary>{code}</details>
    </ChatPageCard>
  );
}
