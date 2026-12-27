'use client';

// DESKTOP-SIMPLE-MODE (대표 12-06 18:0x · 18:1x) — the agent's browser work as one card in the chat.
//
// A requested open keeps its finished card beside the pane. The card carries what the person needs to decide (page title · URL · latest
// capture · the step list · the pages read), one live «Using browser · <step>» line while a browser step runs, Stop (stops
// the turn), and «Open browser» (desktop: beside the chat on the agent's tab). A
// sign-in · CAPTCHA · 2FA wall highlights «Open browser to continue» (still no auto-open). When the person already has the
// side browser open (the desktop says so), the card shrinks to the one line.
// Data = lib/browser-activity.ts BrowserWidgetData (shared widget pieces — value chips · crop · source line — plug in there).

import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { debugLog } from '@/lib/debug';
import { useKorean, useWords } from '@/lib/screen-words';
import { browserWidgetLine, durationWords, requestChatStop, type BrowserWidgetData } from '@/lib/browser-activity';
import { useSideBrowserOpen } from './use-side-browser-open';
import { useIsDesktopApp } from './use-stage-link';
import { useBrowserActorFeed } from './use-browser-actor-feed';
import { browserActorWords, type BrowserActorView } from '@/lib/browser-actor-feed';

/** VIEW-BROWSER-AGENT-TAB A4 — the session actor's last event, drawn from the replayed seq stream (lib/browser-actor-feed). */
export function BrowserActorLine({ view }: { view: BrowserActorView | null }) {
  const t = useWords();
  if (!view) return null;
  const said = browserActorWords(view);
  const words = said && t(said);
  return (
    <div data-elanous-browser-actor={view.kind ?? 'none'} data-elanous-browser-actor-seq={String(view.lastSeq)}
      className={cn('truncate px-2.5 py-1 text-muted-foreground', !words && 'hidden')}>{words}</div>
  );
}

export function BrowserWidget({ data, streaming }: { data: BrowserWidgetData; streaming: boolean }) {
  const words = useWords();
  const korean = useKorean();
  const desktop = useIsDesktopApp();
  const sideOpen = useSideBrowserOpen();
  const actor = useBrowserActorFeed(data.steps, desktop);
  const [stepsOpen, setStepsOpen] = useState(false);
  // «Using browser» while a browser step runs; Stop for as long as the turn runs (a sign-in wait included).
  const live = streaming && data.live;
  // The elapsed time moves on its own while the turn runs (one long browser step re-renders nothing else).
  const [, tick] = useState(0);
  useEffect(() => {
    if (!streaming) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [streaming]);
  const expand = () => {
    debugLog('desktop.browser-widget', { action: 'expand', desktop, steps: data.steps.length });
    // The desktop reads this console line and opens the side browser on the agent's tab (the same browser, not a copy).
    if (desktop) console.log(browserWidgetLine('expand'));
    else if (data.url && typeof window !== 'undefined') window.open(data.url, '_blank', 'noopener');
  };
  const stop = () => { debugLog('desktop.browser-widget', { action: 'stop' }); requestChatStop(); };
  const waiting = streaming && !actor?.ended && !actor?.pageWait?.endedReason && actor?.pageWait;
  const waitEnded = !!actor?.pageWait?.endedReason || data.steps.at(-1)?.waiting && (actor?.kind === 'ended' || actor?.kind === 'stopped');
  useEffect(() => {
    if (!waiting) return;
    let escapes = 0;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat) return;
      escapes = event.key === 'Escape' ? escapes + 1 : 0;
      if (escapes >= 2) { event.preventDefault(); requestChatStop(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [!!waiting]);
  const line = waitEnded ? `${words(actor?.pageWait?.endedReason ?? 'The wait ended')} · ${words('Wait ended. Take a new snapshot before continuing; do not repeat a previous press.')}` : waiting ? `${words('Waiting, {minutes} min', { minutes: Math.floor(waiting.elapsedMs / 60000) })} · ${waiting.reasonTemplate ? words(waiting.reasonTemplate, { target: waiting.reasonTarget ?? '' }) : waiting.reason}${waiting.percent === undefined ? '' : ` · ${waiting.percent}%`} · ${words('Until {time}', { time: new Date(waiting.deadline).toLocaleTimeString() })}` : data.step ? `${words(live ? 'Using browser' : 'Used browser')} · ${data.step}` : null;
  const elapsedMs = streaming && data.startedAt !== null ? Math.max(data.elapsedMs ?? 0, Date.now() - data.startedAt) : data.elapsedMs;
  const meta = `${words(data.steps.length === 1 ? '{count} step' : '{count} steps', { count: data.steps.length })}${elapsedMs !== null ? ` · ${durationWords(elapsedMs, korean)}` : ''}`;
  const compact = !!waiting || sideOpen && !data.handoff && (streaming || !data.shownByRequest);
  const attrs = {
    'data-elanous-browser-widget': compact ? 'line' : 'card',
    'data-elanous-browser-wait': waiting ? 'running' : waitEnded ? 'ended' : undefined,
    'data-live': live ? 'true' : 'false',
    'data-step-count': String(data.steps.length),
    ...(data.handoff ? { 'data-handoff': '' } : {}),
  };

  if (compact) {
    return (
      <div {...attrs} className="flex items-center gap-2 text-xs text-muted-foreground">
        <span aria-hidden className={cn('inline-block h-1.5 w-1.5 rounded-full bg-primary', live && 'animate-pulse')} />
        {data.box && <span data-elanous-browser-box className="shrink-0">{words('Browser box: {box}', { box: data.box })}</span>}
        {line && <span data-elanous-browser-step className="min-w-0 truncate">{line}</span>}
        {streaming && <button type="button" data-elanous-action="browser-widget-stop" onClick={stop} className="ml-auto shrink-0 rounded border border-border px-1.5 py-0.5">{words('Stop')}</button>}
        <BrowserActorLine view={actor} />
        {data.chips.map(chip => <span key={chip} data-elanous-recipe-badge className="mx-2.5 rounded border px-1.5 py-0.5">{chip}</span>)}
      </div>
    );
  }

  return (
    <div {...attrs} className={cn('w-full max-w-md overflow-hidden rounded-lg border bg-card text-xs', data.handoff ? 'border-[var(--status-need,#e2412f)]' : 'border-border')}>
      <button type="button" onClick={expand} data-elanous-action="browser-widget-open" title={words('Open the browser beside the chat')}
        className="block w-full text-left">
        {data.handoff
          ? <div data-elanous-browser-private className="flex h-16 items-center justify-center bg-muted text-muted-foreground">{words('Private step')}</div>
          : data.capture
          ? <img src={data.capture} alt={data.title ? words('Capture of {title}', { title: data.title }) : words('Capture of the page')} data-elanous-browser-capture className="block max-h-56 w-full object-cover object-top" />
          : <div data-elanous-browser-capture-empty className="flex h-16 items-center justify-center bg-muted/40 text-muted-foreground">{words(data.url ? 'No capture yet' : 'Browser')}</div>}
        <div className="border-t border-border px-2.5 py-1.5">
          <div className="truncate text-[13px] font-medium text-foreground">{data.title ?? data.url ?? words('Browser')}</div>
          {data.box && <div data-elanous-browser-box className="truncate text-muted-foreground">{words('Browser box: {box}', { box: data.box })}</div>}
          {data.url && <div className="truncate text-muted-foreground">{data.url}</div>}
        </div>
      </button>
      <div className="flex items-center gap-2 border-t border-border px-2.5 py-1.5">
        <span aria-hidden className={cn('inline-block h-1.5 w-1.5 shrink-0 rounded-full', live ? 'animate-pulse bg-primary' : 'bg-muted-foreground')} />
        {line && <span data-elanous-browser-step className="min-w-0 flex-1 truncate text-muted-foreground">{line}</span>}
        <button type="button" onClick={() => setStepsOpen((v) => !v)} aria-expanded={stepsOpen} data-elanous-browser-meta
          className="shrink-0 text-muted-foreground tabular-nums">{meta} {stepsOpen ? '▾' : '▸'}</button>
        {streaming && <button type="button" data-elanous-action="browser-widget-stop" onClick={stop} className="shrink-0 rounded border border-border px-1.5 py-0.5 font-medium">{words('Stop')}</button>}
      </div>
      <BrowserActorLine view={actor} />
      {data.chips.map(chip => <span key={chip} data-elanous-recipe-badge className="mx-2.5 rounded border px-1.5 py-0.5">{chip}</span>)}
      {data.handoff && (
        <button type="button" onClick={expand} data-elanous-browser-handoff
          className="flex w-full items-center gap-2 border-t border-[var(--status-need,#e2412f)] bg-[var(--status-need,#e2412f)]/10 px-2.5 py-1.5 text-left font-medium">
          <span className="flex-1 truncate">{data.handoff}</span>
          <span className="shrink-0 underline">{words('Open browser to continue')}</span>
        </button>
      )}
      {stepsOpen && (
        <ol data-elanous-browser-steps className="border-t border-border px-2.5 py-1.5">
          {data.steps.map((s, i) => (
            <li key={s.id} className="flex gap-2 py-0.5">
              <span className="w-4 shrink-0 text-right text-muted-foreground tabular-nums">{i + 1}</span>
              <span className={cn('min-w-0 flex-1 truncate', s.status === 'error' && 'text-destructive')}>{s.text}</span>
              {s.url && <span className="max-w-[40%] shrink-0 truncate text-muted-foreground">{s.url}</span>}
            </li>
          ))}
        </ol>
      )}
      {data.sources.length > 0 && (
        <div data-elanous-browser-sources className="flex flex-wrap gap-x-2 border-t border-border px-2.5 py-1 text-muted-foreground">
          <span>{words('Sources:')}</span>
          {data.sources.map((u) => <a key={u} href={u} target="_blank" rel="noreferrer" className="max-w-[14rem] truncate underline">{u}</a>)}
        </div>
      )}
    </div>
  );
}
