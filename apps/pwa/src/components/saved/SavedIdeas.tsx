'use client';

// SAVED-THINGS — 갈무리 › 아이디어: chosen things on the left, a few ideas on the right. Each says what it came from.
import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Lightbulb } from 'lucide-react';
import { toast } from 'sonner';
import { PageFrame } from '@/components/shell/PageFrame';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { problemWords, SAVED_CHANGED, type SavedConfig, type SavedThing } from '@/lib/saved-client';
import { findIdeas, lastIdeas, markIdea, type IdeaCard, type Ideas } from '@/lib/saved-ideas';
import { useKorean, useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';
import { IdeaWays } from './IdeaWays';
import { KIND_WORDS, SavedPicture } from './saved-looks';

type Source = Ideas['from'][number];
/** `chosen`: what to look through now. Without it the last cards are shown. */
export function SavedIdeas({ config, chosen, onClose, onOpen }: { config: SavedConfig; chosen: readonly SavedThing[]; onClose: () => void; onOpen: (id: string) => void }) {
  const words = useWords(), korean = useKorean(), language = korean ? 'ko' : 'en';
  const [now, setNow] = useState<Ideas | null>(null), [wish, setWish] = useState(''), [asked, setAsked] = useState(chosen.length === 0), [open, setOpen] = useState(0), [gone, setGone] = useState(false);
  const read = useCallback(async (): Promise<void> => { try { setNow(await lastIdeas(config)); setGone(false); } catch { setGone(true); } }, [config]);
  useEffect(() => { void read(); }, [read]);
  const making = now?.making ?? false;
  useEffect(() => { if (!making) return; const wait = setInterval(() => void read(), 1500); return () => clearInterval(wait); }, [making, read]); // wait-reason: the cards come from a job in the background; asked again only while it is making them
  const find = async (ids: readonly string[]): Promise<void> => { try { setNow(await findIdeas(config, ids, wish, language)); setAsked(true); setOpen(0); } catch (error) { toast.error(words(problemWords(error))); } };
  const mark = async (one: IdeaCard, act: 'keep' | 'away' | 'back'): Promise<string | null> => {
    if (!now) return null;
    try {
      const next = await markIdea(config, now, one.n, act, language); setNow(next);
      if (act === 'keep') window.dispatchEvent(new Event(SAVED_CHANGED));
      if (act === 'away') toast(words('Put away. You can take it back.'), { duration: 15_000, action: { label: words('Take back'), onClick: () => void mark(one, 'back') } });
      return next.ideas[one.n]?.kept ?? null;
    } catch (error) { toast.error(words(problemWords(error))); return null; }
  };
  const from: Source[] = asked ? now?.from ?? [] : chosen.map(({ id, title, kind, picture }) => ({ id, title, kind, picture }));
  const ideas = (now?.ideas ?? []).filter((one) => !one.away), pictures = from.some((one) => one.kind === 'picture' || one.kind === 'sketch');
  const nameOf = (one: { title: string }): string => one.title || words('Untitled picture');
  const ask = !asked || (now?.problem && !making);
  return <div data-el="ideas.page"><PageFrame width="wide" title={words('Ideas')} lead={asked && !ask && !making && ideas.length > 0 ? words('Found in the {count} you chose. Keep only what you like.', { count: from.length }) : undefined}
    actions={<Button variant="outline" className="max-sm:h-11" onClick={onClose}><ArrowLeft strokeWidth={1.75} />{words('Back to Saved')}</Button>}>
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,3fr)] lg:items-start">
      <section className="min-w-0 space-y-2 max-lg:order-2"><h2 className="text-xs font-semibold text-muted-foreground">{words('What you chose')}</h2>
        <ul className="space-y-2">{from.map((one) => <li key={one.id}><button type="button" onClick={() => onOpen(one.id)} className="flex min-h-14 w-full items-center gap-3 rounded-lg border border-border bg-card p-2 text-left hover:border-ring"><SavedPicture config={config} thing={one} className="h-10 w-14 shrink-0" />
          <span className="min-w-0"><span className="block truncate text-sm font-medium max-sm:text-base">{nameOf(one)}</span><span className="block text-xs text-muted-foreground max-sm:text-sm">{words(KIND_WORDS[one.kind] ?? '')}</span></span></button></li>)}</ul>
      </section>
      <section className="min-w-0 space-y-3" aria-live="polite">
        {gone && <p className="text-sm text-muted-foreground">{words('Saved could not be opened. Open this screen again in a moment.')}</p>}
        {ask && !gone && <form data-el="ideas.ask" className="space-y-3 rounded-lg border border-border bg-card p-4" onSubmit={(event) => { event.preventDefault(); void find(from.map((one) => one.id)); }}>
          {now?.problem && asked && <p role="alert" className="text-sm text-destructive">{words('Your AI gave no usable answer. Try again.')}</p>}
          <label className="block space-y-1 text-sm font-medium"><span>{words('What are you looking for?')}</span><Input data-el="ideas.wish" value={wish} maxLength={300} onChange={(event) => setWish(event.target.value)} placeholder={words('You can leave this empty')} className="max-sm:h-11" /></label>
          <p className="text-xs text-muted-foreground max-sm:text-sm">{words('The words of what you chose go once to your own AI.')}{pictures && ` ${words('Of a picture only its name and memo are read.')}`}</p>
          <Button type="submit" data-el="ideas.find" className="max-sm:h-11 max-sm:w-full" disabled={!from.length}><Lightbulb strokeWidth={1.75} />{words('Find ideas')}</Button></form>}
        {asked && making && <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground" data-el="ideas.making">{words('Looking for ideas. It takes about half a minute; you may leave this page.')}</p>}
        {asked && !making && !ask && now && ideas.length === 0 && <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">{words(now.ideas.length ? 'You put them all away' : now.at ? 'No strong idea in these. Choose others, or say what you are looking for.' : 'Choose a few things in Saved first.')}</p>}
        {asked && !making && ideas.map((one) => <article key={one.n} data-el="ideas.card" data-n={one.n} className={cn('space-y-3 rounded-lg border bg-card p-4', open === one.n ? 'border-link' : 'border-border')}>
          <div className="flex items-start gap-3"><Lightbulb className="mt-0.5 size-5 shrink-0 text-link" strokeWidth={1.75} aria-hidden /><h3 className="min-w-0 flex-1 break-words text-base font-semibold">{one.title}</h3>
            <div className="flex shrink-0 gap-1 max-sm:[&_button]:h-11">{one.kept ? <Button variant="ghost" className="text-link" onClick={() => onOpen(one.kept!)}>{words('Kept · open')}</Button> : <><Button variant="outline" data-el="ideas.keep" onClick={() => void mark(one, 'keep')}>{words('Keep this idea')}</Button><Button variant="ghost" onClick={() => void mark(one, 'away')}>{words('Put away')}</Button></>}</div></div>
          <div className="space-y-2 sm:pl-8"><p className="break-keep text-sm max-sm:text-base">{one.body}</p>{one.first && <p className="break-keep text-sm max-sm:text-base"><span className="font-medium">{words('First step')}</span> {one.first}</p>}
            <div className="space-y-1"><p className="text-xs font-semibold text-muted-foreground">{words('Came from')}</p><ul className="space-y-1">{one.from.map((source) => <li key={source.id} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs max-sm:text-sm"><button type="button" onClick={() => onOpen(source.id)} className="max-w-full truncate rounded-full bg-accent px-2 py-0.5 text-link max-sm:min-h-11 sm:max-w-72">{nameOf(source)}</button>{source.words && <span className="min-w-0 break-words text-muted-foreground">“{source.words}”{source.who && ` ${source.who}`}</span>}</li>)}</ul></div>
            <div className={cn(open === one.n && 'border-t border-border pt-3')}><IdeaWays first={one.way} went={one.went} onWent={() => void read()} onUnfold={open === one.n ? undefined : () => setOpen(one.n)} keep={async () => one.kept ?? mark(one, 'keep')} /></div></div></article>)}
      </section>
    </div></PageFrame></div>;
}
