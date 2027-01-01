'use client';

// SHARE-INTO-CHAT-AND-ROOM (내부 문서 `SHARE-INTO-CHAT` §2) — the one small window for «where to?»: a new chat, the last chats,
// my rooms, a search, one line to write along. Mounted once in the shell; every share button of the app says `askWhereTo(…)`.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Bookmark, Check, MessageSquare, Plus, Search, Users } from 'lucide-react';
import { toast } from 'sonner';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { canKeep, KEPT_HREF, keepThing, needsSignIn } from '@/lib/keep-thing';
import { randomId } from '@/lib/random-id';
import { conversationTime } from '@/components/chat/conversation-list-labels';
import { browserWidgetLine } from '@/lib/browser-activity';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { chatSwitchFor, currentProjectFromSearch } from '@/lib/project-chat-list';
import { chooseForNextPage } from '@/lib/daemon-session';
import { isPwaRoute } from '@/lib/route-path';
import { useKorean, useWords } from '@/lib/screen-words';
import { keysTakenOut, loadSharePlaces, placeKey, sendShared, SHARE_EVENT, shareProblem, shareRequestOf, type ShareItem, type SharePlace, type SharePlaces, type ShareRequest } from '@/lib/share-into';
import { cn } from '@/lib/utils';
import { composingEnter } from '../../../../../src/one-box';
import { addPictureToDesign, isPicture, pictureText, startFromPicture } from '@/lib/design/capture-start';
import { designStudioHref, listDesignBoards, type DesignBoardRow } from '@/lib/design/design-boards-client';
import { VaultApi, type VaultNote } from '@/lib/vault-api';
import { NOTE_MAX_BYTES } from '@/lib/vault-markdown';
import { SHARED_ICON, SHARED_WORD } from './shared-looks';

const LAST = 'elanous.share.last'; // the place of the last sharing on this device
const SHOWN = 4; // not-policy: how many chats and rooms stand there before a search
const NEW: SharePlace = { kind: 'new' };

function Thumb({ item }: { item: ShareItem }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    if (item.svg) { setSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(item.svg)}`); return; }
    if (!item.file?.type.startsWith('image/')) { setSrc(''); return; }
    const url = URL.createObjectURL(item.file); setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [item]);
  const Icon = SHARED_ICON[item.kind];
  return <span aria-hidden className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-background">
    {src ? <img alt="" src={src} className="max-h-full max-w-full object-contain" /> : <Icon className="size-6 text-muted-foreground" />}
  </span>;
}

export function SharePicker() {
  const t = useWords();
  const korean = useKorean();
  const daemon = useDaemon();
  const router = useRouter();
  const pathname = usePathname();
  const shell = useDesktopShell();
  const [request, setRequest] = useState<ShareRequest | null>(null);
  const [places, setPlaces] = useState<SharePlaces | null>(null);
  const [designs, setDesigns] = useState<readonly DesignBoardRow[] | null>(null);
  const [designReadFailed, setDesignReadFailed] = useState(false);
  const [notes, setNotes] = useState<readonly VaultNote[] | null>(null);
  const [noteReadFailed, setNoteReadFailed] = useState(false);
  const [find, setFind] = useState('');
  const [said, setSaid] = useState('');
  const [picked, setPicked] = useState<SharePlace | null>(null);
  const [bots, setBots] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<{ words: string; why: string } | null>(null);
  const keepId = useRef('');
  const line = useRef<HTMLInputElement | null>(null);
  const designBusy = useRef(false);
  const items = request?.items ?? [];
  const problem = shareProblem(items);

  useEffect(() => {
    const take = (event: Event): void => {
      const next = shareRequestOf((event as CustomEvent<unknown>).detail);
      if (!next) return;
      event.preventDefault();
      keepId.current = next.id ?? `keep-${randomId()}`;
      setRequest(next); setFind(''); setSaid(''); setBots([]); setPicked(null); setPlaces(null); setWrong(null); setBusy(false);
    };
    window.addEventListener(SHARE_EVENT, take);
    return () => window.removeEventListener(SHARE_EVENT, take);
  }, []);

  useEffect(() => {
    if (!request || !daemon.config.baseUrl) return;
    let alive = true;
    void loadSharePlaces(daemon.client).then((found) => {
      if (!alive) return;
      setPlaces(found);
      let last: string | null = null;
      try { last = localStorage.getItem(LAST); } catch { /* no memory on this device */ }
      const again = last === 'new' ? NEW : [...found.chats, ...found.rooms].find((p) => placeKey(p) === last);
      // A room with other people is never chosen for the person: they pick it, and see who reads it.
      if (again && !(again.kind === 'room' && again.people.length)) setPicked((was) => was ?? again);
    });
    return () => { alive = false; };
  }, [request, daemon.client, daemon.config.baseUrl]);

  useEffect(() => {
    setDesigns(null); setDesignReadFailed(false);
    if (!request || request.items.length !== 1 || !request.items[0]?.file || !isPicture(request.items[0].file)) return;
    let alive = true;
    void listDesignBoards(daemon.client).then((result) => {
      if (!alive) return;
      setDesignReadFailed(result.reason !== null || !!result.accessError);
      setDesigns(result.boards.filter((board) => !board.archivedAt));
    });
    return () => { alive = false; };
  }, [request, daemon.client]);

  useEffect(() => {
    setNotes(null); setNoteReadFailed(false);
    if (!request || request.items.length !== 1 || !request.items[0]?.file || !isPicture(request.items[0].file)) return;
    let alive = true;
    void new VaultApi(daemon.client).notes().then((result) => {
      if (!alive) return;
      if (result.error || !Array.isArray(result.notes)) { setNoteReadFailed(true); return; }
      setNotes(result.notes);
    }).catch(() => { if (alive) setNoteReadFailed(true); });
    return () => { alive = false; };
  }, [request, daemon.client]);

  // The browser's page is a native view above this page: it steps aside while the window is open.
  const open = request !== null;
  useEffect(() => {
    if (!open || !shell.desktop) return;
    console.log(browserWidgetLine('cover'));
    return () => { console.log(browserWidgetLine('uncover')); };
  }, [open, shell.desktop]);

  const q = find.trim().toLocaleLowerCase();
  const shown = useMemo(() => {
    const fits = (p: { title: string; people?: readonly string[] }): boolean => [p.title, ...(p.people ?? [])].join(' ').toLocaleLowerCase().includes(q);
    const chats = q ? (places?.chats ?? []).filter(fits).slice(0, 20) : (places?.chats ?? []).slice(0, SHOWN);
    const rooms = q ? (places?.rooms ?? []).filter(fits).slice(0, 20) : (places?.rooms ?? []).slice(0, SHOWN);
    const all: SharePlace[] = [...(q ? [] : [NEW]), ...chats, ...rooms];
    return { chats, rooms, all };
  }, [places, q]);

  // The chosen row stays in sight when the bots of a room take room below it.
  useEffect(() => { if (picked) document.querySelector('[data-el="share.place"][aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' }); }, [picked]);

  const pick = (place: SharePlace): void => { setPicked(place); setBots([]); setWrong(null); };
  const nameOf = (place: SharePlace): string => (place.kind === 'new' ? t('New chat') : place.title);
  const close = (): void => { if (!busy) setRequest(null); };

  const go = (place: SharePlace, id: string): void => {
    if (place.kind === 'room') {
      const to = `/rooms?room=${encodeURIComponent(id)}`;
      if (isPwaRoute(pathname, '/rooms')) window.location.assign(`/app${to}`); else router.push(to as never);
      return;
    }
    const here = currentProjectFromSearch(window.location.search);
    const move = chatSwitchFor(here, place.kind === 'chat' ? place.projectId ?? null : here, id);
    if (move.kind === 'switch') { daemon.setSessionId(id); if (!isPwaRoute(pathname, '/chat')) router.push('/chat' as never); return; }
    try { chooseForNextPage(localStorage, move.slotKey, id); } catch { /* the page opens the chat it remembers */ }
    window.location.assign(move.url);
  };

  const send = async (): Promise<void> => {
    if (!request || !picked || busy || problem) return;
    setBusy(true); setWrong(null);
    const place = picked, name = nameOf(place);
    try {
      const done = await sendShared(daemon, place, items, said, bots, (error) =>
        toast.error(t('The answer in «{place}» could not be written. What you sent is there.', { place: name }), { description: error instanceof Error ? error.message : undefined }));
      try { localStorage.setItem(LAST, placeKey(place)); } catch { /* nothing to remember */ }
      request.sent?.('sent');
      setRequest(null);
      toast.success(t('Sent to «{place}»', { place: name }), { action: { label: t('Open'), onClick: () => go(place, done.id) } });
    } catch (error) {
      // Everything stays as it was in the window, so the person can press again.
      setWrong({ words: t('It was not sent. Check the connection and press again.'), why: error instanceof Error ? error.message : String(error) });
    } finally { setBusy(false); }
  };

  const newDesign = async (id?: string): Promise<void> => {
    const item = items[0];
    if (!request || busy || designBusy.current || problem || items.length !== 1 || !item?.file || !isPicture(item.file)) return;
    designBusy.current = true;
    setBusy(true); setWrong(null);
    try {
      const made = id ? await addPictureToDesign(daemon.client, id, item.file, item.title) : await startFromPicture(daemon.client, item.file, item.title);
      request.sent?.('sent');
      setRequest((current) => current === request ? null : current);
      toast.success(t(id ? 'Added to the design' : 'Added to a new design'), { action: { label: t('Open'), onClick: () => router.push(designStudioHref(made.id) as never) } });
    } catch (error) {
      setWrong({ words: t(id ? 'It was not added. Choose another design or check the connection.' : 'It was not added. Check the connection and try again.'), why: error instanceof Error ? error.message : String(error) });
    } finally { designBusy.current = false; setBusy(false); }
  };

  const addToNote = async (path?: string): Promise<void> => {
    const item = items[0];
    if (!request || busy || designBusy.current || problem || items.length !== 1 || !item?.file || !isPicture(item.file)) return;
    designBusy.current = true;
    setBusy(true); setWrong(null);
    try {
      const api = new VaultApi(daemon.client);
      const image = await pictureText(item.file);
      if (!/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/iu.test(image)) throw new Error('The picture could not be read.');
      const current = path ? await api.read(path, NOTE_MAX_BYTES) : null;
      if (current && (current.error || current.truncated || typeof current.content !== 'string' || !Number.isFinite(current.mtimeMs))) throw new Error('The note could not be read completely.');
      const target = path ?? `Capture-${randomId()}.md`;
      const content = `${current?.content ?? ''}\n\n![Capture](${image})\n`;
      if (new TextEncoder().encode(content).length > NOTE_MAX_BYTES) throw new Error('The note would be too large.');
      const result = await api.writeNote({ path: target, content, ...(current ? { lastKnownMtime: current.mtimeMs } : { createOnly: true }) });
      if (result.error || result.path !== target || typeof result.mtimeMs !== 'number' || !Number.isFinite(result.mtimeMs)) throw new Error(result.error ?? 'The note could not be saved.');
      request.sent?.('sent');
      setRequest((active) => active === request ? null : active);
      toast.success(t('Added to the note'));
    } catch (error) {
      setWrong({ words: t('It was not added. Choose another note or try again.'), why: error instanceof Error ? error.message : String(error) });
    } finally { designBusy.current = false; setBusy(false); }
  };

  const keep = async (): Promise<void> => {
    if (!request || busy || problem || !canKeep(items)) return;
    setBusy(true); setWrong(null);
    try {
      await keepThing(daemon.config, keepId.current, items);
      request.sent?.('kept');
      setRequest(null);
      toast.success(t('It is in Saved now'), { action: { label: t('Open'), onClick: () => router.push(KEPT_HREF as never) } });
    } catch (error) {
      setWrong({ words: t(needsSignIn(error) ? 'It was not saved. Sign in to Elanous first, then press again.' : 'It was not saved. Check the connection and press again.'), why: error instanceof Error ? error.message : String(error) });
    } finally { setBusy(false); }
  };

  const keys = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (composingEnter(event.nativeEvent)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.currentTarget === line.current) { void send(); return; }
      if (shown.all[0]) { if (!picked || q) pick(shown.all[0]); line.current?.focus(); }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const at = picked ? shown.all.findIndex((p) => placeKey(p) === placeKey(picked)) : -1;
      const next = shown.all[Math.max(0, Math.min(shown.all.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))];
      if (next) pick(next);
    }
  };

  const row = (place: SharePlace) => {
    const on = picked !== null && placeKey(picked) === placeKey(place);
    const others = place.kind === 'room' ? place.people : [];
    const Icon = place.kind === 'new' ? Plus : place.kind === 'chat' ? MessageSquare : Users;
    const sub = place.kind === 'new' ? t('Ask something new') : place.kind === 'chat' ? conversationTime(place.at, Date.now(), korean)
      : others.length ? t('{count} others see it: {names}', { count: others.length, names: others.join(', ') })
      : place.bots.length ? t('You and {names}', { names: place.bots.map((b) => b.name).join(', ') }) : t('Only you');
    return <button key={placeKey(place)} type="button" aria-pressed={on} data-el="share.place" data-place={placeKey(place)} onClick={() => pick(place)}
      className={cn('flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-1 text-left', on ? 'bg-primary/10' : 'hover:bg-muted/50')}>
      <span aria-hidden className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', others.length ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-muted text-muted-foreground')}><Icon className="size-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-medium md:text-sm">{nameOf(place)}</span>
        <span className={cn('block truncate text-sm md:text-xs', others.length ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground')}>{sub}</span>
      </span>
      {on ? <Check aria-hidden className="size-4 shrink-0 text-primary" /> : null}
    </button>;
  };

  const what = picked === null ? t('Nothing leaves before you press.')
    : picked.kind !== 'room' ? t(said.trim() ? 'Elanous answers there.' : 'It is only put there. Write a line to get an answer.')
    : t(bots.length ? 'The bots you picked read it and answer.' : 'No bot reads it until you call one.');
  const first = items[0];
  const kind = first ? t(SHARED_WORD[first.kind]) : '';
  const group = 'px-2 pt-2 text-sm font-medium text-muted-foreground md:text-xs';
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent data-el="share.window" className="flex max-h-[90dvh] flex-col gap-3 sm:max-w-lg">
        <DialogTitle className="text-lg font-semibold">{t('Where do you want to send it?')}</DialogTitle>
        {first ? <div data-el="share.what" className="flex items-center gap-3 rounded-lg bg-muted p-2">
          <Thumb item={first} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-medium md:text-sm">{first.title}</p>
            <p className="truncate text-sm text-muted-foreground md:text-xs">{items.length > 1 ? t('{kind} and {count} more', { kind, count: items.length - 1 }) : first.text && first.kind !== 'text' ? t('{kind}, with the words you selected', { kind }) : kind}</p>
            {keysTakenOut(items) ? <p data-el="share.keys-out" className="text-sm text-emerald-700 md:text-xs dark:text-emerald-300">{t('A key in the address was taken out')}</p> : null}
          </div>
        </div> : null}
        {problem ? <p role="alert" className="text-sm text-destructive">{t(problem === 'too-big' ? 'One file may be 10 MB at most.' : 'You can send ten things at once.')}</p> : null}
        <label className="flex h-11 items-center gap-2 rounded-lg border border-border px-3 md:h-8 md:px-2"><Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <input data-el="share.find" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={keys} placeholder={t('Find a chat or a room')} aria-label={t('Find a chat or a room')} className="min-w-0 flex-1 bg-transparent text-base outline-none md:text-sm" /></label>
        {/* Always in sight, on a phone too: a new chat, and keeping it without any chat. */}
        <div className="shrink-0">
          {q ? null : row(NEW)}
          {!q && items.length === 1 && first?.file && isPicture(first.file) ? <button type="button" data-el="share.new-design" disabled={busy || problem !== null} onClick={() => void newDesign()} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-1 text-left hover:bg-muted/50 disabled:opacity-60">
            <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Plus className="size-4" /></span>
            <span className="text-base font-medium md:text-sm">{t('Add to a new design')}</span>
          </button> : null}
          {!q && items.length === 1 && first?.file && isPicture(first.file) ? <button type="button" data-el="share.new-note" disabled={busy || problem !== null} onClick={() => void addToNote()} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-1 text-left hover:bg-muted/50 disabled:opacity-60">{t('Add to a new note')}</button> : null}
          <button type="button" data-el="share.keep" disabled={busy || problem !== null || !canKeep(items)} onClick={() => void keep()} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-1 text-left hover:bg-muted/50 disabled:opacity-60">
            <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Bookmark className="size-4" /></span>
            <span className="min-w-0 flex-1"><span className="block text-base font-medium md:text-sm">{t('Keep it in Saved')}</span><span className="block text-sm text-muted-foreground md:text-xs">{t(canKeep(items) ? 'Kept at once, only for you' : 'This kind cannot be kept there yet')}</span></span>
          </button>
        </div>
        <div className="min-h-24 flex-1 overflow-y-auto border-t border-border">
          <div role="group" aria-label={t('Where do you want to send it?')}>
            {designs?.some((board) => board.title.toLocaleLowerCase().includes(q)) ? <p className={group}>{t('Designs')}</p> : null}
            {designs?.filter((board) => board.title.toLocaleLowerCase().includes(q)).map((board) => <button key={board.id} type="button" data-el="share.design" data-design={board.id} disabled={busy || problem !== null} onClick={() => void newDesign(board.id)} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-1 text-left hover:bg-muted/50 disabled:opacity-60">{board.title}</button>)}
            {designReadFailed ? <p className="px-2 py-1 text-sm text-muted-foreground">{t('The designs could not be read just now.')}</p> : null}
            {notes?.some((note) => note.name.toLocaleLowerCase().includes(q)) ? <p className={group}>{t('Notes')}</p> : null}
            {notes?.filter((note) => note.name.toLocaleLowerCase().includes(q)).map((note) => <button key={note.relPath} type="button" data-el="share.note" data-note={note.relPath} disabled={busy || problem !== null} onClick={() => void addToNote(note.relPath)} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-1 text-left hover:bg-muted/50 disabled:opacity-60">{note.name}</button>)}
            {noteReadFailed ? <p className="px-2 py-1 text-sm text-muted-foreground">{t('The notes could not be read just now.')}</p> : null}
            {shown.chats.length ? <p className={group}>{t('Recent chats')}</p> : null}
            {shown.chats.map(row)}
            {shown.rooms.length ? <p className={group}>{t('My rooms')}</p> : null}
            {shown.rooms.map(row)}
          </div>
          {!places ? <p className="px-2 py-2 text-sm text-muted-foreground">{t('Reading your chats and rooms…')}</p> : null}
          {places && q && !shown.all.length ? <p className="px-2 py-2 text-sm text-muted-foreground">{t('No chat or room by that name.')}</p> : null}
          {places?.missing.map((m) => <p key={m} className="px-2 py-1 text-sm text-muted-foreground">{t(m === 'chats' ? 'The chats could not be read just now.' : 'The rooms could not be read just now.')}</p>)}
        </div>
        {picked?.kind === 'room' && picked.bots.length ? <div data-el="share.bots" className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <span className="text-sm text-muted-foreground md:text-xs">{t('Who should look at it?')}</span>
          {picked.bots.map((b) => {
            const on = bots.includes(b.address);
            return <button key={b.address} type="button" aria-pressed={on} data-el="share.bot" data-bot={b.address} onClick={() => setBots(on ? bots.filter((x) => x !== b.address) : [...bots, b.address])}
              className={cn('h-11 rounded-full border px-4 text-base md:h-8 md:px-3 md:text-sm', on ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border hover:bg-muted')}>{b.name}</button>;
          })}
        </div> : null}
        <div className="flex flex-col gap-2 md:flex-row">
          <input ref={line} data-el="share.line" value={said} onChange={(e) => setSaid(e.target.value)} onKeyDown={keys} maxLength={2000} placeholder={t('Write a line, if you like')} aria-label={t('Write a line, if you like')}
            className="h-11 min-w-0 rounded-lg border border-border bg-background px-3 text-base outline-none focus-visible:border-ring md:h-8 md:flex-1 md:px-2 md:text-sm" />
          <Button type="button" data-el="share.send" disabled={!picked || busy || problem !== null} onClick={() => void send()} className="h-12 w-full text-base md:h-8 md:w-auto md:text-sm">{t(busy ? 'Sending…' : 'Send')}</Button>
        </div>
        <p data-el="share.hint" className="text-sm text-muted-foreground md:text-xs">{what}</p>
        {wrong ? <div role="alert" className="text-sm"><p className="text-destructive">{wrong.words}</p><details className="text-xs text-muted-foreground"><summary className="cursor-pointer">{t('Details')}</summary><p className="break-words">{wrong.why}</p></details></div> : null}
      </DialogContent>
    </Dialog>
  );
}
