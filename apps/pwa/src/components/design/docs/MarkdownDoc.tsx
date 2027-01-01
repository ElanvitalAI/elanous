'use client';

// DESIGN-DOCS-MARKDOWN — a Markdown document of the project in the shared editor (components/markdown). Text that is not saved is kept as a
// draft, like in the plain viewer; the file is written when the person says so.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HeadingList } from '@/components/markdown/HeadingList';
import MarkdownEditor, { type MarkdownEditorHandle } from '@/components/markdown/MarkdownEditor';
import type { MarkdownPorts } from '@/components/markdown/MarkdownView';
import { PrintSheet } from '@/components/markdown/PrintSheet';
import { linkedPath, type Heading } from '@/components/markdown/markdown-rules';
import { useMarkdownFile, type FileRead, type MarkdownFilePort } from '@/components/markdown/use-markdown-file';
import { create, list, read, readPicture, write, writeBlob, type DocsClient } from '@/lib/design/design-docs-client';
import { WorkbookExport } from './WorkbookExport';
import { dropDraft, keepDraft, readDraft } from '@/lib/design/doc-drafts';
import { phoneQueuePersistence, usePhoneEditsQueue } from '@/lib/design/phone-edits-queue';
import { DOC_BAR_MAIN, DocBar, DocBarMore, DocReadOnly } from '@/lib/design/doc-bar';
import { useAskAi } from '@/lib/use-ask-ai';
import { useWords } from '@/lib/screen-words';
import { ToDrawingButton } from './ToDrawingButton';
import { docEditable, docKind, docPicture } from '../../../../../../src/design/docs/doc-kinds';
import type { DocViewProps } from './viewers';

const SAID: Readonly<Record<string, string>> = {
  gone: 'This file is not there any more.', 'too-large': 'This file is too large to open here.', outside: 'This file is outside the project folder.',
  'invalid-state-metadata': 'The lines at the top of this file cannot be read, so it was not saved. Your text is still here.',
  'not-a-document': 'This kind of file cannot be shown here.', 'not-editable': 'This file can only be read here.', 'not-kept': 'This browser cannot keep your text. Save before you leave.',
};

export function docFile(client: DocsClient, path: string, onReview: () => void): MarkdownFilePort {
  const open = async (): Promise<FileRead> => {
    const seen = await read(client, path);
    if (!seen.ok) return seen;
    return seen.text === undefined ? { ok: false, reason: 'not-a-document' } : { ok: true, text: seen.text, version: seen.version };
  };
  return {
    read: open,
    write: async (text, version) => {
      if (client.lookOnly) return { ok: false, reason: 'not-editable' };
      const result = version !== undefined ? await write(client, path, text, String(version)) : await create(client, path, text);
      if (result.ok && 'movedToReview' in result && result.movedToReview) onReview();
      return result;
    },
    ...(client.lookOnly ? {} : { draft: { read: () => readDraft(path), keep: (text: string, version: string) => keepDraft(path, { text, version }), drop: () => dropDraft(path) } }),
  };
}

/** `내부 문서 `a`` → a drawing beside it named after the note. */
const drawingButton = (client: DocsClient, path: string, open: (path: string) => void) => (source: string) => <ToDrawingButton client={client} path={path} source={source} onOpen={open} />;

const NOT_KEPT: Readonly<Record<string, string>> = { 'too-large': 'This picture is too large. It can be 20 MB.', 'not-editable': 'Only PNG, JPG, WebP and GIF pictures can be put in.', kind: 'Only PNG, JPG, WebP and GIF pictures can be put in.' };

/** The picture's own name when it has one; one from the clipboard is named by the moment. */
export function pictureName(file: { readonly name: string; readonly type: string }, now: Date, turn: number): string {
  const ending = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[file.type] ?? '';
  const own = file.name.replace(/\.[^.]*$/u, '').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 60), two = (n: number) => String(n).padStart(2, '0');
  const name = !own || /^(?:image|blob|clipboard)$/iu.test(own) ? `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}` : own;
  return `${name}${turn ? `-${turn + 1}` : ''}.${ending}`;
}

export function docPorts(client: DocsClient, path: string, open: (path: string, ref?: string) => void, missing: (name: string) => void, tell: (words: string) => void): MarkdownPorts & { close(): void } {
  const pictures = new Map<string, Promise<string | undefined>>(), made: string[] = [];
  const names = async () => (await list(client)).files.filter((one) => one.kind === 'markdown').map((one) => one.path);
  const bare = (one: string) => one.slice(one.lastIndexOf('/') + 1).replace(/\.md$/iu, '');
  return {
    close: () => { made.forEach((url) => URL.revokeObjectURL(url)); },
    drawings: true,
    imageSrc: (src) => {
      // Foreign documents must not load their own URLs. Return a promise so the live editor
      // does not fall back to the original source when the picture is refused.
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(src)) return Promise.resolve(undefined);
      let known = pictures.get(src);
      if (!known) pictures.set(src, known = (async () => {
        const place = linkedPath(path, src)?.path, drawing = /\.excalidraw$/iu.test(src);
        const look = async (at: string) => {
          if (!drawing) { const seen = await readPicture(client, at); return seen.ok ? seen.blob : undefined; }
          const seen = await read(client, at);
          return seen.ok && seen.text !== undefined ? (await import('@/lib/design/drawing-picture')).drawingPicture(seen.text) : undefined;
        };
        let blob = place ? await look(place).catch(() => undefined) : undefined;
        // «![[plan.excalidraw]]» names a file wherever it is in the project.
        if (!blob && place && drawing && !src.includes('/')) {
          const bareName = place.slice(place.lastIndexOf('/') + 1);
          const other = (await list(client).catch(() => undefined))?.files.find((one) => one.path !== place && one.path.endsWith(`/${bareName}`));
          if (other) blob = await look(other.path).catch(() => undefined);
        }
        if (!blob) return undefined;
        const url = URL.createObjectURL(blob);
        made.push(url);
        return url;
      })());
      return known;
    },
    underDiagram: drawingButton(client, path, open),
    addPicture: async (file) => {
      try {
        for (let turn = 0; turn < 20; turn++) {
          const beside = `pictures/${pictureName(file, new Date(), turn)}`, place = linkedPath(path, beside)!.path;
          if (!docPicture(place)) { tell(NOT_KEPT.kind!); return undefined; }
          const answer = await writeBlob(client, place, file);
          if (answer.ok) return beside;
          if (answer.reason !== 'exists') { tell(NOT_KEPT[answer.reason] ?? 'The picture could not be put in. Try again.'); return undefined; }
        }
      } catch { /* told below */ }
      tell('The picture could not be put in. Try again.');
      return undefined;
    },
    onLink: (href) => { const place = linkedPath(path, href); if (place && (place.path === path || docKind(place.path))) open(place.path, place.ref); else missing(href); },
    onWikilink: (target) => {
      const [name = '', ref] = target.split('#'), said = name.trim().replace(/\.md$/iu, '').toLowerCase();
      if (!said) { open(path, ref); return; }
      void names().then((all) => {
        const folder = path.slice(0, path.lastIndexOf('/') + 1).toLowerCase(), found = all.filter((one) => one.toLowerCase() === `${said}.md` || one.toLowerCase().endsWith(`/${said}.md`));
        const hit = found.find((one) => one.toLowerCase() === `${folder}${said}.md`) ?? found[0];
        if (hit) open(hit, ref); else missing(target);
      }).catch(() => missing(target));
    },
    findNotes: async (query) => { const word = query.trim().toLowerCase(); return (await names()).filter((one) => one.toLowerCase().includes(word)).slice(0, 8).map((one) => ({ name: bare(one), relPath: one })); },
  };
}

export default function MarkdownDoc({ client, path, onDirty, onOpen, at }: DocViewProps & { readonly at?: string }) {
  const t = useWords();
  const editable = docEditable(path) && !client.lookOnly, ask = useAskAi(); // one who only looks asks nobody
  const [told, setTold] = useState<string | null>(null);
  const port = useMemo(() => docFile(client, path, () => {
    setTold('This document was moved to review because it changed.');
    window.dispatchEvent(new Event('design-docs-state-changed'));
  }), [client, path]);
  const { opened, save, problem, dirty, store, touched, now, keep, again, takeOther } = useMarkdownFile(port, { onDirty });
  const queue = useMemo(() => phoneQueuePersistence(path), [path]);
  const submitPhoneEdit = usePhoneEditsQueue(editable && !!client.alone, port, store, keep, queue, opened.state === 'ready');
  const submit = client.alone ? submitPhoneEdit : store;
  const [plain, setPlain] = useState(false);
  const [printed, setPrinted] = useState<string | null>(null);
  const [side, setSide] = useState(false);
  const [headings, setHeadings] = useState<readonly Heading[]>([]);
  const [missing, setMissing] = useState<string | null>(null);
  const saveCopy = useCallback(async () => {
    const text = now.current?.();
    if (text === undefined) return;
    const copy = path.replace(/\.md$/iu, ' (내 것).md');
    try {
      const result = await create(client, copy, text);
      setTold(result.ok ? 'Your copy was saved.' : 'The copy could not be saved. Your text is still here.');
    } catch { setTold('The copy could not be saved. Your text is still here.'); }
  }, [client, path, now]);
  const editor = useRef<MarkdownEditorHandle | null>(null);
  const go = useRef(onOpen); go.current = onOpen;
  const place = useRef(at); place.current = at;
  const ports = useMemo(() => docPorts(client, path, (to, ref) => {
    setMissing(null);
    if (to !== path) go.current(to, ref); else if (ref && !editor.current?.goTo(ref)) setMissing(`#${ref}`);
  }, setMissing, setTold), [client, path]);
  useEffect(() => () => ports.close(), [ports]);
  const hold = useCallback((handle: MarkdownEditorHandle | null) => {
    if (!handle) keep(); // the last words typed before the tab went
    editor.current = handle; now.current = handle ? handle.file : null;
    if (handle && place.current) handle.goTo(place.current);
  }, [now, keep]);
  useEffect(() => { if (at) editor.current?.goTo(at); }, [at]);
  useEffect(() => {
    const choice = (event: Event) => {
      const detail = (event as CustomEvent<{ path: string; choice: string }>).detail;
      if (detail?.path !== path || !editable) return;
      if (detail.choice === 'keep') void saveCopy();
      else if (detail.choice === 'restore') void store(true);
      else if (detail.choice === 'other') takeOther();
    };
    window.addEventListener('design-doc-version-choice', choice);
    return () => window.removeEventListener('design-doc-version-choice', choice);
  }, [client, path, editable, saveCopy, store, takeOther]);
  if (opened.state === 'loading') return <p className="p-4 text-sm text-muted-foreground">{t('Opening the file…')}</p>;
  if (opened.state === 'refused') return <p className="p-4 text-sm text-muted-foreground">{t(SAID[opened.reason] ?? 'The file could not be read. Try again.')}</p>;
  if (opened.state === 'failed') return (
    <div className="space-y-2 p-4">
      <p className="text-sm">{t('The file could not be read. Try again.')}</p>
      <button type="button" onClick={again}>{t('Read again')}</button>
      <details className="text-xs text-muted-foreground"><summary>{t('Details')}</summary>{opened.raw}</details>
    </div>
  );
  const quiet = 'h-8 shrink-0 rounded-md border-0 bg-transparent px-2 text-[13px] font-normal text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground max-sm:h-11 max-sm:px-1';
  return (
    <div data-el="design.docs.markdown" className="flex h-full min-h-0 flex-col" onKeyDown={(event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (editable && dirty) void submit(); }
    }}>
      <DocBar>
        <DocBarMore>
          <button type="button" className={quiet} onClick={() => editor.current?.find()}>{t('Find')}</button>
          <button type="button" className={quiet} aria-pressed={plain} data-el="design.docs.plain" onClick={() => setPlain((was) => !was)}>{t('Plain text')}</button>
          <button type="button" className={`${quiet} xl:hidden`} aria-pressed={side} data-el="design.docs.headings" onClick={() => setSide((was) => !was)}>{t('Headings')}</button>
          <button type="button" className={`${quiet} max-sm:hidden`} data-el="design.docs.print" onClick={() => setPrinted(now.current?.() ?? opened.text)}>{t('Print')}</button>
          <WorkbookExport key={path} client={client} path={path} dirty={dirty} />
        </DocBarMore>
        {!editable && <DocReadOnly />}
        {editable && dirty && <>
          <span className="whitespace-nowrap text-xs text-muted-foreground max-sm:sr-only" aria-live="polite">{t(save === 'saving' ? 'Saving…' : 'Not saved')}</span>
          <button type="button" data-el="design.docs.save" disabled={save === 'saving'} onClick={() => void submit()} className={DOC_BAR_MAIN}>{t('Save')}</button>
        </>}
      </DocBar>
      {save === 'conflict' && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted px-3 py-2 text-sm">
        <p className="min-w-0 flex-1 basis-60">{t('This file was changed somewhere else. Save your text as a copy.')}</p>
        <button type="button" data-el="design.docs.keep-mine" onClick={() => void saveCopy()}>{t('Save my copy')}</button>
        <button type="button" data-el="design.docs.reload" onClick={takeOther}>{t('Take the other one')}</button>
      </div>}
      {problem && <p role="alert" className="shrink-0 border-b border-border bg-muted px-3 py-2 text-sm">{t(SAID[problem] ?? 'It could not be saved. Your text is still here. Try again.')}</p>}
      {told && <p role="alert" className="flex shrink-0 items-center gap-2 border-b border-border bg-muted px-3 py-2 text-sm"><span className="min-w-0 flex-1">{t(told)}</span><button type="button" onClick={() => setTold(null)}>{t('Close')}</button></p>}
      {missing && <p role="status" className="shrink-0 border-b border-border bg-muted px-3 py-2 text-sm">{t('There is no «{name}» in this project.', { name: missing })}</p>}
      {printed !== null && <PrintSheet text={printed} imageSrc={ports.imageSrc} onDone={() => setPrinted(null)} />}
      <div className="relative flex min-h-0 flex-1">
        <div className="min-w-0 flex-1">
          <MarkdownEditor key={opened.round} ref={hold} raw={opened.text} label={path} plain={plain} readOnly={!editable} ports={ports} ask={client.lookOnly || client.alone ? undefined : ask} onChange={touched} onHeadings={setHeadings} phoneSave={editable && client.alone ? () => { void submitPhoneEdit(); } : undefined} />
        </div>
        <aside className={`${side ? 'absolute inset-y-0 right-0 z-10 block w-72 max-w-full border-l bg-card' : 'hidden'} overflow-auto border-border p-2 xl:static xl:block xl:w-60 xl:border-l xl:bg-transparent`}>
          <HeadingList headings={headings} none={t('This document has no headings.')} onPick={(line) => { editor.current?.goToLine(line); setSide(false); }} />
        </aside>
      </div>
    </div>
  );
}
