'use client';

// MADE-FILE-OPENS — a file Elanous made, shown over the whole window. The bytes come through the page's own client: a bare address
// (an <a> or an <iframe src>) carries no token, so in the app it showed a white box or {"error":"unauthorized"} (12-24, Windows).
// A page is drawn in a closed frame with a closed policy (lib/made-page.ts), never at the app's address.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MADE_PAGE_SANDBOX, madePageDoc, wantsInternet, withOwnFiles } from '@/lib/made-page';
import { useWords } from '@/lib/screen-words';

export type MadeFile = { readonly kind: 'page'; readonly text: string } | { readonly kind: 'text'; readonly text: string } | { readonly kind: 'image'; readonly url: string } | { readonly kind: 'pdf'; readonly url: string };

const kindOf = (name: string, mime: string): MadeFile['kind'] | null =>
  /html/i.test(mime) || /\.html?$/i.test(name) ? 'page' : /^image\//i.test(mime) ? 'image' : /pdf/i.test(mime) ? 'pdf'
    : /^text\/|json|xml|yaml|javascript/i.test(mime) || /\.(?:md|txt|csv|css|tsx?|jsx?)$/i.test(name) ? 'text' : null;

/** What can be shown here; the caller says «no» for the rest instead of opening an empty window. */
export function canShow(name: string, mime: string): boolean { return kindOf(name, mime) !== null; }

/** `own` reads another file of the same run (null = the run made no such file): a page in several files is drawn whole. */
export type OwnFiles = (path: string) => Promise<Response | null>;

export async function madeFileOf(name: string, response: Response, own?: { page: string; read: OwnFiles }): Promise<MadeFile> {
  if (!response.ok) throw new Error(String(response.status));
  const kind = kindOf(name, response.headers.get('content-type') ?? '');
  if (kind === 'page') { const html = await response.text(); return { kind, text: own ? await withOwnFiles(html, own.page, own.read) : html }; }
  if (kind === 'text') return { kind, text: await response.text() };
  if (kind === null) throw new Error('kind');
  return { kind, url: URL.createObjectURL(await response.blob()) };
}

function MadePage({ name, html, waiting }: { name: string; html: string; waiting?: string }) {
  const t = useWords();
  const [ready, setReady] = useState(false);
  const loads = useRef(0);
  const [left, setLeft] = useState(false);
  if (left) return <p role="alert" className="p-4 text-sm">{t('This page tried to go to another address, so it was closed.')}</p>;
  return (
    <div className="flex h-full flex-col">
      {wantsInternet(html) && <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">{t('Pictures and fonts from the internet are not shown here. Open the file in a browser to see them.')}</p>}
      {waiting && !ready && <p role="status" className="p-4 text-sm text-muted-foreground">{waiting}</p>}
      {/* the first load is the page itself; a second one is the page leaving for another address */}
      <iframe title={name} srcDoc={madePageDoc(html)} sandbox={MADE_PAGE_SANDBOX} referrerPolicy="no-referrer" onLoad={() => { loads.current += 1; if (loads.current > 1) setLeft(true); else setReady(true); }}
        data-elanous-made-page className={`min-h-0 w-full flex-1 border-0 bg-white ${waiting && !ready ? 'invisible absolute' : ''}`} />
    </div>
  );
}

/** The file itself, in the space it is given. */
export function MadeFileFrame({ name, load, own, waiting }: { name: string; load: () => Promise<Response>; own?: { page: string; read: OwnFiles }; waiting?: string }) {
  const t = useWords();
  const [file, setFile] = useState<MadeFile | 'failed' | null>(null);
  useEffect(() => {
    let off = false;
    let url: string | null = null;
    setFile(null);
    load().then((response) => madeFileOf(name, response, own)).then((got) => {
      if ('url' in got) url = got.url;
      if (off) { if (url) URL.revokeObjectURL(url); return; }
      setFile(got);
    }, () => { if (!off) setFile('failed'); });
    return () => { off = true; if (url) URL.revokeObjectURL(url); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one file per mount; the caller gives a key per file
  }, [name]);
  if (file === null) return <p role="status" className="p-4 text-sm text-muted-foreground">{waiting ?? t('Opening…')}</p>;
  if (file === 'failed') return <p role="alert" className="p-4 text-sm">{t('This file could not be opened here.')}</p>;
  if (file.kind === 'page') return <MadePage name={name} html={file.text} waiting={waiting} />;
  if (file.kind === 'image') return <img src={file.url} alt={name} className="mx-auto max-h-full max-w-full object-contain" />;
  if (file.kind === 'pdf') return <iframe title={name} src={file.url} className="h-full w-full border-0 bg-white" />;
  return <pre className="whitespace-pre-wrap break-words p-3 font-mono text-xs">{file.text.slice(0, 200_000)}</pre>;
}

export function MadeFileView({ name, pageId, load, own, waiting, onSave, onClose }: { name: string; pageId?: string; onSave?: () => void; load: () => Promise<Response>; own?: { page: string; read: OwnFiles }; waiting?: string; onClose: () => void }) {
  const t = useWords();
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  const layer = (
    <section role="dialog" aria-modal="true" aria-label={name} data-elanous-made-file={name} data-elanous-chat-page-id={pageId} className="fixed inset-0 z-50 flex flex-col bg-background">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{name}</h3>
        {onSave && <button type="button" onClick={onSave} data-elanous-made-file-save className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted max-sm:min-h-11">{t('Save as a file')}</button>}
        <button type="button" autoFocus onClick={onClose} data-elanous-made-file-close className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted max-sm:min-h-11">{t('Close')}</button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-muted/40"><MadeFileFrame key={name} name={name} load={load} own={own} waiting={waiting} /></div>
    </section>
  );
  return typeof document === 'undefined' || !document.body ? layer : createPortal(layer, document.body);
}
