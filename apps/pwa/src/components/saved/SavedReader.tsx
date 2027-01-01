'use client';

// SAVED-THINGS — one thing opened: its words, the person's memo with [[links]], what links here, and one quiet proposal.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Archive, ArchiveRestore, ArrowLeft, ArrowRight, ExternalLink, FileText, Link2, MessageCircle, Pencil, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MarkdownText } from '@/components/markdown/MarkdownText';
import { problemWords, SAVED_CHANGED, savedCall, savedPost, type SavedConfig, type SavedList, type SavedPiece } from '@/lib/saved-client';
import { useKorean, useWords } from '@/lib/screen-words';
import { beingWritten, wordsProblem, writeDown } from '@/lib/voice-memo';
import { cn } from '@/lib/utils';
import { IdeaWays, IdeaWent } from './IdeaWays';
import { HandOutButton } from './HandOutButton';
import { dayWords, fromWords, KIND_WORDS, SavedPicture, SavedSound, titleOf } from './saved-looks';

/** `[[name]]` becomes a link the page itself answers. Code stays as it was written. */
export function linkedMarkdown(text: string): string {
  return text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g).map((part, i) => (i % 2 ? part : part.replace(/(?<!!)\[\[([^[\]\n]{1,200})\]\]/g, (_whole, inside: string) => {
    const [name, shown] = inside.split('|'), said = (shown ?? name!).replace(/([\\*_`])/g, '\\$1');
    return `[${said}](saved:${encodeURIComponent(name!.split('#')[0]!.trim()).replace(/[()]/g, (one) => (one === '(' ? '%28' : '%29'))})`;
  }))).join('');
}
/** One line break is one line break. */
export const ownLines = (text: string): string => text.split(/(```[\s\S]*?(?:```|$))/g).map((part, i) => (i % 2 ? part : part.replace(/([^\n])\n(?=[^\n])/g, '$1  \n'))).join('');
const sameName = (value: string): string => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

function Body({ text, links, onOpen, onWrite }: { text: string; links: SavedPiece['links']; onOpen: (id: string) => void; onWrite: (name: string) => void }) {
  const words = useWords();
  return <div className="prose prose-sm max-w-none space-y-3 break-words text-sm leading-6 text-foreground max-sm:text-base max-sm:leading-7 [&_h1]:pt-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:pt-2 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:pt-1 [&_h3]:font-semibold [&_h4]:font-semibold [&_li]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5 [&_a]:text-link [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:font-normal [&_blockquote]:not-italic [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_pre]:text-foreground">
    <MarkdownText text={linkedMarkdown(text)} own={(url) => url.startsWith('saved:')} components={{
      // A picture inside kept words is not fetched: showing it would tell its site each time the thing is read.
      img: ({ alt }) => <span className="text-muted-foreground">{alt}</span>,
      a: ({ href, children }) => {
        if (!href?.startsWith('saved:')) return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
        const name = decodeURIComponent(href.slice(6)), id = links.find((one) => sameName(one.name) === sameName(name))?.id;
        return <button type="button" data-saved-link={name} title={id ? undefined : words('Not written yet. Press to write it.')} onClick={() => (id ? onOpen(id) : onWrite(name))}
          className={id ? 'rounded bg-accent px-1 font-medium text-link' : 'rounded border border-dashed border-border px-1 text-muted-foreground'}>{children}</button>;
      } }} />
  </div>;
}

/** The names that can stand after `[[`, while it is being typed. */
function MemoArea({ config, value, onChange, label }: { config: SavedConfig; value: string; onChange: (value: string) => void; label: string }) {
  const words = useWords(), area = useRef<HTMLTextAreaElement>(null);
  const [names, setNames] = useState<{ title: string; id: string }[]>([]), asked = useRef(0);
  const typed = (): string | null => /\[\[([^[\]|\n]{0,60})$/.exec((area.current?.value ?? '').slice(0, area.current?.selectionStart ?? 0))?.[1] ?? null;
  const look = (): void => {
    const said = typed(), turn = ++asked.current; if (said === null) { setNames([]); return; }
    void savedCall<SavedList>(config, `?limit=30&q=${encodeURIComponent(said)}`).then((list) => { if (turn === asked.current) setNames(list.things.filter((one) => one.title && sameName(one.title).includes(sameName(said))).slice(0, 5)); }).catch(() => undefined);
  };
  const take = (title: string): void => {
    const at = area.current?.selectionStart ?? value.length, said = typed() ?? '';
    onChange(`${value.slice(0, at - said.length)}${title}]]${value.slice(at)}`); setNames([]); area.current?.focus();
  };
  return <div className="space-y-2">
    <textarea ref={area} data-el="saved.memo" aria-label={label} value={value} autoFocus rows={Math.min(24, Math.max(5, value.split('\n').length + 1))} onChange={(event) => { onChange(event.target.value); look(); }}
      className="w-full resize-y rounded-lg border border-border bg-transparent p-3 text-base outline-none focus-visible:border-ring md:text-sm" />
    {names.length > 0 ? <div className="flex flex-wrap gap-1">{names.map((one) => <Button key={one.id} size="sm" variant="secondary" className="max-w-full truncate max-sm:h-11" onClick={() => take(one.title)}>{one.title}</Button>)}</div>
      : <p className="text-xs text-muted-foreground">{words('Write [[name]] to link another one.')}</p>}
  </div>;
}

export function SavedReader({ config, id, onClose, onOpen, onAsk, onAway }: { config: SavedConfig; id: string; onClose: () => void; onOpen: (id: string) => void; onAsk: (thing: SavedPiece) => void; onAway: (thing: SavedPiece) => void }) {
  const words = useWords(), korean = useKorean();
  const [thing, setThing] = useState<SavedPiece | null>(null), [gone, setGone] = useState(false);
  const [draft, setDraft] = useState<string | null>(null), [tag, setTag] = useState<string | null>(null), [busy, setBusy] = useState(false), [writing, setWriting] = useState(false);
  const read = useCallback(async (open = false): Promise<void> => {
    try { setThing((await savedCall<{ thing: SavedPiece }>(config, `/thing?id=${encodeURIComponent(id)}${open ? '&open=1' : ''}`)).thing); setGone(false); } catch { setGone(true); }
  }, [config, id]);
  useEffect(() => { setDraft(null); setTag(null); void read(true); }, [read]);
  useEffect(() => {
    if (thing?.reading !== 'waiting') return;
    const wait = setInterval(() => void read(), 1500); return () => clearInterval(wait);
  }, [thing?.reading, read]);
  // Words that come from the capture window's own memo show up here by themselves.
  useEffect(() => { const look = (): void => { if (beingWritten(id) || thing?.kind === 'sound') void read(); }; window.addEventListener(SAVED_CHANGED, look); return () => window.removeEventListener(SAVED_CHANGED, look); }, [id, thing?.kind, read]);
  const act = async (path: string, body: Record<string, unknown>): Promise<boolean> => {
    if (busy) return false; setBusy(true);
    try { await savedPost(config, path, { id, ...body }); await read(); window.dispatchEvent(new Event(SAVED_CHANGED)); return true; } catch (error) { toast.error(words(problemWords(error))); return false; } finally { setBusy(false); }
  };
  const toWords = async (): Promise<void> => { setWriting(true); try { await writeDown(config, id, korean ? 'ko' : 'en'); toast.dismiss('saved-words'); await read(); } catch (error) { toast.error(words(wordsProblem(error)), { id: 'saved-words' }); } finally { setWriting(false); } };
  const write = async (name: string): Promise<void> => { try { onOpen((await savedPost<{ thing: { id: string } }>(config, '', { text: `# ${name}`, title: name, door: 'link' })).thing.id); } catch (error) { toast.error(words(problemWords(error))); } };
  if (gone) return <div className="flex items-center justify-between p-4 text-sm text-muted-foreground"><span>{words('Nothing matches')}</span><Button variant="ghost" onClick={onClose}>{words('Close')}</Button></div>;
  if (!thing) return <p className="p-4 text-sm text-muted-foreground">{words('Loading…')}</p>;
  const sound = thing.kind === 'sound', idea = thing.kind === 'idea', note = thing.kind === 'note' || idea || sound, mine = note ? thing.body : thing.note;
  const line = (said: string, act?: ReactNode): ReactNode => <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">{words(said)}{act}</p>;
  const again = <Button size="sm" variant="ghost" className="max-sm:h-11" disabled={busy} onClick={() => void act('/read', {})}>{words('Read it again')}</Button>;
  // The title stands above already; a memo's lines stay lines, as the person wrote them.
  const under = thing.body.replace(/^\s*(?:#{1,6}\s+)?([^\n]*)\n?/, (whole, first: string) => (sameName(first.replace(/[*_`]/g, '')) === sameName(thing.title) ? '' : whole)), heading = note ? ownLines(under) : under;
  return <article data-el="saved.reader" className="space-y-4 p-4 sm:p-6">
    <header className="space-y-2">
      <div className="flex min-h-8 items-center gap-1 text-xs text-muted-foreground">
        <Button variant="ghost" size="icon" className="size-11 lg:hidden" aria-label={words('Back to Saved')} onClick={onClose}><ArrowLeft strokeWidth={1.75} /></Button>
        <span className="min-w-0 flex-1 truncate">{[words(KIND_WORDS[thing.kind] ?? ''), dayWords(thing.savedAt, words, korean), new Date(thing.savedAt).toLocaleTimeString(korean ? 'ko-KR' : 'en-US', { hour: 'numeric', minute: '2-digit' })].join(' · ')}</span>
        <Button variant="ghost" size="icon" className="max-sm:size-11" title={words(thing.state === 'away' ? 'Take back' : 'Put away')} aria-label={words(thing.state === 'away' ? 'Take back' : 'Put away')} onClick={() => onAway(thing)}>{thing.state === 'away' ? <ArchiveRestore strokeWidth={1.75} /> : <Archive strokeWidth={1.75} />}</Button>
        <Button variant="ghost" size="icon" className="max-lg:hidden" title={words('Close')} aria-label={words('Close')} onClick={onClose}><X strokeWidth={1.75} /></Button>
      </div>
      <h2 className="break-words text-lg font-semibold">{titleOf(thing, words)}</h2>
      {fromWords(thing, words) && <p className="text-sm text-muted-foreground">{fromWords(thing, words)}</p>}
      {thing.summary && <p className="text-sm">{thing.summary}</p>}
      <div className="flex flex-wrap items-center gap-1">
        {thing.tags.map((one) => <span key={one} className="inline-flex h-6 items-center gap-1 rounded-full bg-muted pl-2 pr-1 text-xs text-muted-foreground max-sm:h-8">{one}<button type="button" aria-label={words('Take the tag {tag} off', { tag: one })} className="rounded-full p-0.5 hover:text-foreground max-sm:p-2" onClick={() => void act('/change', { tags: thing.tags.filter((other) => other !== one) })}><X className="size-3" strokeWidth={1.75} /></button></span>)}
        {tag === null ? <Button variant="link" size="xs" className={cn('text-link max-sm:h-11', !thing.tags.length && 'px-0')} onClick={() => setTag('')}>{words('Add a tag')}</Button>
          : <Input data-el="saved.tag" autoFocus value={tag} onChange={(event) => setTag(event.target.value)} onBlur={() => setTag(null)} className="h-6 w-32 text-xs max-sm:h-11" aria-label={words('Add a tag')}
            onKeyDown={(event) => { if (event.key === 'Escape') setTag(null); if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); if (tag.trim()) void act('/change', { tags: [...thing.tags, tag] }); setTag(''); } }} />}
      </div>
    </header>
    {thing.picture && <SavedPicture key={thing.id} config={config} thing={thing} whole className={thing.kind === 'picture' || thing.kind === 'sketch' ? 'max-h-[60vh] min-h-24 [&_img]:max-h-[60vh]' : 'h-48 sm:h-64'} />}
    {sound && <SavedSound key={thing.id} config={config} id={thing.id} />}
    {sound && !thing.body.trim() && draft === null && (writing || beingWritten(thing.id) ? line('Writing it down…') : <div className="flex flex-wrap items-center gap-2"><Button data-el="saved.to-words" variant="outline" className="max-sm:h-11" onClick={() => void toWords()}><FileText strokeWidth={1.75} />{words('Write it down')}</Button><span className="min-w-0 flex-1 basis-48 text-xs text-muted-foreground max-sm:text-sm">{words('The sound is sent once to your speech service.')}</span></div>)}
    {sound && thing.note && <Body text={ownLines(thing.note)} links={thing.links} onOpen={onOpen} onWrite={(name) => void write(name)} />}
    {thing.reading === 'waiting' && line('Reading it…')}
    {thing.missing === 'page' && line('Only the address was kept. The page could not be read.', again)}
    {thing.missing === 'text' && line('The text could not be read.', again)}
    {thing.missing === 'pictures' && line('The pictures of this post are on X.')}
    {draft !== null ? <div className="space-y-3"><MemoArea config={config} value={draft} onChange={setDraft} label={words('My memo')} />
      <div className="flex gap-2 max-sm:[&_button]:h-11"><Button data-el="saved.write" disabled={busy || (note && !sound && !draft.trim())} onClick={() => void act('/change', { [note ? 'body' : 'note']: draft, version: thing.version }).then((done) => { if (done) setDraft(null); })}>{words('Save')}</Button><Button variant="ghost" onClick={() => setDraft(null)}>{words('Cancel')}</Button></div></div>
      : !note && thing.note ? <section className="space-y-1"><h3 className="text-xs font-semibold text-muted-foreground">{words('My memo')}</h3><Body text={ownLines(thing.note)} links={thing.links} onOpen={onOpen} onWrite={(name) => void write(name)} /></section> : null}
    {heading.trim() && !(note && draft !== null) && <Body text={heading} links={note ? thing.links : []} onOpen={onOpen} onWrite={(name) => void write(name)} />}
    {thing.from.length > 0 && <section className="space-y-2 border-t border-border pt-4" data-el="saved.from"><h3 className="text-xs font-semibold text-muted-foreground">{words('Came from')}</h3>
      {thing.from.map((one) => <button key={one.id} type="button" onClick={() => onOpen(one.id)} className="block min-h-10 w-full rounded-lg bg-muted px-3 py-2 text-left text-sm max-sm:min-h-12"><span className="block truncate font-medium">{one.title || words('Untitled picture')}</span>{one.words && <span className="block break-words text-xs text-muted-foreground max-sm:text-sm">“{one.words}”{one.who && ` ${one.who}`}</span>}</button>)}</section>}
    {draft === null && (idea && thing.state === 'here' || thing.went.length > 0) && <div className="border-t border-border pt-4">{idea && thing.state === 'here' ? <IdeaWays keep={async () => thing.id} went={thing.went} onWent={() => void read()} /> : <IdeaWent went={thing.went} />}</div>}
    {thing.back.length > 0 && <section className="space-y-2 border-t border-border pt-4" data-el="saved.back"><h3 className="text-xs font-semibold text-muted-foreground">{words('Linked from')}</h3>
      {thing.back.map((one) => <button key={one.id} type="button" onClick={() => onOpen(one.id)} className="flex min-h-10 w-full items-center gap-3 rounded-lg bg-muted px-3 py-2 text-left text-sm max-sm:min-h-12"><Link2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden /><span className="min-w-0 flex-1 truncate font-medium">{one.title || words('Untitled picture')}</span><span className="text-xs text-muted-foreground">{words(KIND_WORDS[one.kind] ?? '')}</span></button>)}</section>}
    {thing.perhaps && draft === null && <div data-el="saved.perhaps" className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm max-sm:[&_button]:h-11"><ArrowRight className="size-4 text-link" strokeWidth={1.75} aria-hidden /><span className="min-w-0 flex-1 basis-40">{words('Link it with «{title}»?', { title: thing.perhaps.title })}</span>
      <Button size="sm" variant="ghost" className="text-link" disabled={busy} onClick={() => void act('/join', { other: thing.perhaps!.id, yes: true })}>{words('Link them')}</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('/join', { other: thing.perhaps!.id, yes: false })}>{words('No')}</Button></div>}
    {draft === null && <footer className="flex flex-wrap gap-2 pt-2 max-sm:[&>*]:h-11 max-sm:[&>*:first-child]:w-full">{!idea && <Button data-el="saved.ask" onClick={() => onAsk(thing)}><MessageCircle strokeWidth={1.75} />{words('Ask with this')}</Button>}
      <HandOutButton text={thing.body} />
      <Button variant="outline" onClick={() => setDraft(mine)}><Pencil strokeWidth={1.75} />{words(sound && !thing.body.trim() ? 'Write it myself' : note ? 'Edit it' : thing.note ? 'Edit it' : 'Write a memo on it')}</Button>
      {thing.address && <a className={buttonVariants({ variant: 'outline' })} href={thing.address} target="_blank" rel="noopener noreferrer"><ExternalLink strokeWidth={1.75} />{words('Open the original')}</a>}</footer>}
  </article>;
}
