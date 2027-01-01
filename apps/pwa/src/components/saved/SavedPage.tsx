'use client';

// SAVED-THINGS — 갈무리: ideas come in here and work goes out (내부 문서 `SAVED-THINGS`).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Archive, ArchiveRestore, ArrowLeft, Check, Download, LayoutGrid, Lightbulb, List, MessageCircle, MoreHorizontal, Search, Tag as TagIcon, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { PageFrame } from '@/components/shell/PageFrame';
import { ProblemLine } from '@/components/shell/ProblemLine';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ASK_AT_ONCE, askWith, bringFolder, problemWords, SAVED_CHANGED, savedKey, savedList, SavedNotHere, savedPost, savedUrl, type SavedList, type SavedThing } from '@/lib/saved-client';
import { forkSession } from '@/lib/daemon-session';
import { NEW_CHAT_QUERY } from '@/lib/desktop-space';
import { useKorean, useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';
import { KeepBox } from './KeepBox';
import { IDEAS_FROM_LEAST, IDEAS_FROM_MOST } from '@/lib/saved-ideas';
import { SavedIdeas } from './SavedIdeas';
import { SavedReader } from './SavedReader';
import { bare, dayWords, fromWords, KIND_WORDS, KINDS, ownWords, SavedPicture, sizeWords, Tag, titleOf } from './saved-looks';

const VIEW = 'elanous.saved.view', PAGE = 60;
type Look = { view: 'cards' | 'list'; sort: 'new' | 'title' };
const look = (): Look => { try { return { view: 'cards', sort: 'new', ...JSON.parse(window.localStorage.getItem(VIEW) ?? '{}') as Partial<Look> }; } catch { return { view: 'cards', sort: 'new' }; } };
const fromLine = (name: string): string => (typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get(name) ?? '');

export function SavedPage() {
  const { config, setSessionId } = useDaemon(), words = useWords(), korean = useKorean(), router = useRouter();
  const [list, setList] = useState<SavedList | null>(null), [problem, setProblem] = useState<string | null>(null), [notHere, setNotHere] = useState(false);
  const [{ view, sort }, setLook] = useState<Look>({ view: 'cards', sort: 'new' });
  const [q, setQ] = useState(''), [kind, setKind] = useState(''), [tag, setTag] = useState(''), [away, setAway] = useState(false), [many, setMany] = useState(PAGE);
  const [chosen, setChosen] = useState<ReadonlyMap<string, SavedThing> | null>(null), [open, setOpen] = useState(''), [more, setMore] = useState(false), [tagging, setTagging] = useState<string | null>(null), [sure, setSure] = useState(false), [ideas, setIdeas] = useState<readonly SavedThing[] | null>(null);
  const turn = useRef(0), files = useRef<HTMLInputElement>(null), folder = useRef<HTMLInputElement>(null);
  const load = useCallback(async (): Promise<void> => {
    if (!config.baseUrl) return;
    const mine = ++turn.current;
    try {
      const got = await savedList(config, { q, kind, tag, sort, ...(away ? { away: '1' } : {}) }, many);
      if (mine === turn.current) { setList(got); setProblem(null); setNotHere(false); }
    } catch (error) { if (mine === turn.current) { setNotHere(error instanceof SavedNotHere); setProblem(error instanceof Error ? error.message : String(error)); } }
  }, [config, q, kind, tag, sort, many, away]);
  useEffect(() => {
    setLook(look()); setQ(fromLine('q'));
    const line = (): void => { setOpen(fromLine('id')); setIdeas((was) => (new URLSearchParams(window.location.search).has('ideas') ? was ?? [] : null)); }; line();
    window.addEventListener('popstate', line); return () => window.removeEventListener('popstate', line);
  }, []);
  useEffect(() => { const wait = setTimeout(() => void load(), 120); window.addEventListener(SAVED_CHANGED, load); return () => { clearTimeout(wait); window.removeEventListener(SAVED_CHANGED, load); }; }, [load]);
  const reading = list?.things.some((one) => one.reading === 'waiting') ?? false;
  useEffect(() => { if (!reading) return; const wait = setInterval(() => void load(), 1500); return () => clearInterval(wait); }, [reading, load]);
  const show = (id: string): void => {
    if (id === open) return;
    const url = new URL(window.location.href); if (id) url.searchParams.set('id', id); else url.searchParams.delete('id');
    window.history.pushState(window.history.state, '', url); setOpen(id);
  };
  /** The ideas stand on their own address, so Back leads out of them. */
  const showIdeas = (from: readonly SavedThing[] | null, id = ''): void => {
    const url = new URL(window.location.href); url.searchParams.delete('id'); url.searchParams.delete('ideas'); if (from) url.searchParams.set('ideas', '1'); else if (id) url.searchParams.set('id', id);
    window.history.pushState(window.history.state, '', url); setIdeas(from); setOpen(id); setChosen(null); setMore(false);
  };
  const seek = (from: readonly SavedThing[]): void => {
    if (from.length < IDEAS_FROM_LEAST) { toast.error(words('Choose two or more. An idea joins them.')); return; }
    if (from.length > IDEAS_FROM_MOST) { toast.error(words('Up to {count} can be looked through at once. Choose fewer.', { count: IDEAS_FROM_MOST })); return; }
    showIdeas(from);
  };
  const keepLook = (next: Partial<Look>): void => { const now = { view, sort, ...next }; setLook(now); try { window.localStorage.setItem(VIEW, JSON.stringify(now)); } catch { /* this visit only */ } };
  const act = async (ids: readonly string[], what: 'away' | 'back' | 'tag' | 'remove', word = ''): Promise<void> => {
    try {
      await savedPost(config, '/many', { ids, act: what, tag: word }); await load();
      if (what === 'away') toast(words('Put away. You can take it back.'), { duration: 15_000, action: { label: words('Take back'), onClick: () => void act(ids, 'back') } });
      if (what !== 'tag') { setChosen(null); if (ids.includes(open)) show(''); }
      setSure(false); setTagging(null);
    } catch { toast.error(words('It could not be done. Try again.')); }
  };
  const ask = async (things: readonly SavedThing[]): Promise<void> => {
    if (things.length > ASK_AT_ONCE) { toast.error(words('Up to {count} can go to one chat. Choose fewer.', { count: ASK_AT_ONCE })); return; }
    try { await askWith(config, things); setSessionId(forkSession()); router.push(`/chat?${NEW_CHAT_QUERY}`); } catch { toast.error(words('The chat could not take it. Try again.')); }
  };
  const take = async (form: 'md' | 'json', ids?: readonly string[]): Promise<void> => {
    try {
      const answer = await fetch(savedUrl(config, `/export?${new URLSearchParams({ form, ...(ids ? { ids: ids.join(',') } : {}) })}`), { headers: savedKey(config) });
      if (!answer.ok) throw new Error(String(answer.status));
      const link = document.createElement('a'); link.href = URL.createObjectURL(await answer.blob()); link.download = /filename="([^"]+)"/.exec(answer.headers.get('content-disposition') ?? '')?.[1] ?? `elanous-saved-${new Date().toISOString().slice(0, 10)}.${form === 'json' ? 'json' : 'zip'}`;
      link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 60_000); setMore(false);
    } catch { toast.error(words('It could not be done. Try again.')); }
  };
  const bring = async (given: FileList | null): Promise<void> => {
    try {
      const { came, same } = await bringFolder(config, [...(given ?? [])]);
      toast.success(same ? words('{count} came in, {same} were here already or empty', { count: came, same }) : words('{count} came in', { count: came })); setMore(false); await load();
    } catch (error) { toast.error(words(problemWords(error))); }
  };
  const pick = (one: SavedThing): void => {
    if (!chosen) { show(one.id); return; }
    const next = new Map(chosen); if (!next.delete(one.id)) next.set(one.id, one); setChosen(next);
  };
  const mark = (one: SavedThing) => chosen && <span aria-hidden className={cn('flex size-5 shrink-0 items-center justify-center rounded-full border', chosen.has(one.id) ? 'border-link bg-link text-background' : 'border-border bg-background')}>{chosen.has(one.id) && <Check className="size-3" strokeWidth={2.5} />}</span>;
  const things = list?.things ?? [], ids = [...(chosen?.keys() ?? [])], rows = view === 'list' || !!open;
  const empty = list && things.length === 0;
  // With everything put away the page is not new: the way back to those things stays.
  const looks = !!(q || kind || tag), never = empty && !looks && !away && !list.away;
  const chips = ['', ...KINDS.filter((one) => list?.kinds[one] || kind === one)];

  if (notHere) return <PageFrame title={words('Saved things')}><p className="text-sm text-muted-foreground" data-el="saved.not-here">{words('Saved is not on this server yet. It keeps things on your own computer.')}</p></PageFrame>;
  if (ideas) return <SavedIdeas config={config} chosen={ideas} onClose={() => showIdeas(null)} onOpen={(id) => showIdeas(null, id)} />;
  return <div data-el="saved.page" className={cn(open && 'max-lg:[&>div>header:first-child]:hidden')}>
    <PageFrame width="wide" title={words('Saved things')} lead={<span className="break-keep">{words('What you like and what comes to mind, kept at once.')}</span>}
      actions={<Button variant="ghost" size="icon" className="max-sm:size-11" aria-label={words('More for Saved')} title={words('More for Saved')} onClick={() => setMore(true)}><MoreHorizontal strokeWidth={1.75} /></Button>}>
      <div className={cn('space-y-4', open && 'max-lg:hidden')}>
        <KeepBox config={config} door="page" />
        {problem && !notHere && <ProblemLine said="Saved could not be opened. Open this screen again in a moment." raw={problem} />}
        {away && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Button variant="ghost" size="icon" className="max-sm:size-11" aria-label={words('Back to Saved')} onClick={() => { setAway(false); setChosen(null); }}><ArrowLeft strokeWidth={1.75} /></Button>{words('Put away: they go for good after 30 days')}</div>}
        {!never && <div className="flex flex-wrap items-center gap-2" data-el="saved.bar">
          <div className="flex max-w-full gap-1 overflow-x-auto max-sm:w-full" role="group">
            {chips.length > 2 && chips.map((one) => <button key={one || 'all'} type="button" aria-pressed={kind === one} onClick={() => setKind(one)} className={cn('h-7 shrink-0 rounded-full border px-3 text-[13px] max-sm:h-11', kind === one ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-muted')}>{words(one ? KIND_WORDS[one]! : 'All kinds')}</button>)}
            {tag && <button type="button" onClick={() => setTag('')} className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-accent px-3 text-[13px] text-link max-sm:h-11">#{tag}<X className="size-3" strokeWidth={1.75} /></button>}
          </div>
          <div className="ml-auto flex items-center gap-2 max-sm:ml-0 max-sm:w-full max-sm:[&_button]:h-11">
            <label className="relative max-sm:flex-1"><Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} aria-hidden /><Input data-el="saved.search" type="search" value={q} onChange={(event) => { setQ(event.target.value); setMany(PAGE); }} placeholder={words('Search titles and text')} aria-label={words('Search titles and text')} className="w-56 pl-8 max-sm:h-11 max-sm:w-full" /></label>
            <select aria-label={words('Newest first')} value={sort} onChange={(event) => keepLook({ sort: event.target.value as Look['sort'] })} className="h-8 rounded-lg border border-border bg-background px-2 text-sm max-sm:hidden"><option value="new">{words('Newest first')}</option><option value="title">{words('By title')}</option></select>
            <div className="flex overflow-hidden rounded-lg border border-border max-sm:hidden" role="group">{([['cards', LayoutGrid, 'As cards'], ['list', List, 'As a list']] as const).map(([id, Icon, said]) => <button key={id} type="button" aria-pressed={view === id} aria-label={words(said)} title={words(said)} onClick={() => keepLook({ view: id })} className={cn('flex h-[30px] w-8 items-center justify-center', view === id ? 'bg-accent text-link' : 'text-muted-foreground hover:bg-muted')}><Icon className="size-4" strokeWidth={1.75} /></button>)}</div>
            <Button variant="outline" data-el="saved.choose" aria-pressed={!!chosen} onClick={() => { setChosen(chosen ? null : new Map()); setSure(false); }}>{words(chosen ? 'Cancel' : 'Choose several')}</Button>
          </div>
        </div>}
      </div>
      {never && <div className="space-y-1 py-10 text-center" data-el="saved.empty"><p className="text-sm font-semibold">{words('Nothing kept yet')}</p><p className="text-sm text-muted-foreground">{words('Paste something into the box above, or press {key} on any screen.', { key: words('⌘⇧K') })}</p><p className="text-sm text-muted-foreground">{words('An answer in a chat and a page in the browser can be kept too.')}</p></div>}
      {empty && !never && <p className="py-10 text-center text-sm text-muted-foreground">{words(looks ? 'Nothing matches' : away ? 'Nothing is put away' : 'Everything is put away')}</p>}
      <div className={cn(open && 'lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start lg:gap-4')}>
        {things.length > 0 && (rows ? <ul data-el="saved.rows" className={cn('divide-y divide-border rounded-lg border border-border bg-card', open && 'max-lg:hidden')}>
          {things.map((one) => <li key={one.id}><button type="button" data-id={one.id} aria-pressed={chosen ? chosen.has(one.id) : undefined} aria-current={open === one.id || undefined} onClick={() => pick(one)} className={cn('flex min-h-16 w-full items-center gap-3 px-3 py-2 text-left', open === one.id ? 'bg-accent' : 'hover:bg-muted/50')}>
            {mark(one)}<SavedPicture config={config} thing={one} className="h-12 w-16 shrink-0" />
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium max-sm:text-base">{titleOf(one, words)}</span><span className="block truncate text-xs text-muted-foreground max-sm:text-sm">{one.reading === 'waiting' ? words('Reading it…') : [words(KIND_WORDS[one.kind]!), fromWords(one, words) || one.start].filter(Boolean).join(' · ')}</span></span>
            <span className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground">{dayWords(one.topAt, words, korean)}{one.tags[0] && <Tag>{one.tags[0]}</Tag>}</span></button></li>)}
        </ul> : <ul data-el="saved.cards" className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
          {things.map((one) => <li key={one.id}><button type="button" data-id={one.id} aria-pressed={chosen ? chosen.has(one.id) : undefined} onClick={() => pick(one)} className={cn('relative flex h-full w-full flex-col rounded-lg border bg-card p-2 text-left hover:border-ring', chosen?.has(one.id) ? 'border-link' : 'border-border')}>
            {!one.picture && (one.start || bare(one)) ? <span className="relative block aspect-video w-full overflow-hidden rounded-md bg-muted"><span className={cn('absolute inset-x-3 top-8 max-h-[round(down,calc(100%-2.5rem),1.25rem)] overflow-hidden whitespace-pre-line break-words', bare(one) ? 'text-sm font-medium' : 'text-xs text-muted-foreground max-sm:text-[13px]', 'leading-5 max-sm:leading-5')}>{one.start || one.title}</span></span> : <SavedPicture config={config} thing={one} className="aspect-video w-full" />}
            <span className="absolute left-3 top-3 rounded-full border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-link">{words(KIND_WORDS[one.kind]!)}</span><span className="absolute right-3 top-3">{mark(one)}</span>
            <span className="flex flex-1 flex-col px-1 pt-2">{!bare(one) && <span className="line-clamp-2 break-words text-sm font-medium max-sm:text-base">{titleOf(one, words)}</span>}<span className="mt-0.5 line-clamp-1 break-words text-xs text-muted-foreground max-sm:text-sm">{one.reading === 'waiting' ? words('Reading it…') : ownWords(one) || (one.summary ?? fromWords(one, words))}</span>
              <span className="mt-auto flex items-center justify-between gap-1 pt-2 text-xs text-muted-foreground"><span className="shrink-0">{dayWords(one.topAt, words, korean)}</span><span className="flex min-w-0 gap-1">{one.tags.slice(0, 2).map((name) => <Tag key={name}>{name}</Tag>)}</span></span></span></button></li>)}
        </ul>)}
        {open && <div className="rounded-lg border border-border bg-card max-lg:-mx-6 max-lg:-mt-6 max-lg:rounded-none max-lg:border-0 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-6rem)] lg:overflow-auto">
          <SavedReader key={open} config={config} id={open} onClose={() => show('')} onOpen={show} onAsk={(one) => void ask([one])} onAway={(one) => void act([one.id], one.state === 'away' ? 'back' : 'away')} /></div>}
      </div>
      {list && list.total > things.length && <div className={cn('text-center', open && 'max-lg:hidden')}><Button variant="outline" className="max-sm:h-11" onClick={() => setMany(many + PAGE)}>{words('Show more of them')}</Button></div>}
      {list && !never && <footer className={cn('flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground', open && 'max-lg:hidden')}><span>{words('{size} used on this computer', { size: sizeWords(list.space.bytes) })}</span>{list.away > 0 && !away && <Button variant="link" size="xs" className="text-link max-sm:h-11" data-el="saved.away" onClick={() => { setAway(true); setChosen(null); show(''); }}>{words('See {count} put away', { count: list.away })}</Button>}<Button variant="link" size="xs" className="ml-auto text-link max-sm:h-11" onClick={() => setMore(true)}>{words('Bring in or export')}</Button></footer>}
      {ids.length > 0 && <div className="sticky bottom-4 z-20 mx-auto w-fit max-w-full" data-el="saved.chosen"><div className="flex flex-wrap items-center gap-1 rounded-lg bg-primary p-2 pl-4 text-sm text-primary-foreground shadow-lg max-sm:[&_button]:h-11 [&_button]:text-primary-foreground [&_button:hover]:bg-background/10">
        <span className="mr-2 font-medium">{words('{count} chosen', { count: ids.length })}</span>
        {away ? <><Button variant="ghost" onClick={() => void act(ids, 'back')}><ArchiveRestore strokeWidth={1.75} />{words('Take back')}</Button><Button variant="ghost" onClick={() => (sure ? void act(ids, 'remove') : setSure(true))}><Trash2 strokeWidth={1.75} />{words(sure ? 'Press again to delete for good' : 'Delete for good')}</Button></>
          : <>{tagging === null ? <Button variant="ghost" onClick={() => setTagging('')}><TagIcon strokeWidth={1.75} />{words('Tag them')}</Button> : <Input autoFocus value={tagging} aria-label={words('Add a tag')} placeholder={words('Add a tag')} onChange={(event) => setTagging(event.target.value)} className="w-32 border-background/40 text-primary-foreground placeholder:text-primary-foreground/70 max-sm:h-11" onKeyDown={(event) => { if (event.key === 'Escape') setTagging(null); if (event.key === 'Enter' && !event.nativeEvent.isComposing && tagging.trim()) void act(ids, 'tag', tagging); }} />}
            <Button variant="ghost" data-el="saved.ideas" onClick={() => seek([...chosen!.values()])}><Lightbulb strokeWidth={1.75} />{words('Find ideas')}</Button><Button variant="ghost" onClick={() => void take('md', ids)}><Download strokeWidth={1.75} />{words('Export these')}</Button><Button variant="ghost" onClick={() => void act(ids, 'away')}><Archive strokeWidth={1.75} />{words('Put away')}</Button><Button variant="ghost" onClick={() => void ask([...chosen!.values()])}><MessageCircle strokeWidth={1.75} />{words('Ask with this')}</Button></>}
        <Button variant="ghost" size="icon" aria-label={words('Cancel')} onClick={() => setChosen(null)}><X strokeWidth={1.75} /></Button>
      </div></div>}
    </PageFrame>
    <Dialog open={more} onOpenChange={setMore}><DialogContent className="sm:max-w-md" data-el="saved.more">
      <DialogTitle className="text-sm font-semibold">{words('More for Saved')}</DialogTitle>
      <label className="flex min-h-12 cursor-pointer items-start justify-between gap-4 text-sm"><span><span className="block font-medium">{words('One line by my AI')}</span><span className="block text-xs text-muted-foreground max-sm:text-sm">{words('Each new thing gets one line. It uses a little of your own AI plan.')}</span></span>
        <input type="checkbox" role="switch" data-el="saved.summary" className="mt-1 size-4 accent-primary max-sm:size-6" checked={list?.choices.summary ?? false} onChange={(event) => void savedPost(config, '/choices', { summary: event.target.checked, language: korean ? 'ko' : 'en' }).then(load, () => toast.error(words('It could not be done. Try again.')))} /></label>
      <label className="flex min-h-12 cursor-pointer items-start justify-between gap-4 text-sm"><span><span className="block font-medium">{words('Voice memos become words')}</span><span className="block text-xs text-muted-foreground max-sm:text-sm">{words('Each new one is sent once to your speech service. The sound itself stays here.')}</span></span>
        <input type="checkbox" role="switch" data-el="saved.words" className="mt-1 size-4 accent-primary max-sm:size-6" checked={list?.choices.words ?? false} onChange={(event) => void savedPost(config, '/choices', { words: event.target.checked }).then(load, () => toast.error(words('It could not be done. Try again.')))} /></label>
      <Button variant="outline" className="w-full max-sm:h-11" onClick={() => showIdeas([])}><Lightbulb strokeWidth={1.75} />{words('See the last ideas')}</Button>
      <div className="space-y-2"><p className="text-xs font-semibold text-muted-foreground">{words('Export everything')}</p><div className="flex flex-col gap-1 max-sm:[&_button]:h-11"><Button variant="outline" onClick={() => void take('md')}>{words('As Markdown files (Obsidian opens them)')}</Button><Button variant="outline" onClick={() => void take('json')}>{words('As one JSON file')}</Button></div></div>
      <div className="space-y-2"><p className="text-xs font-semibold text-muted-foreground">{words('Bring in')}</p><div className="flex flex-wrap gap-2 max-sm:[&_button]:h-11"><Button variant="outline" onClick={() => files.current?.click()}>{words('Choose Markdown files')}</Button><Button variant="outline" className="max-sm:hidden" onClick={() => folder.current?.click()}>{words('Choose a folder of notes')}</Button></div></div>
      <p className="text-xs text-muted-foreground">{words('A video’s transcript comes when you have your own caption key (Supadata).')}</p>
      <input ref={files} type="file" multiple accept=".md,.markdown,text/markdown" hidden onChange={(event) => { void bring(event.target.files); }} />
      <input ref={(node) => { folder.current = node; node?.setAttribute('webkitdirectory', ''); }} type="file" hidden data-el="saved.folder" onChange={(event) => { void bring(event.target.files); }} />
    </DialogContent></Dialog>
  </div>;
}
