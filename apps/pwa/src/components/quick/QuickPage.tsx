'use client';

// QUICK-PAGE-ON-THE-PHONE — «Quick things»: one box over the actions, texts, links and copied things of the computer, and a sum while typing. One press does the
// thing of a row: a text or a copied thing is copied, a link opens, an action runs. What sends, pays, deletes or reads a secret asks first, here and in the app.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CalendarClock, ClipboardList, Link2, Pencil, Pin, PinOff, Search, Text, Trash2, Zap } from 'lucide-react';
import { Chosen } from './Chosen';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { FromPhone } from './FromPhone';
import { HandOutButton } from '@/components/saved/HandOutButton';
import { PageFrame } from '@/components/shell/PageFrame';
import { QuickBox } from '@/components/quick/QuickBox';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FINGER_WORDS, fingerNeeded, whereAsked, yesIsHere } from '@/lib/finger-needed';
import { asksOf, collectCopies, countText, dropAllCopied, dropThing, emptyCopies, keepEarlierCopies, fillLink, fillText, findQuick, findQuickLocal, type NextMeeting, NotReached, noteUsed, openQuickLocal, PARTS, pinCopied, QuickRefused, readNext, readQuick, readUsed, runQuick, saveLink, saveText, sumOf, whenOf, wordFrom, type Ask, type Part, type QuickAction, type QuickLink, type QuickLocalItem, type QuickRead, type QuickText, type QuickThing } from '@/lib/quick-client';
import { useKorean, useWords } from '@/lib/screen-words';
import { askWhereTo } from '@/lib/share-into';
import { OwnCall } from './OwnCall';
import { cn } from '@/lib/utils';

const ALL_COPIED = 'copied:all'; // the «are you sure» of emptying every copied thing; no single row has this id
const NAMES: Record<Part, string> = { actions: 'Actions', texts: 'My texts', links: 'My links', copied: 'Copied things' };
const ICONS = { actions: Zap, texts: Text, links: Link2, copied: ClipboardList } as const;
const SHOWN = 60; // not-policy: rows on the screen at once; typing finds the rest
const NEXT_AGAIN = 5 * 60_000; // not-policy: a meeting moved in the calendar is seen after this at the latest
const BEGUN_LOOK = 3000, BEGUN_FOR = 15 * 60_000; // wait-reason: how often, and how long, the page looks whether a script it began has ended
const CLOCK = 15_000; // not-policy: the minutes on the row are never a whole minute old
const ROW = 'flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted';
const FIELD = 'w-full rounded-lg border border-input bg-background px-3 py-2 text-base';

/** What the last press did. `text`: could not be copied by the page, so it stands there to be taken by hand. */
interface Said { readonly line: string; readonly open?: string; readonly text?: string; readonly result?: string; readonly bad?: boolean }
interface Waiting { readonly ask: Ask; readonly message: string }

/** One field for each blank, and the button that does it. */
function Fill({ names, does, busy, big, onDone, onLeave }: { readonly names: readonly string[]; readonly does: string; readonly busy: boolean; readonly big?: boolean; readonly onDone: (values: Record<string, string>) => void; readonly onLeave: () => void }) {
  const words = useWords(), [values, setValues] = useState<Record<string, string>>({}), ready = names.every((name) => values[name]?.trim());
  return <form data-el="quick.fill" className="space-y-3 px-3 pb-3" onSubmit={(event) => { event.preventDefault(); if (ready && !busy) onDone(values); }}>
    {names.map((name, at) => { const given = { autoFocus: at === 0, value: values[name] ?? '', onChange: (event: { target: { value: string } }) => { const { value } = event.target; setValues((all) => ({ ...all, [name]: value })); } };
      return <label key={name} className="block space-y-1"><span className="block text-xs text-muted-foreground">{name}</span>{big ? <textarea rows={3} className={FIELD} {...given} /> : <Input className="h-11 text-base" {...given} />}</label>; })}
    <div className="flex gap-2"><Button type="submit" className="h-11 flex-1" disabled={!ready || busy}>{does}</Button><Button type="button" variant="outline" className="h-11" onClick={onLeave}>{words('Cancel')}</Button></div>
  </form>;
}

/** A text or a link, new or changed. */
function Edit({ part, thing, taken, onDone, onLeave }: { readonly part: 'texts' | 'links'; readonly thing?: QuickText | QuickLink; readonly taken: readonly string[]; readonly onDone: () => void; readonly onLeave: () => void }) {
  const { client } = useDaemon(), words = useWords(), [name, setName] = useState(thing?.title ?? ''), [body, setBody] = useState(thing?.part === 'texts' ? thing.text : thing?.url ?? ''), [problem, setProblem] = useState(''), [busy, setBusy] = useState(false);
  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault(); if (busy) return;
    if (!name.trim() || !body.trim()) { setProblem('It needs a name and what to keep.'); return; }
    setBusy(true); setProblem('');
    try {
      const word = thing ? (thing.part === 'texts' ? thing.word : thing.keyword) : wordFrom(name, taken);
      await (part === 'texts' ? saveText(client, word, name.trim(), body) : saveLink(client, word, name.trim(), body.trim())); onDone();
    } catch (cause) {
      const code = cause instanceof QuickRefused ? cause.code : '';
      setProblem(cause instanceof NotReached ? 'The computer cannot be reached.' : code === 'secret' ? 'Keep secret values in the vault, not here.' : code === 'invalid' ? 'This cannot be kept. A link begins with https://.' : 'It could not be done. Press again.');
    } finally { setBusy(false); }
  };
  return <form data-el="quick.edit" className="space-y-3 rounded-lg border border-border bg-card p-4" onSubmit={(event) => void save(event)}>
    <label className="block space-y-1"><span className="block text-sm font-medium">{words('Name of it')}</span><Input autoFocus={!thing} className="h-11 text-base" value={name} maxLength={80} placeholder={words('For example: Our address')} onChange={(event) => setName(event.target.value)} /></label>
    <label className="block space-y-1"><span className="block text-sm font-medium">{words(part === 'texts' ? 'The text' : 'The address')}</span>
      {part === 'texts' ? <textarea rows={4} maxLength={10_000 /* not-policy: the same bound as the store */} className={FIELD} value={body} onChange={(event) => setBody(event.target.value)} /> : <Input className="h-11 text-base" inputMode="url" placeholder="https://" value={body} onChange={(event) => setBody(event.target.value)} />}
      <span className="block text-xs text-muted-foreground">{words(part === 'texts' ? 'Write {{ask:Name}} where it should ask you each time.' : 'Write {word} where it should ask you each time.')}</span></label>
    {problem && <p role="alert" className="text-sm text-destructive">{words(problem)}</p>}
    <div className="flex gap-2"><Button type="submit" className="h-11 flex-1" disabled={busy}>{words('Save')}</Button><Button type="button" variant="outline" className="h-11" onClick={onLeave}>{words('Cancel')}</Button></div>
  </form>;
}

export function QuickPage() {
  const box = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('box') === '1';
  const { client } = useDaemon(), words = useWords(), korean = useKorean(), router = useRouter();
  const [read, setRead] = useState<QuickRead | null>(null), [away, setAway] = useState(false), [query, setQuery] = useState(''), [part, setPart] = useState<Part | ''>(''), [only, setOnly] = useState<Part | ''>('');
  const [used, setUsed] = useState<Record<string, number>>({}), [open, setOpen] = useState(''), [busy, setBusy] = useState(''), [said, setSaid] = useState<Said | null>(null), [waiting, setWaiting] = useState<Waiting | null>(null);
  const [localItems, setLocalItems] = useState<readonly QuickLocalItem[]>([]), [phoneOffer, setPhoneOffer] = useState<QuickLocalItem | null>(null);
  /** A script that waits for the finger, or runs after it: its row says how it went as soon as that is known. */
  const [begun, setBegun] = useState<{ readonly id: string; readonly lastAt: number } | null>(null);
  const [callWatch, setCallWatch] = useState<{ readonly id: string; readonly runId: string } | null>(null);
  const [creatingCall, setCreatingCall] = useState(false);
  const [editing, setEditing] = useState(false), [edit, setEdit] = useState<{ part: 'texts' | 'links'; thing?: QuickText | QuickLink } | null>(null), [sure, setSure] = useState(''), [askClear, setAskClear] = useState(false), [sureAllCopied, setSureAllCopied] = useState(false), live = useRef(true);
  const load = useCallback(async (): Promise<void> => {
    try { const got = await readQuick(client, korean); if (live.current) { setRead(got); setAway(false); } } catch { if (live.current) setAway(true); }
  }, [client, korean]);
  useEffect(() => {
    live.current = true; setUsed(readUsed());
    const wanted = new URLSearchParams(window.location?.search ?? '').get('only') as Part | null; if (wanted && PARTS.includes(wanted)) setOnly(wanted);
    return () => { live.current = false; };
  }, []);
  useEffect(() => { void load(); }, [load]);
  const [next, setNext] = useState<NextMeeting | 'failed' | null>(null), [unread, setUnread] = useState(0);
  const [now, setNow] = useState(() => Date.now()), ends = useRef(0);
  ends.current = next && next !== 'failed' ? next.endMs : 0;
  // Beside the list and after it: a slow calendar holds nothing up. The minutes move while the page is open; whoever comes back to it sees the calendar of now.
  useEffect(() => {
    let here = true, readAt = 0;
    const look = (): void => {
      readAt = Date.now(); setNow(readAt);
      readNext(client).then((got) => { if (here) { setNext(got.meeting); setUnread(got.unread); } }, (cause) => { if (here && !(cause instanceof NotReached)) setNext((was) => was ?? 'failed'); }); // what stood there is still true
    };
    const back = (): void => { if (!document.hidden) look(); };
    const clock = setInterval(() => { // wait-reason: the minutes until the meeting move while the page is open
      if (document.hidden) return;
      const at = Date.now(); setNow(at);
      if (at - readAt >= NEXT_AGAIN || (ends.current && at >= ends.current)) look();
    }, CLOCK);
    look(); document.addEventListener('visibilitychange', back);
    return () => { here = false; clearInterval(clock); document.removeEventListener('visibilitychange', back); };
  }, [client]);

  useEffect(() => {
    if (!begun) return;
    let here = true;
    const until = Date.now() + BEGUN_FOR, clock = setInterval(() => { // wait-reason: the yes comes from the app and the script ends on the computer
      if (Date.now() > until) { setBegun(null); return; }
      if (!document.hidden) void readQuick(client, korean, ['actions']).then((got) => {
        const row = got.things.find((one) => one.id === begun.id);
        if (!here || row?.part !== 'actions' || !row.lastAt || row.lastAt === begun.lastAt) return;
        setBegun(null); setWaiting(null); if (row.last) setSaid({ line: row.last }); void load();
      }, () => undefined); // away: the next look tells
    }, BEGUN_LOOK);
    return () => { here = false; clearInterval(clock); };
  }, [begun, client, korean, load]);

  const look = only || part, things = useMemo(() => (read?.things ?? []).filter((one) => !look || one.part === look), [read, look]);
  const found = useMemo(() => (editing ? things.filter((one) => one.part !== 'actions') : findQuick(things, query, look === 'copied' && !query.trim() ? {} : used)).slice(0, SHOWN), [things, query, used, editing, look]);
  const sum = !editing && query.trim() ? sumOf(query) : null;
  useEffect(() => {
    const trimmed = query.trim();
    if (editing || look || !trimmed || sum) { setLocalItems([]); return; }
    let active = true;
    void findQuickLocal(client, trimmed).then((result) => { if (active) setLocalItems(result.items); });
    return () => { active = false; };
  }, [client, editing, look, query, sum]);
  /** What he typed can be asked or kept, whatever else was found. */
  const forTyped = !editing && query.trim() && !sum ? (read?.things ?? []).filter((one): one is QuickAction => one.part === 'actions' && one.words && !one.script) : [];

  const mark = (id: string): void => setUsed(noteUsed(id));
  const copy = async (text: string): Promise<void> => {
    try { await navigator.clipboard.writeText(text); setSaid({ line: 'Copied. Paste it where you need it.' }); } catch { setSaid({ line: 'It could not be copied by itself. Hold the text below to copy it.', text }); }
  };
  useEffect(() => {
    if (!callWatch) return;
    let here = true;
    const until = Date.now() + BEGUN_FOR;
    const clock = setInterval(() => { // wait-reason: the phone may approve later and the service may take ten seconds to answer
      if (Date.now() > until) { setCallWatch(null); return; }
      if (!document.hidden) void readQuick(client, korean, ['actions']).then((got) => {
        const row = got.things.find((item) => item.id === callWatch.id);
        if (!here || row?.part !== 'actions' || row.callRunId !== callWatch.runId || !row.callResult || row.callResult === 'started') return;
        setCallWatch(null); setWaiting(null);
        if (row.callResult === 'timeout') setSaid({ bad: true, line: 'The service did not answer in 10 seconds.' });
        else if (row.callResult === 'failed') setSaid({ bad: true, line: 'The service call did not go through.' });
        void load();
      }, () => undefined);
    }, BEGUN_LOOK);
    return () => { here = false; clearInterval(clock); };
  }, [callWatch, client, korean, load]);

  const run = async (one: QuickAction, given: string, values?: Record<string, string>): Promise<void> => {
    if (busy) return;
    setBusy(one.id); setSaid(null); setWaiting(null); setBegun(null);
    try {
      const done = await runQuick(client, one.id, given, values); mark(one.id); setOpen('');
      if (given && given === query) setQuery('');
      if (done.ask) {
        const { ask } = done, got = await client.fetchJson<{ items?: { message?: string }[] }>(`/v1/graph-approvals/${encodeURIComponent(ask.graphId)}/${encodeURIComponent(ask.runId)}`).catch(() => null);
        // The same press within seconds gets the same question back, also when it was answered in between.
        if (got?.items && !got.items.length) setSaid({ bad: true, line: 'This question is already answered. Press once more in a moment.' });
        else { setWaiting({ ask, message: got?.items?.[0]?.message ?? one.title }); if (one.script) setBegun({ id: one.id, lastAt: one.lastAt ?? 0 }); if (one.ownCall) setCallWatch({ id: one.id, runId: ask.runId }); }
      } else if (done.open && !one.words) router.push(done.open);
      else setSaid({ line: done.said, ...(done.text ? { result: done.text } : {}), ...(done.open ? { open: done.open } : {}) });
      if (one.script) void load(); // the row says how it went last
    } catch (cause) { setSaid({ bad: true, line: cause instanceof NotReached ? 'The computer cannot be reached.' : (cause instanceof QuickRefused && cause.said) || 'It could not be done. Press again.' }); }
    finally { setBusy(''); }
  };
  const answer = async (decision: 'approved' | 'rejected'): Promise<void> => {
    if (!waiting || busy) return;
    const { graphId, runId, nodeId, since } = waiting.ask; setBusy('answer');
    try {
      await client.fetchJson(`/v1/graph-approvals/${encodeURIComponent(graphId)}/${encodeURIComponent(runId)}`, { method: 'POST', body: JSON.stringify({ decision, ...whereAsked(), nodeId, since }) });
      setWaiting(null); if (decision === 'rejected') { setBegun(null); setCallWatch(null); } setSaid({ line: decision === 'approved' ? 'Allowed. It begins now.' : 'You said no. Nothing was done.' });
    } catch (cause) { if (!fingerNeeded(cause)) setSaid({ bad: true, line: 'It could not be done. Press again.' }); } finally { setBusy(''); }
  };
  const useText = async (one: QuickText, values: Readonly<Record<string, string>>): Promise<void> => {
    let clipboard = ''; if (one.text.includes('{{clipboard}}')) try { clipboard = await navigator.clipboard.readText(); } catch { /* not allowed: that place stays empty */ }
    await copy(fillText(one.text, values, clipboard)); mark(one.id); setOpen(''); countText(client, one.word, asksOf(one.text));
  };
  const goTo = (one: QuickLink, values: Readonly<Record<string, string>>): void => { window.open(fillLink(one, values), '_blank', 'noopener,noreferrer'); mark(one.id); setOpen(''); };
  const blanksOf = (one: QuickThing): readonly string[] => (one.part === 'texts' ? asksOf(one.text) : one.part === 'links' ? one.blanks : one.part === 'actions' && one.ownCall ? one.blanks ?? [] : one.part === 'actions' && one.words ? [words('What should it be about?')] : []);
  const press = (one: QuickThing): void => {
    setSaid(null); setWaiting(null);
    if (blanksOf(one).length) { setOpen(open === one.id ? '' : one.id); return; }
    if (one.part === 'actions') void run(one, ''); else if (one.part === 'texts') void useText(one, {}); else if (one.part === 'links') goTo(one, {}); else { void copy(one.text); mark(one.id); }
  };
  const fill = (one: QuickThing, values: Record<string, string>): void => {
    if (one.part === 'actions') void run(one, one.ownCall ? '' : Object.values(values)[0]!, one.ownCall ? values : undefined); else if (one.part === 'texts') void useText(one, values); else if (one.part === 'links') goTo(one, values);
  };
  const change = async (what: () => Promise<unknown>): Promise<void> => {
    if (busy) return;
    setBusy('change'); setSaid(null); try { await what(); setSure(''); setAskClear(false); setSureAllCopied(false); await load(); } catch (cause) { setSaid({ bad: true, line: cause instanceof NotReached ? 'The computer cannot be reached.' : 'It could not be done. Press again.' }); } finally { setBusy(''); }
  };

  const under = (one: QuickThing): string => (one.part === 'texts' ? one.text.replace(/\s+/gu, ' ').replace(/\{\{(?:ask:([^{}]+)|(date)|(time)|clipboard|cursor)\}\}/gu, (_, name?: string, day?: string, clock?: string) => (name ? `[${name}]` : day ? `[${words('Date')}]` : clock ? `[${words('Time')}]` : '')) : one.part === 'links' ? one.url : one.part === 'actions' ? one.ownCall ? one.callResult === 'timeout' ? words('The service did not answer in 10 seconds.') : one.callResult === 'failed' ? words('The service call did not go through.') : one.callResult === 'started' ? words('Sending to the service.') : one.callResult === 'answered' ? [one.callStatus, one.callFirstLine].filter((value) => value !== undefined && value !== '').join(' · ') : '' : one.last ?? '' : [one.pinned ? words('Pinned') : '', one.computer].filter(Boolean).join(' · '));
  const label = (one: QuickThing, more?: ReactNode): ReactNode => { const Icon = ICONS[one.part]; return <><Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium max-sm:text-base">{one.title}</span>{more ?? (under(one) && under(one) !== one.title && <span className="block truncate text-xs text-muted-foreground">{under(one)}</span>)}</span></>; };
  const does = (one: QuickThing): string => (one.part === 'actions' ? one.title : words(one.part === 'links' ? 'Open' : 'Copy'));
  const has = (one: Part): boolean => !!read?.here.includes(one), chips = read ? PARTS.filter((one) => has(one) && !(editing && one === 'actions')) : [], onPhone = !yesIsHere();
  const pressLocal = async (item: QuickLocalItem, confirm = false): Promise<void> => {
    if (busy) return;
    setBusy(`local:${item.path}`); setSaid(null); setWaiting(null); setPhoneOffer(null);
    try {
      const result = await openQuickLocal(client, item.path, item.kind, onPhone, confirm);
      if ('offered' in result) setPhoneOffer(item);
      else setSaid({ line: result.said });
    } catch (cause) {
      setSaid({ bad: true, line: cause instanceof NotReached ? 'The computer cannot be reached.' : (cause instanceof QuickRefused && cause.said) || 'It could not be done. Press again.' });
    } finally { setBusy(''); }
  };
  const offer = !editing && !query.trim() && read?.collects === false && (!look || look === 'copied');
  if (box) return <QuickBox />;

  const when = next && next !== 'failed' ? whenOf(next, now) : null;
  const meeting = ((next && (next === 'failed' || when)) || unread > 0) && !editing && !query.trim() && !look && read && <div data-el="quick.next" className="flex min-h-12 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2"><CalendarClock className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
    {!next || next === 'failed' || !when ? <p className="min-w-0 flex-1 text-sm">{next === 'failed' ? words('The calendar could not be read.') : words('Calendars not read: {count}', { count: unread })}</p> : <><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium max-sm:text-base"><span className="sr-only">{words('Next meeting')} </span>{next.line}</p><p className="text-xs text-muted-foreground max-sm:text-sm">{words(when.words, when.values)}{unread > 0 && ` · ${words('Calendars not read: {count}', { count: unread })}`}</p></div>
      {next.join && <a href={next.join} target="_blank" rel="noopener noreferrer" className={buttonVariants({ className: 'max-sm:h-11' })}>{words('Join')}</a>}
      {next.map && <a href={next.map} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'outline', className: 'max-sm:h-11' })}>{words('Map')}</a>}</>}</div>;
  const first = meeting && when?.soon;

  return <div data-el="quick.page"><PageFrame title={words('Quick things')}
    actions={<><Link href="/quick/what" data-el="quick.what" className={buttonVariants({ variant: 'ghost', className: 'max-sm:h-11' })}>{words('What this phone can do')}</Link>{read && (has('texts') || has('links') || has('copied')) && <Button variant="ghost" className="max-sm:h-11" data-el="quick.editing" aria-pressed={editing} onClick={() => { setEditing(!editing); if (part === 'actions') setPart(''); setEdit(null); setSure(''); setAskClear(false); setSureAllCopied(false); setOpen(''); setSaid(null); }}>{words(editing ? 'Finish editing' : 'Edit')}</Button>}</>}>
    <div className="space-y-4">
      {editing && <Chosen />}
      {!editing && <div className="sticky top-0 z-10 bg-background pb-1"><label className="relative block"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} aria-hidden />
        <Input data-el="quick.box" type="search" autoFocus autoCapitalize="none" autoComplete="off" enterKeyHint="search" className="h-12 pl-9 text-base" aria-label={words('Find, calculate or ask')} placeholder={words('Find, calculate or ask')} value={query} onChange={(event) => { setQuery(event.target.value); setOpen(''); }} /></label></div>}
      {!only && chips.length > 1 && <div role="group" aria-label={words('Which part')} className="flex gap-2 overflow-x-auto">
        {(['', ...chips] as const).map((one) => <button key={one || 'all'} type="button" data-part={one || 'all'} aria-pressed={part === one} onClick={() => setPart(one)} className={cn('h-8 shrink-0 rounded-full border px-3 text-sm font-medium max-sm:h-11', part === one ? 'border-link bg-accent text-link' : 'border-border text-muted-foreground hover:bg-muted')}>{words(one ? NAMES[one] : 'All')}</button>)}</div>}
      {said && <div role={said.bad ? 'alert' : 'status'} data-el="quick.said" className="space-y-2 rounded-lg bg-muted px-3 py-2.5 text-sm"><div className="flex items-center gap-3"><p className={cn('min-w-0 flex-1', said.bad && 'text-destructive')}>{words(said.line)}</p>
        {said.open && <Button variant="outline" className="max-sm:h-11" onClick={() => router.push(said.open!)}>{words('Look at it')}</Button>}</div>
        {said.text && <><textarea readOnly rows={3} className={FIELD} value={said.text} onFocus={(event) => event.target.select()} /><Button variant="outline" className="max-sm:h-11" onClick={() => void copy(said.text!)}>{words('Copy')}</Button></>}
        {said.result && <><textarea readOnly rows={3} className={FIELD} value={said.result} onFocus={(event) => event.target.select()} /><div className="flex gap-2"><Button variant="outline" onClick={() => { void navigator.clipboard.writeText(said.result!).catch(() => setSaid({ bad: true, line: 'It could not be copied by itself. Hold the text below to copy it.', result: said.result })); }}>{words('Copy')}</Button><Button variant="outline" onClick={() => { if (!askWhereTo({ items: [{ kind: 'text', title: words('Text'), text: said.result! }] })) setSaid({ bad: true, line: 'Could not open sharing.', result: said.result }); }}>{words('Send')}</Button></div></>}</div>}
      {phoneOffer && <div data-el="quick.phone-offer" className="space-y-3 rounded-lg border border-border bg-card p-4"><h2 className="text-sm font-semibold">{words('Open on your computer?')}</h2><p className="text-sm text-muted-foreground">{phoneOffer.name}</p>
        <div className="flex justify-end gap-2"><Button variant="outline" className="max-sm:h-11" disabled={!!busy} onClick={() => setPhoneOffer(null)}>{words('Cancel')}</Button><Button className="max-sm:h-11" disabled={!!busy} onClick={() => void pressLocal(phoneOffer, true)}>{words('Open on computer')}</Button></div></div>}
      {waiting && <div data-el="quick.question" className="space-y-3 rounded-lg border border-border bg-card p-4"><h2 className="text-sm font-semibold">{words('Your yes is needed')}</h2><p className="whitespace-pre-line text-sm">{waiting.message}</p>
        <p className="text-xs text-muted-foreground">{words(waiting.ask.irreversible === false ? 'The question is waiting. Without your yes nothing happens.' : onPhone ? FINGER_WORDS : 'This cannot be undone.')}</p>
        <div className="flex justify-end gap-2"><Button variant="outline" className="max-sm:h-11" disabled={!!busy} onClick={() => void answer('rejected')}>{words('No')}</Button>{(waiting.ask.irreversible === false || !onPhone) && <Button className="max-sm:h-11" disabled={!!busy} onClick={() => void answer('approved')}>{words('Yes, this once')}</Button>}</div></div>}
      {away && <div role="alert" data-el="quick.away" className="flex items-center gap-3 text-sm"><p className="min-w-0 flex-1">{words('The computer cannot be reached.')}</p><Button variant="outline" className="max-sm:h-11" onClick={() => void load()}>{words('Try again')}</Button></div>}
      {!read && !away && <p role="status" className="text-sm text-muted-foreground">{words('Opening your quick things…')}</p>}
      {!!read?.failed.length && !away && <div role="alert" data-el="quick.failed" className="flex items-center gap-3 text-sm"><p className="min-w-0 flex-1">{words('Not loaded: {parts}.', { parts: read.failed.map((one) => words(NAMES[one])).join(', ') })}</p><Button variant="outline" className="max-sm:h-11" onClick={() => void load()}>{words('Try again')}</Button></div>}
      {read?.copiedError && !away && (!only || only === 'copied') && (!part || part === 'copied') && <div role="alert" data-el="quick.copied-error" className="rounded-lg border border-border bg-card px-3 py-2 text-sm text-destructive">{words('Copied history could not be saved on this computer.')}</div>}

      {!editing && read && has('actions') && !creatingCall && <Button variant="outline" className="max-sm:h-11" onClick={() => setCreatingCall(true)}>{words('Call my service')}</Button>}
      {creatingCall && <OwnCall client={client} onCancel={() => setCreatingCall(false)} onSaved={() => { setCreatingCall(false); void load(); }} />}
      {sum && <button type="button" data-el="quick.sum" onClick={() => void copy(sum)} className="flex min-h-14 w-full items-center gap-3 rounded-lg border border-border bg-card px-4 text-left hover:bg-muted"><span className="min-w-0 flex-1 truncate text-2xl font-semibold tabular-nums">{sum}</span><span className="text-xs text-muted-foreground">{words('Copy the result')}</span></button>}
      {editing && !edit && <div className="flex flex-wrap gap-2">{(['texts', 'links'] as const).filter(has).map((one) => <Button key={one} variant="outline" className="max-sm:h-11" data-el={`quick.add-${one}`} onClick={() => setEdit({ part: one })}>{words(one === 'texts' ? 'Add a text' : 'Add a link')}</Button>)}
        {read?.collects && !askClear && <Button variant="ghost" className="max-sm:h-11" disabled={!!busy} onClick={() => setAskClear(true)}>{words('Stop collecting copied texts')}</Button>}
        {read?.things.some((one) => one.part === 'copied') && (sureAllCopied
          ? <><Button variant="destructive" className="max-sm:h-11" disabled={!!busy} onClick={() => void change(() => dropAllCopied(client))}>{words('Really delete')}</Button><Button variant="ghost" className="max-sm:h-11" onClick={() => setSureAllCopied(false)}>{words('Keep')}</Button></>
          : <Button variant="ghost" className="max-sm:h-11" disabled={!!busy} onClick={() => setSureAllCopied(true)}>{words('Delete all copied')}</Button>)}</div>}
      {editing && askClear && <div data-el="quick.ask-clear" className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3 text-sm"><p className="min-w-0 flex-1">{words('Delete what was collected so far too?')}</p>
        <Button variant="destructive" className="max-sm:h-11" disabled={!!busy} onClick={() => void change(() => collectCopies(client, false, true))}>{words('Delete all too')}</Button>
        <Button variant="outline" className="max-sm:h-11" disabled={!!busy} onClick={() => void change(() => collectCopies(client, false, false))}>{words('Keep for now')}</Button>
        <Button variant="ghost" className="max-sm:h-11" onClick={() => setAskClear(false)}>{words('Cancel')}</Button></div>}
      {editing && edit && <Edit key={edit.thing?.id ?? edit.part} part={edit.part} thing={edit.thing} taken={(read?.things ?? []).flatMap((one) => (one.part === 'texts' ? [one.word] : one.part === 'links' ? [one.keyword] : []))} onLeave={() => setEdit(null)} onDone={() => { setEdit(null); void load(); }} />}

      {first && meeting}
      {read?.copiedSays?.notYet && (!look || look === 'copied') && <p role="status" data-el="quick.copied-not-yet" className="rounded-lg bg-muted px-3 py-2.5 text-sm">{words('Collecting what you copy does not work on this computer yet. A text you send from the phone is still kept.')}</p>}
      {read?.copiedSays?.cannotUse && (!look || look === 'copied') && <p role="status" data-el="quick.copied-cannot" className="rounded-lg bg-muted px-3 py-2.5 text-sm">{words('This computer cannot tell which copies are marked as hidden, so what is copied on this computer is not kept.')}</p>}
      {read?.copiedSays?.earlierKept && (!look || look === 'copied') && <div role="status" data-el="quick.copied-earlier" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-4"><p className="min-w-0 flex-1 text-sm">{words('Copied things marked as hidden are no longer kept. Earlier ones stay until you delete them.')}</p>
        {sure === ALL_COPIED
          ? <><Button variant="destructive" className="max-sm:h-11" disabled={!!busy} onClick={() => void change(() => emptyCopies(client))}>{words('Really delete')}</Button><Button variant="ghost" className="max-sm:h-11" onClick={() => setSure('')}>{words('Keep')}</Button></>
          : <><Button variant="outline" className="max-sm:h-11" disabled={!!busy} onClick={() => setSure(ALL_COPIED)}>{words('Empty the list')}</Button><Button variant="ghost" className="max-sm:h-11" disabled={!!busy} onClick={() => void change(() => keepEarlierCopies(client))}>{words('Keep them')}</Button></>}</div>}
      {!editing && look === 'copied' && has('copied') && <FromPhone onDone={load} />}
      {found.length > 0 && <ul data-el="quick.list" className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">{found.map((one) => editing
        ? <li key={one.id} data-thing={one.id} className="flex min-h-12 items-center gap-3 px-3 py-1">{label(one)}{sure === one.id
          ? <><Button variant="destructive" className="max-sm:h-11" disabled={!!busy} onClick={() => void change(() => dropThing(client, one))}>{words('Really delete')}</Button><Button variant="ghost" className="max-sm:h-11" onClick={() => setSure('')}>{words('Keep')}</Button></>
          : <>{(one.part === 'texts' || one.part === 'links') && <Button variant="ghost" size="icon" className="max-sm:size-11" aria-label={words('Change «{name}»', { name: one.title })} onClick={() => setEdit({ part: one.part, thing: one })}><Pencil strokeWidth={1.75} /></Button>}
            {one.part === 'copied' && <Button variant="ghost" size="icon" className="max-sm:size-11" aria-label={words(one.pinned ? 'Unpin' : 'Pin')} onClick={() => void change(() => pinCopied(client, one.key, !one.pinned))}>{one.pinned ? <PinOff strokeWidth={1.75} /> : <Pin strokeWidth={1.75} />}</Button>}
            <Button variant="ghost" size="icon" className="max-sm:size-11" aria-label={words('Delete «{name}»', { name: one.title })} onClick={() => setSure(one.id)}><Trash2 strokeWidth={1.75} /></Button></>}</li>
        : <li key={one.id} data-thing={one.id}><button type="button" className={ROW} disabled={!!busy} aria-expanded={blanksOf(one).length ? open === one.id : undefined} onClick={() => press(one)}>{label(one)}<span className="shrink-0 text-xs text-muted-foreground">{busy === one.id ? words('Doing it…') : one.part === 'actions' ? '' : does(one)}</span></button>
          {one.part === 'texts' && <div className="px-3 pb-1"><HandOutButton text={one.text} /></div>}
          {open === one.id && <Fill names={blanksOf(one)} does={does(one)} big={one.part === 'actions'} busy={!!busy} onLeave={() => setOpen('')} onDone={(values) => fill(one, values)} />}</li>)}</ul>}
      {!editing && localItems.length > 0 && <ul data-el="quick.local" className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">{localItems.map((item) => <li key={`${item.kind}:${item.path}`} data-local={item.path}><button type="button" className={ROW} disabled={!!busy} onClick={() => void pressLocal(item)}>
        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium max-sm:text-base">{item.name}</span><span className="block truncate text-xs text-muted-foreground">{item.detail}</span></span>
        <span className="shrink-0 text-xs text-muted-foreground">{words(onPhone ? 'Open on computer' : 'Open')}</span></button></li>)}</ul>}
      {!editing && read && !found.length && !localItems.length && !sum && <p className="text-sm text-muted-foreground" data-el="quick.empty">{words(query.trim() ? 'Nothing here has these letters.' : 'Nothing here yet. Add a text you write often under «Edit».')}</p>}
      {forTyped.length > 0 && <ul data-el="quick.typed" className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">{forTyped.map((one) => <li key={one.id}><button type="button" className={ROW} disabled={!!busy} data-typed={one.id} onClick={() => void run(one, query)}>
        {label(one, <span className="block truncate text-xs text-muted-foreground">«{query.trim()}»</span>)}<span className="shrink-0 text-xs text-muted-foreground">{busy === one.id ? words('Doing it…') : ''}</span></button></li>)}</ul>}
      {!first && meeting}
      {offer && <div data-el="quick.collect" className="flex items-center gap-3 rounded-lg border border-border bg-card p-4"><p className="min-w-0 flex-1 text-sm text-muted-foreground">{words('What you copy on this computer can be found here. Passwords and codes are left out, and it is deleted after 7 days.')}</p>
        <Button variant="outline" className="max-sm:h-11" disabled={!!busy} aria-label={words('Collect copied texts')} onClick={() => void change(() => collectCopies(client, true))}>{words('Turn on')}</Button></div>}
    </div>
  </PageFrame></div>;
}
